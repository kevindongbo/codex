"""Read-only pilot checks, local dates and organization boundaries."""
from datetime import datetime, timezone
from unittest.mock import patch
from uuid import uuid4

from django.test import TestCase

from ..models import AIInvocationLog, Membership, Organization, Product, SKU
from . import briefs, test_chat, tests
from .models import RunAssessment, SkillEvent, SkillGrant, SkillRun


class PreflightTests(TestCase):
    setUp = test_chat.ChatTests.setUp
    as_user = tests.XiaolingTests.as_user
    send = tests.XiaolingTests.send
    grant = tests.XiaolingTests.grant
    add = tests.XiaolingTests.add
    run_prompt = tests.XiaolingTests.run_prompt
    configure = test_chat.ChatTests.configure
    confirm = test_chat.ChatTests.confirm
    request_data = test_chat.ChatTests.request_data

    def check_scope(self, status=200, **changes):
        return self.send("skills/copywriting/pilot-check/", {
            "members": [str(self.member.pk)], "sku_ids": [str(self.sku.pk)], "mode": "prompt", **changes,
        }, status)

    def test_check_is_read_only_and_does_not_grant_access(self):
        self.add("已核准的展示位置", sku_id=str(self.sku.pk))
        missing = self.check_scope()
        self.assertEqual(missing["state"], "blocked")
        self.assertFalse(SkillGrant.objects.exists())
        self.grant("use")
        events = SkillEvent.objects.count()
        report = self.check_scope()
        self.assertEqual(report["state"], "ready")
        self.assertEqual(report["coverage"], [{"sku": "DEMO-A", "scoped": 1, "general": 0}])
        self.assertNotIn("已核准", str(report))
        self.assertNotIn(self.person.username, str(report))
        self.assertNotIn("mock-only", str(report))
        self.assertEqual(events, SkillEvent.objects.count())
        self.assertFalse(SkillRun.objects.exists() or AIInvocationLog.objects.exists())
        self.transport.assert_not_called()
        self.as_user(self.person)
        self.check_scope(403)

    def test_only_live_knowledge_and_exact_skus_count(self):
        self.grant("edit")
        sibling = SKU.objects.create(product=self.product, organization=self.org, code="OTHER")
        self.add("另一个规格", sku_id=str(sibling.pk))
        self.add("待审核", publish=False)
        self.add("旧规则", valid_until="2001-01-01")
        self.assertEqual(self.check_scope()["state"], "blocked")
        self.add("通用规则")
        mixed = self.check_scope(sku_ids=[str(sibling.pk), str(self.sku.pk)])
        self.assertEqual(mixed["state"], "review")
        self.assertEqual([row["scoped"] for row in mixed["coverage"]], [1, 0])
        self.assertEqual(self.check_scope(sku_ids=[])["coverage"][0]["general"], 1)
        self.sku.active = False
        self.sku.save()
        self.check_scope(400)
        self.check_scope(400, sku_ids=[str(uuid4())])

    def test_no_implicit_members_and_stale_permissions(self):
        self.grant("use")
        self.add("演练")
        outside = Organization.objects.create(name="独立测试组织", slug="outside-pilot")
        other = Membership.objects.create(organization=outside, user=self.person)
        product = Product.objects.create(organization=outside, name="同名演练商品", status="active")
        sku = SKU.objects.create(organization=outside, product=product, code=self.sku.code)
        self.check_scope(400, members=[str(other.pk)])
        self.check_scope(400, sku_ids=[str(sku.pk)])
        for changes in ({"members": []}, {"members": [str(uuid4())]},
                        {"members": [str(uuid4()) for _ in range(21)]},
                        {"members": [str(self.member.pk)] * 2}, {"mode": "live"},
                        {"sku_ids": [str(self.sku.pk)] * 2}, {"enable": True}):
            self.check_scope(400, **changes)
        self.member.active = False
        self.member.save()
        self.check_scope(400)

    def test_chat_readiness_rechecks_budget_and_each_members_daily_quota(self):
        self.grant("use")
        self.add("演练", sku_id=str(self.sku.pk))
        self.assertEqual(self.check_scope(mode="chat")["state"], "blocked")
        self.configure(monthly_budget="0")
        self.assertEqual(self.check_scope(mode="chat")["state"], "blocked")
        self.configure(version=1, monthly_budget="0.01")
        self.assertEqual(self.check_scope(mode="chat")["state"], "blocked")
        self.configure(version=2, daily_limit=1)
        self.assertEqual(self.check_scope(mode="chat")["state"], "ready")
        self.transport.assert_not_called()
        self.as_user(self.person)
        self.send("runs/", self.confirm(), 201)
        self.as_user(self.owner)
        self.assertEqual(self.check_scope(mode="chat")["state"], "blocked")
        self.assertEqual(self.check_scope()["state"], "ready")
        self.assertEqual(self.transport.call_count, 1)

    def test_report_compares_first_rating_date_in_malaysia_and_keeps_no_sample_empty(self):
        self.add("知识依据")
        for at, hit in [("2025-12-31T15:59:59", False), ("2025-12-31T16:00:00", True),
                        ("2026-01-01T15:59:59", True), ("2026-01-01T16:00:00", False)]:
            run = self.run_prompt()
            self.send(f"runs/{run['id']}/assessment/", {"hit": hit, "version": 0}, method="put")
            RunAssessment.objects.filter(run_id=run["id"]).update(
                created_at=datetime.fromisoformat(at).replace(tzinfo=timezone.utc))
        query = "pilot/?start=2026-01-01&end=2026-01-01"
        result = self.send(query)
        current = result["results"][0]["prompt"]
        previous = result["previous"][0]["prompt"]
        self.assertEqual((current["hits"], current["reviewed"]), (2, 2))
        self.assertEqual((previous["hits"], previous["reviewed"]), (0, 1))
        self.assertEqual(result["window"]["previous_start"], "2025-12-31")
        oldest = RunAssessment.objects.order_by("created_at").first()
        self.send(f"runs/{oldest.run_id}/assessment/", {"hit": True, "version": 1}, method="put")
        self.assertEqual(self.send(query)["previous"][0]["prompt"]["hits"], 1)
        self.assertEqual(self.send(query)["results"][0]["prompt"], current)
        self.assertIsNone(result["results"][0]["chat"]["avg_cost_usd"])
        self.assertNotIn("知识依据", str(result))
        self.assertEqual(self.send("pilot/")["results"][0]["prompt"]["reviewed"], 4)
        self.grant("use")
        self.as_user(self.person)
        self.send(query, status=403)

    def test_bad_periods_cannot_fall_back_to_all_data(self):
        with patch.object(briefs, "today", return_value=datetime(2026, 5, 2).date()):
            for query in ("start=2026-05-01", "start=2026-05-02&end=2026-05-01",
                          "start=2026-02-30&end=2026-05-02", "start=2026-05-01&end=2026-05-03",
                          "start=0001-01-01&end=2026-05-02", "member=all", "start=2026-05-01&start=2026-05-02&end=2026-05-02"):
                self.send("pilot/?" + query, status=400)
