"""Skill publication, owner-only recycling and preservation of existing work."""
from django.test import TestCase

from . import tests as base
from .models import Agent, SkillRun
from . import test_chat as chat


class VersionTests(TestCase):
    setUp = chat.ChatTests.setUp
    as_user = base.XiaolingTests.as_user
    send = base.XiaolingTests.send
    grant = base.XiaolingTests.grant
    add = base.XiaolingTests.add
    enable = base.XiaolingTests.enable
    run_prompt = base.XiaolingTests.run_prompt
    configure = chat.ChatTests.configure
    confirm = chat.ChatTests.confirm
    request_data = chat.ChatTests.request_data
    root = "skills/copywriting/"

    def checkpoint(self, **values):
        state = self.send(self.root + "versions/")
        return {"version": state["version"], "draft_revision": state["draft_revision"], **values}

    def publish(self, text):
        self.send(self.root + "versions/", self.checkpoint(instruction=text))
        self.send(self.root + "versions/try/", self.checkpoint(input="帆布包"))
        return self.send(self.root + "publish/", self.checkpoint())

    def test_draft_trial_publish_and_restore_are_scoped(self):
        self.enable("short-video")
        other = self.send("skills/short-video/versions/")
        initial = self.send(self.root + "versions/")
        self.assertEqual([v["number"] for v in initial["history"]], [1])
        v1 = initial["instruction"]
        old = self.checkpoint()
        self.send(self.root + "versions/", {**old, "instruction": "仅此角色新指令"})
        self.send(self.root + "versions/", {**old, "instruction": "并发写入"}, 409)
        self.assertIn(v1, self.run_prompt()["prompt"])
        head = self.checkpoint()
        self.send(self.root + "publish/", head, 409)
        trial = self.send(self.root + "versions/try/", {**head, "input": "帆布包"})
        self.assertIn("仅此角色新指令", trial["prompt"])
        self.assertEqual(SkillRun.objects.count(), 1)
        result = self.send(self.root + "publish/", head)
        self.assertEqual(result["version"], 2)
        self.assertIn("仅此角色新指令", self.run_prompt()["prompt"])
        self.send(self.root + "publish/", head, 409)
        self.send(self.root + "versions/", self.checkpoint(from_version=1))
        self.send(self.root + "versions/try/", self.checkpoint(input="新测试"))
        restored = self.send(self.root + "publish/", self.checkpoint())
        self.assertEqual((restored["version"], restored["instruction"]), (3, v1))
        self.assertEqual([v["instruction"] for v in restored["history"]], [v1, "仅此角色新指令", v1])
        self.assertEqual(restored["history"][0]["from_version"], 1)
        self.assertEqual(self.send("skills/short-video/versions/"), other)
        self.transport.assert_not_called()

    def test_draft_changes_invalidate_trial_and_discard_never_publishes(self):
        self.send(self.root + "publish/", status=405)
        self.send(self.root + "versions/", self.checkpoint(instruction="改稿一"))
        self.send(self.root + "versions/try/", self.checkpoint(input="测试"))
        old = self.checkpoint()
        self.send(self.root + "versions/", self.checkpoint(instruction="改稿二"))
        self.send(self.root + "publish/", old, 409)
        self.send(self.root + "publish/", self.checkpoint(), 409)
        state = self.send(self.root + "versions/discard/", self.checkpoint())
        self.assertIsNone(state["draft"])
        self.assertEqual(state["version"], 1)
        self.send(self.root + "versions/", self.checkpoint(from_version=999), 404)
        self.send(self.root + "versions/", self.checkpoint(instruction=""), 400)

    def test_knowledge_publisher_cannot_change_instructions(self):
        self.grant("publish")
        self.as_user(self.person)
        self.send(self.root + "versions/", status=403)
        self.send(self.root + "versions/", {"instruction": "改稿"}, 403)
        self.send(self.root + "publish/", {}, 403)
        self.as_user(self.owner)
        self.grant("manage")
        self.as_user(self.person)
        self.assertEqual(self.publish("角色负责人新指令")["version"], 2)
        self.send(self.root + "grants/", status=403)
        self.send(self.root + "impact/", status=403)
        self.send(self.path, status=403)

    def test_version_rechecked_on_send_and_on_completion(self):
        self.configure()
        preview = self.confirm()
        self.publish("版本二")
        self.send("runs/", preview, 409)
        self.transport.assert_not_called()

        def change(*args):
            self.publish("版本三")
            return 200, chat.completed()

        self.transport.side_effect = change
        result = self.send("runs/", self.confirm(), 201)
        self.assertEqual(result["status"], "outdated")
        self.assertIsNone(result["answer"])
        self.assertEqual(result["usage"]["cost_usd"], "0.000300000")

    def test_recycle_during_call_then_restore_disabled_without_grants(self):
        self.enable("short-video")
        self.configure()
        self.grant("use")
        self.add("保留知识")
        removed = self.add("旧条目")
        self.send("items/" + removed["id"] + "/", {"version": 1}, method="delete")
        stale = self.send(self.root + "impact/")

        def recycle(*args):
            self.send(self.root + "recycle/", {"confirmation": stale["confirmation"]}, 409)
            impact = self.send(self.root + "impact/")
            self.assertEqual([impact[k] for k in ("items", "members", "runs", "pending")], [1, 1, 1, 1])
            self.send(self.root + "recycle/", {"confirmation": impact["confirmation"]})
            return 200, chat.completed()

        self.transport.side_effect = recycle
        self.send("runs/", self.confirm(), 404)
        self.assertIsNone(SkillRun.objects.get().call.answer)
        self.run_prompt(status=404)
        profile = self.send("skills/")
        self.assertNotIn("copywriting", [s["code"] for s in profile["available"] + profile["skills"]])
        self.as_user(self.person)
        self.assertNotIn("copywriting", str(self.send("skills/")))
        self.as_user(self.owner)
        restored = self.send(self.root + "restore/", {"version": profile["archived"][0]["version"]})
        self.assertFalse(restored["enabled"])
        self.assertFalse(self.send(self.path)["binding"]["enabled"])
        self.assertFalse(Agent.objects.get(code="copywriting").skill.grants.exists())
        self.send(self.root, {"version": restored["version"], "enabled": True}, method="patch")
        prompt = self.run_prompt()["prompt"]
        self.assertIn("保留知识", prompt)
        self.assertNotIn("旧条目", prompt)
        self.assertTrue(Agent.objects.get(code="short-video").enabled)
        self.assertTrue(self.sku.active)
        self.as_user(self.person)
        self.run_prompt(status=404)
