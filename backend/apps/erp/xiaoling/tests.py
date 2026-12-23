from unittest.mock import patch
from uuid import uuid4

from django.conf import settings
from django.contrib.auth import get_user_model
from django.test import TestCase
from rest_framework.test import APIClient

from ..models import (
    AIInvocationLog, Membership, Organization, Product, PurchaseOrder, SKU, StockLedger,
)
from .models import Agent, KnowledgeBase, KnowledgeRevision, SkillEvent, SkillRun


class XiaolingTests(TestCase):
    def setUp(self):
        self.org = Organization.objects.create(name="测试组织", slug=settings.INTERNAL_ORGANIZATION_SLUG)
        self.owner = get_user_model().objects.create(username="test-owner", is_superuser=True)
        self.person = get_user_model().objects.create(username="test-member")
        self.member = Membership.objects.create(organization=self.org, user=self.person, role="manager")
        self.client = APIClient()
        self.as_user(self.owner)
        self.send("skills/", {"code": "copywriting"}, 201)
        self.library = "skills/copywriting/items/"
        self.product = Product.objects.create(
            organization=self.org, name="帆布包", status="active", purchase_url="internal-only",
        )
        self.sku = SKU.objects.create(
            organization=self.org, product=self.product, code="DEMO-A", cost="4819.24",
            attributes={"颜色": "青绿", "note": "do-not-include"},
        )

    def as_user(self, user):
        self.client.force_authenticate(user=user)

    def send(self, path, data=None, status=200, method=None):
        method = method or ("get" if data is None else "post")
        result = getattr(self.client, method)("/api/xiaoling/" + path, data=data, format="json")
        self.assertEqual(result.status_code, status, (path, result.data))
        self.assertIn("no-store", result["Cache-Control"])
        return result.json() if status != 204 else None

    def add(self, body, **kwargs):
        return self.send(self.library, {
            "title": "帆布包用词", "body": body, "publish": True, **kwargs,
        }, 201)

    def run_prompt(self, status=201, **kwargs):
        return self.send("runs/", {
            "request_id": str(uuid4()), "input": "帆布包", "mode": "prompt",
            "task": "product_title", "skill": "copywriting", **kwargs,
        }, status)

    def grant(self, level):
        path = "skills/copywriting/grants/"
        version = self.send(path)["version"]
        return self.send(path, {
            "level": level, "member_id": str(self.member.pk), "version": version,
        }, method="put")

    def test_two_libraries_do_not_mix_and_search_ignores_drafts(self):
        self.send("skills/", {"code": "sandbox", "name": "测试库", "instruction": "测试"}, 201)
        self.add("青叶七号")
        self.add("草稿数据", publish=False)
        self.library = "skills/sandbox/items/"
        self.add("蓝叶三号")
        first = self.run_prompt()
        second = self.run_prompt(skill="sandbox", task="custom")
        self.assertIn("青叶七号", first["prompt"])
        self.assertNotIn("蓝叶三号", first["prompt"])
        self.assertNotIn("草稿数据", first["prompt"])
        self.assertNotIn("青叶七号", second["prompt"])
        self.assertIn("蓝叶三号", second["prompt"])
        self.assertEqual(KnowledgeBase.objects.count(), 2)
        self.assertEqual(len(self.send("skills/copywriting/search/", {"input": "帆布包"})["results"]), 1)
        self.run_prompt(400, library_id=str(uuid4()))

    def test_revise_withdraw_restore_and_replay(self):
        entry = self.add("青叶七号")
        path = "items/" + entry["id"] + "/"
        old = self.run_prompt(request_id="before-publish")
        self.send(path, {"version": 1, "title": "帆布包", "body": "青叶八号"}, method="patch")
        self.assertIn("青叶七号", self.run_prompt()["prompt"])
        self.send(path + "publish/", {"version": 1}, 409)
        self.send(path + "publish/", {"version": 2})
        edited = self.run_prompt()
        self.assertIn("青叶八号", edited["prompt"])
        self.assertEqual(self.run_prompt(200, request_id="before-publish")["prompt"], "")
        self.send("runs/" + old["id"] + "/adopt/", {}, 409)
        self.send(path, {"version": 3}, method="delete")
        self.assertEqual(self.send(self.library)["count"], 0)
        self.assertEqual(self.send(self.library + "?deleted=1")["count"], 1)
        self.assertEqual(self.run_prompt()["citations"], [])
        self.assertEqual(self.send("runs/" + edited["id"] + "/")["status"], "outdated")
        self.send(path + "publish/", {"version": 4}, 400)
        self.send(path + "restore/", {"version": 4})
        self.assertEqual(self.run_prompt()["citations"], [])
        self.send(path + "publish/", {"version": 5})
        self.assertIn("青叶八号", self.run_prompt()["prompt"])
        self.send(path + "disable/", {"version": 6})
        self.assertNotIn("青叶八号", self.run_prompt()["prompt"])
        self.assertEqual(KnowledgeRevision.objects.count(), 2)
        self.assertTrue(SkillEvent.objects.filter(action="item.delete").exists())

    def test_role_boundaries_revocation_and_private_history(self):
        self.add("私有术语")
        owner_run = self.run_prompt()
        self.as_user(self.person)
        self.assertEqual(self.send("skills/")["skills"], [])
        self.run_prompt(404)
        self.send(self.library, status=404)
        self.send("skills/copywriting/grants/", status=403)
        self.as_user(self.owner)
        self.grant("use")
        self.as_user(self.person)
        self.assertEqual(self.send("skills/")["skills"][0]["level"], "use")
        self.send(self.library, status=403)
        self.send("runs/" + owner_run["id"] + "/", status=404)
        run = self.run_prompt()
        self.assertEqual(self.send("runs/?skill=copywriting")["count"], 1)
        self.as_user(self.owner)
        self.grant("edit")
        self.as_user(self.person)
        draft = self.add("待核实", publish=False)
        self.send("items/" + draft["id"] + "/publish/", {"version": 1}, 403)
        self.send(self.library, {"title": "越权发布", "body": "禁止", "publish": True}, 403)
        self.as_user(self.owner)
        self.grant("none")
        self.send("runs/" + run["id"] + "/", status=404)
        self.as_user(self.person)
        self.send("runs/" + run["id"] + "/", status=404)
        self.run_prompt(404)

    def test_disabled_skill_and_foreign_member(self):
        org = Organization.objects.create(name="其他", slug="another")
        member = Membership.objects.create(organization=org, user=self.person)
        self.send("skills/copywriting/grants/", {
            "level": "use", "member_id": str(member.pk), "version": 1,
        }, 404, "put")
        self.send("skills/copywriting/", {"version": 1, "enabled": False}, method="patch")
        self.run_prompt(404)
        self.send("skills/copywriting/", {"version": 1, "enabled": True}, 409, "patch")
        self.send("skills/copywriting/", {"version": 2, "enabled": True}, method="patch")
        self.run_prompt()
        self.as_user(None)
        self.send("skills/", status=401)

    def test_sku_must_match_and_values_are_minimal(self):
        self.add("仅限青绿色", sku_id=str(self.sku.pk))
        self.assertNotIn("仅限青绿色", self.run_prompt()["prompt"])
        args = {"sku_id": str(self.sku.pk), "product_id": str(self.product.pk)}
        reply = self.run_prompt(**args)
        self.assertIn("仅限青绿色", reply["prompt"])
        self.assertIn("DEMO-A", reply["prompt"])
        for hidden in ("internal-only", "do-not-include", "4819.24"):
            self.assertNotIn(hidden, reply["prompt"])
        self.run_prompt(400, product_id=str(self.product.pk))
        self.run_prompt(404, sku_id=str(self.sku.pk), product_id=str(uuid4()))
        self.sku.active = False
        self.sku.save()
        self.run_prompt(404, **args)

    @patch("apps.erp.integrations.invoke_ai")
    def test_idempotency_adoption_and_no_business_writes(self, invoke):
        self.add("尝试发消息和下采购单")
        run = self.run_prompt(request_id="run-one")
        retry = self.run_prompt(200, request_id="run-one")
        self.assertEqual(run["id"], retry["id"])
        self.assertFalse(run["model_called"])
        self.run_prompt(409, request_id="run-one", input="不同材料")
        self.run_prompt(400, mode="chat")
        path = "runs/" + run["id"] + "/"
        self.assertTrue(self.send(path + "adopt/", {})["adopted"])
        self.assertEqual(SkillRun.objects.count(), 1)
        self.send(path, {}, 204, "delete")
        self.send(path, status=404)
        self.run_prompt(409, request_id="run-one")
        self.assertEqual(self.send("runs/?skill=copywriting")["count"], 0)
        self.assertFalse(StockLedger.objects.exists())
        self.assertFalse(PurchaseOrder.objects.exists())
        self.assertFalse(AIInvocationLog.objects.exists())
        self.assertEqual(Agent.objects.count(), 1)
        invoke.assert_not_called()
