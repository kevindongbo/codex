from datetime import timedelta
from uuid import uuid4

from django.test import TestCase
from django.utils import timezone

from . import test_chat as chat, tests as base
from .models import Agent, SkillRun


class HandoffTests(TestCase):
    as_user = base.XiaolingTests.as_user
    send = base.XiaolingTests.send
    grant = base.XiaolingTests.grant
    add = base.XiaolingTests.add
    enable = base.XiaolingTests.enable
    run_prompt = base.XiaolingTests.run_prompt
    configure = chat.ChatTests.configure
    confirm = chat.ChatTests.confirm
    request_data = chat.ChatTests.request_data

    def setUp(self):
        chat.ChatTests.setUp(self)
        self.enable("short-video")
        self.enable("video-prompt")
        self.library = "skills/short-video/items/"
        self.knowledge = self.add("脚本库禁止传递原文")
        self.library = "skills/video-prompt/items/"
        self.add("目标库独有资料")
        self.configure("skills/short-video/model/")
        self.configure("skills/video-prompt/model/")
        self.shots = [{"number": 1, "start": 0, "end": 3, "text": "未选中的开场"},
                      {"number": 2, "start": 3, "end": 15, "text": "背上帆布包，走出家门"}]
        self.source_data = dict(skill="short-video", task="script", sku_id=str(self.sku.pk),
                                product_id=str(self.product.pk), input="帆布包 过去的个人材料",
                                options={"duration_seconds": 15, "scene": "门厅", "constraints": "同一款帆布包"})
        self.transport.return_value = (200, chat.completed({
            "shots": self.shots, "duration_seconds": 15, "continuity_notes": ["内部检查项"], "sources": [1],
        }))
        self.source = self.send("runs/", self.confirm(**self.source_data), 201)
        self.selection = {"source_id": self.source["id"], "target": "video-prompt", "shots": [2]}

    def preview(self, status=201, **options):
        return self.send("handoffs/", {**self.selection, **options}, status)

    def accept(self, proposal, status=200):
        return self.send("handoffs/" + proposal["id"] + "/confirm/", {"payload": proposal["payload"]}, status)

    def submit(self, payload, status=201):
        return self.send("runs/", {**payload, "request_id": str(uuid4()), "mode": "prompt"}, status)

    def test_only_selected_shots_and_explicit_fields_reach_target(self):
        proposal = self.preview()
        for private in ("未选中的开场", "脚本库禁止传递原文", "过去的个人材料", "内部检查项",
                        "同一款帆布包", "DEMO-A", "门厅", "4819.24"):
            self.assertNotIn(private, str(proposal))
        self.assertIn("02 | 3-15 | 背上帆布包", proposal["payload"]["input"])
        self.assertEqual(proposal["payload"]["options"]["focus_shot"], 2)
        self.submit({**proposal["payload"], "handoff_id": proposal["id"]}, 409)
        payload = self.accept(proposal)
        self.assertEqual(self.accept(proposal), payload)
        self.assertEqual(SkillRun.objects.count(), 1)
        self.transport.assert_called_once()
        result = self.submit(payload)
        self.assertIn("目标库独有资料", result["prompt"])
        self.assertNotIn("脚本库禁止传递原文", result["prompt"])
        self.assertNotIn("未选中的开场", result["prompt"])
        self.assertEqual(result["handoff_id"], proposal["id"])
        self.submit({**payload, "input": "02 | 3-15 | 被篡改"}, 409)
        self.transport.return_value = (200, chat.completed({
            "global_prompt": "Bag", "shot_prompts": [self.shots[1]], "negative_prompt": "No captions",
            "reference_checklist": ["Bag"], "sources": [1],
        }))
        chat_result = self.send("runs/", self.confirm(**payload), 201)
        self.assertEqual(chat_result["status"], "completed")
        self.assertNotIn("未选中的开场", self.transport.call_args.args[1]["input"])
        self.assertEqual(self.transport.call_count, 2)

    def test_only_an_exact_excerpt_of_a_selected_shot_can_be_forwarded(self):
        self.preview(400, excerpts={"1": "未选中"})
        self.preview(400, excerpts={"2": "额外的未核实内容"})
        self.preview(400, excerpts={"2": ""})
        proposal = self.preview(target="copywriting", excerpts={"2": "背上帆布包"})
        self.assertEqual(proposal["payload"]["input"], "背上帆布包")
        result = self.submit(self.accept(proposal))
        self.assertNotIn("走出家门", str(result))
        self.assertIn("背上帆布包", result["prompt"])
        self.transport.assert_called_once()

    def test_preview_tampering_cancel_expiry_and_user_scope(self):
        self.preview(400, shots=[])
        self.preview(400, shots=[9])
        self.preview(400, shots=[1, 1])
        self.preview(400, attachment_ids=["private"])
        self.preview(400, target="short-video")
        proposal = self.preview(include_product=True, include_constraints=True)
        self.assertIn("DEMO-A", str(proposal["product"]))
        self.assertNotIn("4819.24", str(proposal))
        self.assertEqual(proposal["payload"]["options"]["constraints"], "同一款帆布包")
        self.accept({**proposal, "payload": {**proposal["payload"], "input": "伪造"}}, 409)
        self.as_user(self.person)
        self.accept(proposal, 404)
        self.preview(404)
        self.as_user(self.owner)
        self.send("handoffs/" + proposal["id"] + "/", {}, 204, "delete")
        self.accept(proposal, 404)
        from .models import Handoff
        expired = self.preview()
        Handoff.objects.filter(pk=expired["id"]).update(created_at=timezone.now() - timedelta(hours=1))
        self.accept(expired, 409)

    def test_old_preview_and_confirmed_history_are_rechecked(self):
        proposal = self.preview()
        payload = self.accept(proposal)
        result = self.submit(payload)
        prepared = self.confirm(**payload)
        self.send("items/" + self.knowledge["id"] + "/", {"version": 1}, method="delete")
        self.accept(proposal, 409)
        self.submit(payload, 409)
        self.send("runs/", prepared, 409)
        detail = self.send("runs/" + result["id"] + "/")
        self.assertEqual(detail["status"], "outdated")
        self.assertNotIn("背上帆布包", str(detail))
        self.assertNotIn("背上帆布包", str(self.send("runs/?skill=video-prompt")))
        self.send("runs/" + result["id"] + "/adopt/", {}, 409)
        self.transport.assert_called_once()

    def test_role_versions_sku_and_source_deletion_invalidate_handoff(self):
        old = self.preview()
        self.sku.attributes = {"颜色": "新的颜色"}
        self.sku.save()
        self.accept(old, 409)
        old = self.preview()
        skill = Agent.objects.get(code="video-prompt").skill
        skill.version += 1
        skill.save()
        self.accept(old, 409)
        old = self.preview()
        self.send("runs/" + self.source["id"] + "/", {}, 204, "delete")
        self.accept(old, 409)

    def test_manual_script_and_other_destinations_have_no_implicit_model_call(self):
        prompt = self.run_prompt(**self.source_data)
        self.preview(400, source_id=prompt["id"])
        manual = self.preview(source_id=prompt["id"], shots=[], manual="02 | 3-15 | 手动分镜")
        self.assertIn("手动分镜", self.submit(self.accept(manual))["prompt"])
        self.preview(400, manual="01 | 0-3 | 伪造")
        self.enable("creator-ops")
        for target in ("copywriting", "creator-ops"):
            result = self.submit(self.accept(self.preview(target=target, shots=[1])))
            self.assertIn("未选中的开场", result["prompt"])
            self.assertNotIn("背上帆布包", result["prompt"])
        self.transport.assert_called_once()

    def test_both_roles_require_grants_and_preview_is_personal(self):
        def grant(code, level):
            path = f"skills/{code}/grants/"
            self.send(path, {"member_id": str(self.member.pk), "level": level,
                             "version": self.send(path)["version"]}, method="put")

        grant("short-video", "use")
        self.as_user(self.person)
        own = self.run_prompt(**self.source_data)
        selection = {"source_id": own["id"], "manual": "02 | 3-15 | 手动确认", "shots": []}
        self.preview(404, **selection)
        self.as_user(self.owner)
        grant("video-prompt", "use")
        self.as_user(self.person)
        self.preview(404)  # Both grants do not give access to another member's script.
        preview = self.preview(**selection)
        payload = self.accept(preview)
        self.assertIn("手动确认", self.submit(payload)["prompt"])
        self.as_user(self.owner)
        self.accept(preview, 404)
        grant("short-video", "none")
        self.as_user(self.person)
        self.submit(payload, 409)
        self.assertNotIn("手动确认", str(self.send("runs/?skill=video-prompt")))

    def test_revoke_source_during_target_generation(self):
        payload = self.accept(self.preview())
        approved = self.confirm(**payload)

        def withdraw(*args):
            self.send("skills/short-video/", {"version": 1, "enabled": False}, method="patch")
            return 200, chat.completed({
                "global_prompt": "Bag", "shot_prompts": [self.shots[1]], "negative_prompt": "No captions",
                "reference_checklist": [], "sources": [],
            })

        self.transport.side_effect = withdraw
        result = self.send("runs/", approved, 201)
        self.assertEqual(result["status"], "outdated")
        self.assertIsNone(result["answer"])
        self.assertIsNone(SkillRun.objects.get(pk=result["id"]).call.answer)
        self.assertEqual(result["usage"]["cost_usd"], "0.000300000")
