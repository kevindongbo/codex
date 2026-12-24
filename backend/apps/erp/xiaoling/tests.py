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

    def enable(self, code):
        return self.send("skills/", {"code": code}, 201)

    def test_phase_one_request_id_and_history_remain_compatible(self):
        legacy = {
            "skill": "copywriting", "mode": "prompt", "task": "product_title", "request_id": "legacy-1",
            "input": "帆布包", "sku_id": None, "product_id": None, "market": "MY", "language": "ms-MY",
            "attachment_ids": [],
        }
        skill = Agent.objects.get(code="copywriting").skill
        old = SkillRun.objects.create(
            skill=skill, member=Membership.objects.get(organization=self.org, user=self.owner), request_id="legacy-1",
            payload=legacy, prompt="已存的标题指令", kb_revision=0, skill_version=1,
        )
        self.enable("short-video")
        result = self.send(f"runs/{old.pk}/")
        self.assertEqual(result["options"], {})
        self.assertEqual(result["prompt"], "已存的标题指令")
        self.assertEqual(self.run_prompt(200, request_id="legacy-1", options={})["id"], str(old.pk))
        self.assertEqual(SkillRun.objects.count(), 1)

    def test_old_editor_cannot_accidentally_remove_expiry(self):
        item = self.add("旧条件", valid_until="2001-01-01")
        path = "items/" + item["id"] + "/"
        edited = self.send(path, {
            "title": "帆布包", "body": "原编辑器保存", "version": 1, "publish": True,
        }, method="patch")
        self.assertEqual(edited["valid_until"], "2001-01-01")
        self.assertTrue(edited["expired"])
        self.assertEqual(self.run_prompt()["citations"], [])
        self.send(path, {
            "title": "帆布包", "body": "无期限的新规则", "version": 2, "publish": True, "valid_until": None,
        }, method="patch")
        self.assertIn("无期限的新规则", self.run_prompt()["prompt"])

    def test_owner_enables_builtins_separately_and_preserves_custom_roles(self):
        default = self.send("skills/")
        self.assertSetEqual({r["code"] for r in default["available"]}, {"short-video", "creator-ops", "video-prompt"})
        self.assertNotIn("instruction", str(default))
        self.as_user(self.person)
        self.assertEqual(self.send("skills/")["available"], [])
        self.send("skills/", {"code": "short-video"}, 403)
        self.as_user(self.owner)
        self.send("skills/", {"code": "short-video", "instruction": "替换"}, 400)
        role = self.enable("short-video")
        self.assertEqual(role["task"], "script")
        self.assertIn("scene", {field["name"] for field in role["option_fields"]})
        voice = next(field for field in role["option_fields"] if field["name"] == "voiceover")
        self.assertEqual(dict(voice["choices"])["ms-MY"], "自然马来语口播")
        self.assertNotIn("instruction", role)
        self.send("skills/", {"code": "short-video"}, 409)
        self.send("skills/short-video/", {"enabled": False, "version": 1}, method="patch")
        self.assertNotIn("short-video", [r["code"] for r in self.send("skills/")["available"]])
        self.run_prompt(404, skill="short-video", task="script", options={"duration_seconds": 15, "scene": "街头"})
        self.assertIn("三条角度不同", self.run_prompt()["prompt"])
        self.send("skills/", {"code": "test", "name": "测试", "instruction": "自定义指令"}, 201)
        self.assertIn("自定义指令", self.run_prompt(skill="test", task="custom")["prompt"])
        self.assertEqual(KnowledgeBase.objects.count(), 3)

    @patch("apps.erp.integrations.invoke_ai")
    def test_four_professional_skills_only_see_their_own_published_evidence(self, invoke):
        runs = [
            ("copywriting", "product_title", "帆布包", {}),
            ("short-video", "script", "帆布包", {"duration_seconds": 15, "scene": "家门口"}),
            ("creator-ops", "creator_reply", "帆布包", {"stage": "invite"}),
            ("video-prompt", "shot_prompts", "01 | 0–15 | 帆布包", {"duration_seconds": 15, "constraints": "黑色"}),
        ]
        ids = []
        for i, (code, *_rest) in enumerate(runs):
            if i:
                self.enable(code)
            self.library = f"skills/{code}/items/"
            ids.append(self.add(f"独立标记{i}")["id"])
        self.assertEqual(KnowledgeBase.objects.count(), 4)
        for i, (code, task, text, options) in enumerate(runs):
            result = self.run_prompt(skill=code, task=task, input=text, options=options)
            self.assertEqual([hit["item_id"] for hit in result["citations"]], [ids[i]])
            for j in range(4):
                self.assertEqual(f"独立标记{j}" in result["prompt"], i == j)
            self.assertFalse(result["model_called"])
        self.grant("use")
        self.as_user(self.person)
        self.assertEqual([a["code"] for a in self.send("skills/")["skills"]], ["copywriting"])
        self.run_prompt(404, skill="creator-ops", task="creator_reply", options={"stage": "reply"})
        self.send("runs/?skill=short-video", status=404)
        self.send("skills/video-prompt/items/", status=404)
        self.assertFalse(AIInvocationLog.objects.exists())
        invoke.assert_not_called()

    def test_foreign_fields_invalid_options_and_mismatched_tasks_fail_closed(self):
        self.enable("short-video")
        video = {"skill": "short-video", "task": "script"}
        self.run_prompt(400, skill="short-video", task="product_title")
        self.run_prompt(400, task="script", options={"scene": "学校", "duration_seconds": 15})
        self.run_prompt(400, options={"stage": "reply"})
        for opts in ({}, {"duration_seconds": 0, "scene": "学校"}, {"duration_seconds": 15},
                     {"duration_seconds": 15, "scene": "学校", "library_id": "other"},
                     {"duration_seconds": 15, "scene": "学校", "voiceover": "invalid"}):
            self.run_prompt(400, **video, options=opts)
        self.assertEqual(SkillRun.objects.count(), 0)

    def test_script_uses_scene_for_retrieval_and_history_replays_original_options(self):
        self.enable("short-video")
        self.library = "skills/short-video/items/"
        self.add("鞋柜镜头", title="玄关拍摄")
        args = dict(skill="short-video", task="script", request_id="video-one",
                    options={"duration_seconds": 15, "scene": "玄关", "audience": "上班族", "constraints": "真实手持"})
        result = self.run_prompt(**args)
        for part in ("0–3秒", "3–12秒", "12–15秒", "9:16", "保留马来语口播", "无字幕", "上班族", "真实手持", "鞋柜镜头"):
            self.assertIn(part, result["prompt"])
        history = self.send("runs/" + result["id"] + "/")
        self.assertEqual(history["options"]["duration_seconds"], 15)
        self.assertEqual(self.run_prompt(200, **args)["id"], result["id"])
        args["options"]["duration_seconds"] = 30
        self.run_prompt(409, **args)
        args["options"].update(voiceover="none", subtitles="ms-MY")
        args.pop("request_id")
        self.assertIn("无口播，马来语字幕", self.run_prompt(**args)["prompt"])

    def test_shots_preserve_timing_and_allow_one_existing_shot_only(self):
        self.enable("video-prompt")
        script = "01 | 0–3.5秒 | 玄关开门\n02 | 3.5-15 | 同一人出门"
        options = {"duration_seconds": 15, "constraints": "外袋保持两个", "focus_shot": 2,
                   "tool": "测试工具", "script_version": "第四稿", "negative_mode": "merged"}
        args = dict(skill="video-prompt", task="shot_prompts", options=options)
        result = self.run_prompt(input=script, **args)
        for part in (script, "仅重做第 2 镜", "其他已确认镜头", "第四稿", "外袋保持两个", "测试工具",
                     "负面提示词并入约束段", "保留马来语口播", "无字幕"):
            self.assertIn(part, result["prompt"])
        self.assertIn("参考素材与用途", result["missing_fields"])
        for invalid in ("", "帆布包", "0-16 走路", "0-2 门口\n3-15 开门", "0-5 开门\n4-15 走路",
                        "0-0 走路\n0-15 开门", "01 | 0-3 | 站立\n01 | 3-15 | 开门"):
            self.run_prompt(400, input=invalid, **args)
        options["focus_shot"] = 3
        self.run_prompt(400, input=script, **args)
        options.update(focus_shot=1, references="图一锁定五金", voiceover="none")
        response = self.run_prompt(input="0-0.5 站立\n0.5-15 开门", **args)
        self.assertEqual(response["missing_fields"], [])
        self.assertIn("无口播", response["prompt"])

    def test_creator_nak_excludes_expired_policy_and_missing_commission(self):
        self.enable("creator-ops")
        self.library = "skills/creator-ops/items/"
        self.add("已失效的样品礼盒", title="Nak", valid_until="2001-01-01")
        args = dict(skill="creator-ops", task="creator_reply", input="Nak!",
                    options={"stage": "reply", "sample_policy": "free", "sample_until": "2001-01-01"})
        result = self.run_prompt(**args)
        self.assertEqual(result["missing_fields"], ["佣金", "样品政策"])
        self.assertIn("已过期", " ".join(result["warnings"]))
        self.assertEqual(result["citations"], [])
        for part in ("有意愿", "尚未确认", "Terima kasih", "佣金待核实", "样品政策待核实"):
            self.assertIn(part, result["prompt"])
        for part in ("免费样品", "样品礼盒", "%"):
            self.assertNotIn(part, result["prompt"])
        self.assertFalse(PurchaseOrder.objects.exists())
        self.assertFalse(StockLedger.objects.exists())

    def test_creator_stage_limits_and_common_contact_redaction(self):
        self.enable("creator-ops")
        args = dict(skill="creator-ops", task="creator_reply", input="Nak @demo 0123456789")
        self.library = "skills/creator-ops/items/"
        self.add("请联系 test@example.invalid", title="Nak", source="https://example.invalid")
        for stage in ("screen", "invite", "reply", "sample", "post"):
            result = self.run_prompt(**args, options={"stage": stage, "goal": "联系 @demo", "commission_percent": "13.5",
                                                     "sample_policy": "free"})
            self.assertEqual(result["missing_fields"], [])
            self.assertIn("13.50%", result["prompt"])
            self.assertIn("已核实样品政策", result["prompt"])
            row = SkillRun.objects.get(pk=result["id"])
            for token in ("@demo", "0123456789", "example.invalid"):
                self.assertNotIn(token, str(result) + str(row.payload) + str(row.prompt))
        for invalid in ({"stage": "send"}, {"stage": "invite", "commission_percent": 101},
                        {"stage": "invite", "sample_until": "2026-02-31"}):
            self.run_prompt(400, **args, options=invalid)

    def test_expiry_blocks_old_prompt_replay_copy_search_and_adoption(self):
        from datetime import timedelta
        from . import briefs

        self.enable("creator-ops")
        self.library = "skills/creator-ops/items/"
        today = briefs.today()
        self.add("当日有效话术", valid_until=str(today))
        args = dict(skill="creator-ops", task="creator_reply", options={"stage": "invite"})
        entry = self.run_prompt(**args)
        self.assertIn("当日有效话术", entry["prompt"])
        terms = self.run_prompt(input="面霜", skill="creator-ops", task="creator_reply", request_id="offer-1",
                                options={"stage": "invite", "commission_percent": 7, "commission_until": str(today)})
        self.assertIn("7.00%", terms["prompt"])
        self.assertEqual(terms["citations"], [])
        with patch.object(briefs, "today", return_value=today + timedelta(days=1)):
            for old in (entry, terms):
                path = "runs/" + old["id"] + "/"
                self.assertEqual(self.send(path)["prompt"], "")
                self.send(path + "adopt/", {}, 409)
            self.assertEqual(self.send("skills/creator-ops/search/", {"input": "帆布包"})["results"], [])
            self.assertEqual(self.run_prompt(**args)["citations"], [])
            self.assertNotIn("7.00%", self.run_prompt(input="面霜", skill="creator-ops", task="creator_reply",
                                                      options=terms["options"])["prompt"])
