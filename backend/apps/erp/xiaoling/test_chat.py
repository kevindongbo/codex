"""All provider traffic here is intercepted at the transport boundary."""
import json
from datetime import timedelta
from unittest.mock import patch
from uuid import uuid4

from django.test import TestCase, override_settings
from django.utils import timezone

from ..models import AIInvocationLog, AIProviderConfig, Organization, PurchaseOrder, StockLedger
from . import briefs, tests as base
from .models import SkillRun


def completed(result=None, **overrides):
    if result is None:
        result = {"drafts": ["Ke pejabat", "Beg santai", "Gaya harian"], "tags": ["#beg"], "sources": []}
    return {
        "status": "completed",
        "output": [
            {"type": "reasoning", "summary": []},
            {"type": "message", "role": "assistant", "content": [
                {"type": "output_text", "text": json.dumps(result, ensure_ascii=False)},
            ]},
        ],
        "usage": {"input_tokens": 100, "input_tokens_details": {"cached_tokens": 40}, "output_tokens": 20},
        **overrides,
    }


class ChatTests(TestCase):
    as_user = base.XiaolingTests.as_user
    send = base.XiaolingTests.send
    grant = base.XiaolingTests.grant
    add = base.XiaolingTests.add
    enable = base.XiaolingTests.enable
    run_prompt = base.XiaolingTests.run_prompt

    def setUp(self):
        base.XiaolingTests.setUp(self)
        self.provider = AIProviderConfig.objects.create(
            organization=self.org, name="测试服务", model_name="demo-model",
            api_base_url="https://api.openai.com/v1", api_key_encrypted="mock-only",
            default_parameters={"tools": ["ignored"], "store": True}, max_retries=5,
        )
        self.path = "skills/copywriting/model/"
        self.billing = {
            "provider_id": str(self.provider.pk), "enabled": True, "version": 0,
            "input_price": "2", "cached_price": "0.5", "output_price": "8",
            "monthly_budget": "5.00", "max_output_tokens": 1024, "timeout_seconds": 25,
        }
        self.transport = self.enterContext(patch("apps.erp.xiaoling.responses.post", return_value=(200, completed())))
        self.old = self.enterContext(patch("apps.erp.integrations.invoke_ai"))

    def configure(self, path=None, status=200, **changes):
        return self.send(path or self.path, {**self.billing, **changes}, status, "put")

    def request_data(self, **changes):
        return {"request_id": str(uuid4()), "mode": "chat", "skill": "copywriting",
                "task": "product_title", "input": "帆布包", **changes}

    def confirm(self, **changes):
        data = self.request_data(**changes)
        preview = self.send("runs/preview/", data)
        self.assertNotIn("mock-only", str(preview))
        return {**data, "preview_id": preview["preview_id"]}

    def test_prompt_only_pilot_blocks_existing_binding_and_old_preview(self):
        self.configure()
        pending = self.confirm()
        with override_settings(XIAOLING_PILOT_REVISION="a" * 40):
            profile = self.send("skills/")
            self.assertEqual(profile["pilot_revision"], "a" * 40)
            self.assertFalse(profile["skills"][0]["can_chat"])
            self.assertFalse(self.send(self.path)["available"])
            self.configure(version=1, status=403)
            self.send(self.path + "reconcile/", {}, 403)
            self.send("runs/preview/", self.request_data(), 403)
            self.send("runs/", pending, 403)
            check = self.send("skills/copywriting/pilot-check/", {
                "members": [str(self.member.pk)], "mode": "chat",
            })
            self.assertEqual(check["checks"][-1]["state"], "blocked")
            self.assertFalse(SkillRun.objects.exists())
            self.assertFalse(self.run_prompt()["model_called"])
            self.assertFalse(AIInvocationLog.objects.exists())
            self.transport.assert_not_called()
            self.old.assert_not_called()
        self.assertTrue(self.send(self.path)["available"])

    def test_approval_and_separation_from_prompt(self):
        self.send("runs/preview/", self.request_data(), 409)
        self.assertTrue(self.send(self.path)["providers"])
        self.assertNotIn("mock-only", str(self.configure()))
        self.configure(status=409)
        self.configure(status=400, version=1, cached_price="3")
        self.configure(status=400, version=1, input_price="-1")
        self.grant("use")
        self.as_user(self.person)
        self.send(self.path, status=403)
        self.configure(status=403)
        self.assertNotIn("input_price", str(self.send("skills/")))
        self.send("runs/", self.request_data(), 400)
        self.send("runs/preview/", self.request_data(model="different"), 400)
        data = self.confirm()
        self.send("runs/", {**data, "input": "换内容"}, 409)
        self.assertFalse(self.run_prompt()["model_called"])
        self.assertFalse(AIInvocationLog.objects.exists())
        self.transport.assert_not_called()
        self.old.assert_not_called()

    def test_provider_scope_endpoint_and_model_changes(self):
        other = Organization.objects.create(name="其他", slug="other")
        for key, value in (("api_base_url", "https://example.invalid/v1"), ("enabled", False),
                           ("organization", other)):
            original = getattr(self.provider, key)
            setattr(self.provider, key, value)
            self.provider.save()
            self.configure(status=400)
            self.assertEqual(self.send(self.path)["providers"], [])
            setattr(self.provider, key, original)
            self.provider.save()
        self.configure()
        data = self.confirm()
        self.provider.model_name = "changed-model"
        self.provider.save()
        self.send("runs/", data, 409)
        self.transport.assert_not_called()

    def test_responses_payload_usage_cache_and_replay(self):
        self.configure()
        self.add("仅允许本库标记")
        self.run_prompt(input="过去的个人历史")
        data = self.confirm(product_id=str(self.product.pk), sku_id=str(self.sku.pk))
        self.transport.return_value = (200, completed({"drafts": ["A", "B", "C"], "tags": [], "sources": [1]}))
        result = self.send("runs/", data, 201)
        self.assertEqual(result["status"], "completed")
        self.assertEqual(result["answer"]["drafts"], ["A", "B", "C"])
        self.assertEqual(result["prompt"], "")
        self.assertEqual(result["usage"]["cost_usd"], "0.000300000")
        self.assertEqual(result["usage"]["cached_tokens"], 40)
        self.assertEqual(self.send("runs/", data)["id"], result["id"])
        self.send("runs/", {**data, "input": "另一款"}, 409)
        self.transport.assert_called_once()
        provider, body, timeout = self.transport.call_args.args
        self.assertEqual((provider, timeout), (self.provider, 25))
        self.assertEqual(body["model"], "demo-model")
        self.assertFalse(body["store"])
        self.assertEqual(body["max_output_tokens"], 1024)
        self.assertEqual(body["text"]["format"]["type"], "json_schema")
        self.assertNotIn("tools", body)
        self.assertNotIn("messages", body)
        self.assertIn("三条角度", body["instructions"])
        self.assertIn("仅允许本库标记", body["input"])
        self.assertIn("DEMO-A", body["input"])
        for forbidden in ("4819.24", "internal-only", "do-not-include", "过去的个人历史", "mock-only"):
            self.assertNotIn(forbidden, str(body))
        log = AIInvocationLog.objects.get()
        self.assertEqual((log.requested_by, log.attempts, log.input_tokens, log.output_tokens), (self.owner, 1, 100, 20))
        path = "runs/" + result["id"] + "/"
        self.assertTrue(self.send(path + "adopt/", {})["adopted"])
        self.send(path, {}, 204, "delete")
        self.send("runs/", data, 409)
        self.configure(version=1, input_price="20")
        summary = self.send(self.path)["usage"]
        self.assertEqual((summary["requests"], summary["cost_usd"]), (1, "0.000300000"))
        self.assertEqual(summary["held_usd"], "0.000000000")
        self.old.assert_not_called()

    def test_reserve_prevents_simultaneous_spend_and_duplicate_call(self):
        self.configure(monthly_budget="0.02", max_output_tokens=1800, input_price="0.1", cached_price="0")
        data = self.confirm()
        second = self.confirm()

        def during_call(*args):
            self.assertEqual(self.send("runs/", data)["status"], "pending")
            self.send("runs/", second, 429)
            self.assertEqual(AIInvocationLog.objects.count(), 1)
            return 200, completed()

        self.transport.side_effect = during_call
        result = self.send("runs/", data, 201)
        self.assertEqual(result["status"], "completed")
        self.transport.assert_called_once()
        self.configure(version=1, monthly_budget="0")
        self.send("runs/preview/", self.request_data(), 429)
        self.assertFalse(self.run_prompt()["model_called"])

    def test_quota_is_per_user_rechecked_on_send_and_resets_in_malaysia(self):
        self.configure(status=400, daily_limit=-1)
        self.configure(daily_limit=1)
        self.assertEqual(self.send(self.path)["binding"]["daily_limit"], 1)
        approved = self.confirm()
        second = self.confirm()
        row = self.send("runs/", approved, 201)
        self.assertEqual(self.send("runs/", approved)["id"], row["id"])
        self.send("runs/", second, 429)
        self.send("runs/" + row["id"] + "/", status=204, method="delete")
        self.send("runs/preview/", self.request_data(), 429)
        self.assertFalse(self.run_prompt()["model_called"])
        self.grant("use")
        self.as_user(self.person)
        preview = self.send("runs/preview/", self.request_data())
        self.assertEqual((preview["daily_remaining"], preview["daily_limit"]), (1, 1))
        self.send("runs/", self.confirm(), 201)
        self.send("runs/preview/", self.request_data(), 429)
        self.as_user(self.owner)
        with patch.object(briefs, "today", return_value=briefs.today() + timedelta(days=1)):
            self.assertEqual(self.send("runs/preview/", self.request_data())["daily_remaining"], 1)
            self.send("runs/", second, 409)
        self.assertEqual(self.transport.call_count, 2)
        self.configure(version=1, daily_limit=None)
        self.assertIsNone(self.send("runs/preview/", self.request_data())["daily_remaining"])

    def test_statistics_exclude_unresolved_requests_from_failure_rate(self):
        self.configure()
        self.assertIsNone(self.send(self.path)["usage"]["failure_percent"])
        self.send("runs/", self.confirm(), 201)
        self.transport.return_value = (429, {})
        self.send("runs/", self.confirm(), 201)
        self.transport.side_effect = TimeoutError
        self.send("runs/", self.confirm(), 201)
        AIInvocationLog.objects.filter(status="success").update(latency_ms=300)
        AIInvocationLog.objects.filter(status="failed").update(latency_ms=600)
        usage = self.send(self.path)["usage"]
        self.assertEqual((usage["requests"], usage["pending"], usage["failures"]), (3, 1, 1))
        self.assertEqual((usage["failure_percent"], usage["average_latency_ms"]), (50, 450))

    def test_timeout_retains_hold_and_owner_reconciles_once(self):
        self.configure()
        data = self.confirm()
        self.transport.side_effect = TimeoutError
        failed = self.send("runs/", data, 201)
        self.assertEqual((failed["status"], failed["error_code"]), ("uncertain", "timeout"))
        self.assertEqual(self.send("runs/", data)["status"], "uncertain")
        self.transport.assert_called_once()
        report = self.send(self.path)
        self.assertGreater(float(report["usage"]["held_usd"]), 0)
        self.send("runs/" + failed["id"] + "/adopt/", {}, 409)
        reconcile = {"call_id": report["unresolved"][0]["id"], "input_tokens": 100,
                     "output_tokens": 20, "cached_tokens": 40}
        self.grant("use")
        self.as_user(self.person)
        self.send(self.path + "reconcile/", reconcile, 403)
        self.as_user(self.owner)
        self.configure(version=1, input_price="20")
        self.send(self.path + "reconcile/", reconcile)
        self.send(self.path + "reconcile/", reconcile, 409)
        current = self.send(self.path)["usage"]
        self.assertEqual((current["held_usd"], current["cost_usd"]), ("0.000000000", "0.000300000"))
        self.assertEqual(self.send("runs/", data)["status"], "failed")
        self.transport.assert_called_once()

    def test_failures_never_retry_or_expose_raw_responses(self):
        self.configure()
        refusal = [{"type": "message", "role": "assistant", "content": [{"type": "refusal", "refusal": "private"}]}]
        cases = [
            (401, {"error": {"message": "private"}}, "authentication"),
            (403, {}, "permission"), (429, {}, "rate_limit"),
            (429, {"error": {"code": "insufficient_quota"}}, "quota"),
            (502, {}, "upstream"), (200, {}, "malformed"), (200, [], "malformed"),
            (200, completed(output=refusal), "refusal"), (200, completed(status="incomplete"), "incomplete"),
            (200, completed({"drafts": ["a", "b", "c"], "tags": [], "sources": [9]}), "invalid_output"),
            (200, completed({"drafts": ["a"], "tags": [], "sources": []}), "invalid_output"),
            (200, completed(usage={"input_tokens": -2, "output_tokens": 5}), "invalid_usage"),
        ]
        for status, body, error in cases:
            with self.subTest(error=error):
                self.transport.return_value = (status, body)
                data = self.confirm()
                row = self.send("runs/", data, 201)
                self.assertEqual(row["error_code"], error)
                self.assertIsNone(row["answer"])
                self.assertNotIn("private", str(row))
                self.assertEqual(self.send("runs/", data)["id"], row["id"])
        self.assertEqual(self.transport.call_count, len(cases))
        self.assertFalse(AIInvocationLog.objects.filter(error_message__contains="private").exists())
        self.assertEqual(self.send(self.path)["usage"]["requests"], len(cases))

    def test_revocation_during_generation_discards_answer_and_accounts_for_usage(self):
        self.configure()
        self.grant("use")
        self.as_user(self.person)
        data = self.confirm()

        def revoke(*args):
            self.as_user(self.owner)
            self.grant("none")
            self.as_user(self.person)
            return 200, completed()

        self.transport.side_effect = revoke
        self.send("runs/", data, 404)
        self.assertEqual(SkillRun.objects.get().call.answer, None)
        self.as_user(self.owner)
        self.assertEqual(self.send(self.path)["usage"]["cost_usd"], "0.000300000")
        self.grant("use")
        self.as_user(self.person)
        self.assertIsNone(self.send("runs/", data)["answer"])
        self.transport.assert_called_once()

    def test_recheck_knowledge_before_send_and_after_response(self):
        self.configure()
        draft = self.confirm()
        entry = self.add("有效内容")
        self.send("runs/", draft, 409)
        self.transport.assert_not_called()

        def withdraw(*args):
            self.send("items/" + entry["id"] + "/", {"version": 1}, method="delete")
            return 200, completed()

        self.transport.side_effect = withdraw
        result = self.send("runs/", self.confirm(), 201)
        self.assertEqual(result["status"], "outdated")
        self.assertIsNone(result["answer"])
        self.assertIsNone(SkillRun.objects.get().call.answer)
        self.assertEqual(result["citations"], [])
        self.assertEqual(self.send(self.path)["usage"]["requests"], 1)

    def test_recheck_product_and_full_library_before_accepting_the_result(self):
        self.configure()
        selected = {"sku_id": str(self.sku.pk), "product_id": str(self.product.pk)}

        def change_sku(*args):
            self.sku.attributes = {"颜色": "变更颜色"}
            self.sku.save()
            return 200, completed()

        def disable_sku(*args):
            self.sku.active = False
            self.sku.save()
            return 200, completed()

        def publish(*args):
            self.add("帆布包新规则")
            return 200, completed()

        for change in (publish, change_sku, disable_sku):
            self.transport.side_effect = change
            data = self.confirm(**selected)
            result = self.send("runs/", data, 201)
            self.assertEqual(result["status"], "outdated")
            self.assertIsNone(result["answer"])
            self.assertIsNone(self.send("runs/", data)["answer"])
        self.assertEqual(self.send(self.path)["usage"]["cost_usd"], "0.000900000")
        self.assertEqual(self.transport.call_count, 3)

    def test_four_models_use_only_their_own_knowledge_and_validate_timing(self):
        script = "01 | 0-3 | 帆布包\n02 | 3-15 | 出门"
        shots = [{"number": 1, "start": 0, "end": 3, "text": "镜头一"},
                 {"number": 2, "start": 3, "end": 15, "text": "镜头二"}]
        cases = [
            ("copywriting", "product_title", {}, {"drafts": ["a", "b", "c"], "tags": []}),
            ("short-video", "script", {"duration_seconds": 15, "scene": "街道"},
             {"shots": shots, "duration_seconds": 15, "continuity_notes": []}),
            ("creator-ops", "creator_reply", {"stage": "reply"},
             {"intent": "有意愿", "reply_ms": "Boleh saya tahu pilihan awak?", "summary_zh": "先确认", "next_steps": []}),
            ("video-prompt", "shot_prompts", {"duration_seconds": 15, "constraints": "同一款"},
             {"global_prompt": "Same bag", "shot_prompts": shots, "negative_prompt": "No overlay", "reference_checklist": []}),
        ]
        for i, (code, *_) in enumerate(cases):
            if i:
                self.enable(code)
            self.library = f"skills/{code}/items/"
            self.add(f"独立资料{i}")
            self.configure(f"skills/{code}/model/")
        for i, (code, task, options, answer) in enumerate(cases):
            self.transport.return_value = (200, completed({**answer, "sources": [1]}))
            data = self.confirm(skill=code, task=task, options=options, input=script if i == 3 else "帆布包")
            result = self.send("runs/", data, 201)
            self.assertEqual(result["status"], "completed", result)
            body = self.transport.call_args.args[1]
            self.assertEqual("镜头的 number" in body["instructions"], task in ("script", "shot_prompts"))
            self.assertEqual("三条不重复" in body["instructions"], task == "product_title")
            for j in range(4):
                self.assertEqual(f"独立资料{j}" in body["input"], i == j)
        shots[0]["end"] = 7
        self.transport.return_value = (200, completed({**cases[3][3], "sources": []}))
        self.assertEqual(self.send("runs/", self.confirm(skill=code, task=task, options=options,
                                                         input=script), 201)["error_code"], "invalid_output")
        self.assertFalse(PurchaseOrder.objects.exists())
        self.assertFalse(StockLedger.objects.exists())

    def test_config_pause_and_month_rollover_are_isolated(self):
        self.configure()
        approved = self.confirm()
        changed = self.send(self.path, {"enabled": False, "version": 1}, method="put")
        self.assertFalse(changed["available"])
        self.send("runs/", approved, 409)
        self.assertEqual(self.send(self.path)["usage"]["requests"], 0)
        self.configure(version=2)
        self.send("runs/", approved, 409)
        result = self.send("runs/", self.confirm(), 201)
        self.assertTrue(result["model_called"])
        with patch("apps.erp.xiaoling.billing.month", return_value=timezone.localdate().replace(day=1) + timedelta(days=65)):
            usage = self.send(self.path)["usage"]
            self.assertEqual(usage["requests"], 0)
            self.assertEqual(usage["remaining_usd"], "5.000000000")
        self.assertEqual(self.send(self.path)["usage"]["requests"], 1)

    def test_bad_duration_and_unapproved_offers_are_not_shown(self):
        self.enable("creator-ops")
        self.configure("skills/creator-ops/model/")
        self.transport.return_value = (200, completed({
            "intent": "有意愿", "reply_ms": "Komisen 21% dan sampel percuma!", "summary_zh": "未确认",
            "next_steps": [], "sources": [],
        }))
        data = self.confirm(skill="creator-ops", task="creator_reply", input="Nak", options={"stage": "reply"})
        row = self.send("runs/", data, 201)
        self.assertEqual(row["error_code"], "invalid_output")
        self.assertNotIn("21%", str(row))
        self.assertIsNotNone(row["usage"]["cost_usd"])
        self.enable("short-video")
        self.configure("skills/short-video/model/")
        self.transport.return_value = (200, completed({
            "shots": [{"number": 1, "start": 0, "end": 3, "text": "缺少后续镜头"}],
            "duration_seconds": 15, "continuity_notes": [], "sources": [],
        }))
        data = self.confirm(skill="short-video", task="script", options={"scene": "玄关", "duration_seconds": 15})
        self.assertEqual(self.send("runs/", data, 201)["error_code"], "invalid_output")


class TransportTests(TestCase):
    def test_fixed_https_target_and_no_redirect(self):
        from types import SimpleNamespace
        from . import responses

        provider = SimpleNamespace(api_key_encrypted=None)
        with patch.object(responses, "HTTPSConnection") as connection, patch.object(
            responses, "decrypt_secret", return_value=uuid4().hex,
        ):
            client = connection.return_value
            reply = client.getresponse.return_value
            reply.status = 307
            reply.read.return_value = b"redirect"
            status, body = responses.post(provider, {"store": False}, 7)
            self.assertEqual((status, body), (307, {}))
            connection.assert_called_once_with("api.openai.com", timeout=7)
            self.assertEqual(client.request.call_count, 1)
            self.assertEqual(client.request.call_args.args[:2], ("POST", "/v1/responses"))
            self.assertEqual(json.loads(client.request.call_args.args[2]), {"store": False})
            client.close.assert_called_once()
