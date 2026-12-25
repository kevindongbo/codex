"""Pilot marks are voluntary, personal and independent of adoption or payment."""
from django.test import TestCase
from rest_framework.test import APIClient

from . import test_chat, tests
from .models import SkillRun


class PilotTests(TestCase):
    setUp = test_chat.ChatTests.setUp
    as_user = tests.XiaolingTests.as_user
    send = tests.XiaolingTests.send
    grant = tests.XiaolingTests.grant
    add = tests.XiaolingTests.add
    run_prompt = tests.XiaolingTests.run_prompt
    configure = test_chat.ChatTests.configure
    confirm = test_chat.ChatTests.confirm
    request_data = test_chat.ChatTests.request_data

    def rate(self, run, status=200, version=0, hit=True, **scores):
        return self.send(f"runs/{run['id']}/assessment/",
                         dict(version=version, hit=hit, **scores), status, "put")

    def report(self):
        return self.send("pilot/")["results"][0]

    def test_prompt_review_is_explicit_and_versioned(self):
        self.add("试点用词")
        run = self.run_prompt()
        self.assertEqual(self.report()["prompt"]["reviewed"], 0)
        self.rate(run, 400, correct=True)
        saved = self.rate(run)
        self.assertEqual(saved["assessment"]["version"], 1)
        self.rate(run, 409)
        self.rate(run, version=1, hit=False)
        self.send("runs/" + run["id"] + "/adopt/", {})
        self.assertEqual(self.report()["prompt"], dict(reviewed=1, retrieved=1, hits=0, adopted=1))
        self.assertEqual(self.report()["chat"]["reviewed"], 0)
        self.transport.assert_not_called()

    def test_review_never_counts_absent_evidence_as_hit_or_prompt_as_answer(self):
        run = self.run_prompt()
        self.rate(run, 400)
        self.rate(run, 400, hit=False, notes="private")
        self.rate(run, hit=False)
        self.assertEqual(self.report()["prompt"]["retrieved"], 0)
        self.assertIsNone(self.report()["chat"]["avg_cost_usd"])
        self.assertIsNone(self.report()["chat"]["avg_latency_ms"])

    def test_model_scores_and_ledger_are_independent(self):
        self.add("来源已检索")
        self.configure()
        run = self.send("runs/", self.confirm(), 201)
        self.rate(run, 400)
        self.rate(run, 400, correct=False, unsupported_claims=-1)
        self.rate(run, correct=False, unsupported_claims=2)
        chat = self.report()["chat"]
        self.assertEqual((chat["reviewed"], chat["hits"], chat["correct"], chat["unsupported_claims"]), (1, 1, 0, 2))
        self.assertEqual(chat["avg_cost_usd"], "0.000300000")
        self.assertIsNotNone(chat["avg_latency_ms"])
        self.assertEqual(self.transport.call_count, 1)
        self.send("runs/" + run["id"] + "/", {}, 204, "delete")
        self.assertEqual(self.report()["chat"]["reviewed"], 0)
        self.assertEqual(SkillRun.objects.get(pk=run["id"]).call.cost_nanos, 300000)

    def test_owner_sees_only_aggregates_and_cannot_review_others(self):
        self.grant("use")
        self.add("测试依据")
        self.as_user(self.person)
        run = self.run_prompt(input="帆布包个人评测原文")
        self.rate(run)
        self.send("pilot/", status=403)
        self.as_user(self.owner)
        self.rate(run, 404)
        report = self.report()
        self.assertEqual(report["prompt"]["hits"], 1)
        for private in ("个人评测原文", "测试依据", str(self.member.pk), run["id"], self.person.username):
            self.assertNotIn(private, str(report))
        self.grant("none")
        self.as_user(self.person)
        self.rate(run, 404, version=1)

    def test_withdrawn_knowledge_blocks_review_and_old_result(self):
        item = self.add("撤回标记")
        run = self.run_prompt()
        self.send(f"items/{item['id']}/disable/", {"version": 1})
        self.rate(run, 409)
        self.assertEqual(self.report()["prompt"]["reviewed"], 0)

    def test_two_sessions_share_revisions_not_other_members_history(self):
        self.grant("edit")
        self.as_user(self.person)
        second = self.client
        before = self.send("skills/")
        self.assertNotIn("draft_revision", before["skills"][0])
        self.client = APIClient()
        self.as_user(self.owner)
        self.run_prompt(input="主账号的独立资料")
        item = self.add("同步测试")
        self.client = second
        profile = self.send("skills/")
        self.assertEqual(profile["activity"], before["activity"])
        self.assertGreater(profile["skills"][0]["kb_revision"], before["skills"][0]["kb_revision"])
        self.assertNotIn("主账号的独立资料", str(profile))
        run = self.run_prompt()
        self.assertNotEqual(profile["activity"], self.send("skills/")["activity"])
        self.as_user(self.owner)
        self.send(f"items/{item['id']}/disable/", {"version": 1})
        self.as_user(self.person)
        self.assertEqual(self.send("runs/" + run["id"] + "/")["status"], "outdated")
        self.member.active = False
        self.member.save()
        self.send("skills/", status=403)
        self.send("runs/" + run["id"] + "/", status=403)

    def test_deactivated_sku_marks_prior_run_outdated(self):
        run = self.run_prompt(product_id=str(self.product.pk), sku_id=str(self.sku.pk))
        self.sku.active = False
        self.sku.save()
        self.rate(run, 409, hit=False)
        self.assertEqual(self.send("runs/" + run["id"] + "/")["prompt"], "")
