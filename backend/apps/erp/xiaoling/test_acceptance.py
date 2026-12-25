"""Synthetic Malaysian operating cases. No product, contact or provider data from a live shop."""
from datetime import timedelta

from django.test import TestCase

from ..models import AIInvocationLog, PurchaseOrder, SKU, StockLedger
from . import briefs, test_chat, tests
from .models import SkillRun


# Two near-identical SKUs, same keywords in separate libraries, no row presumed interchangeable.
# Each role has a title, Malay phrase, relevant text, a similar sibling SKU and a general policy.
CASES = (
    ("copywriting", "肩带长度", "strap length", "肩带按实测长度写", "窄版肩带", "标题用词", "避免最高级"),
    ("short-video", "玄关开场", "pintu masuk", "从鞋柜旁拿起包", "改用侧背动作", "反转结构", "结尾回到开场"),
    ("creator-ops", "样品政策", "sampel", "先核对申请资格", "先确认其他规格", "回复意向", "Nak 表示有兴趣"),
    ("video-prompt", "五金特写", "close-up", "固定卡扣外观", "只展示皮标正面", "镜号保留", "按原始时码输出"),
)


class OperationalTests(TestCase):
    as_user = tests.XiaolingTests.as_user
    send = tests.XiaolingTests.send
    enable = tests.XiaolingTests.enable
    add = tests.XiaolingTests.add
    run_prompt = tests.XiaolingTests.run_prompt
    request_data = test_chat.ChatTests.request_data
    configure = test_chat.ChatTests.configure
    confirm = test_chat.ChatTests.confirm

    def setUp(self):
        test_chat.ChatTests.setUp(self)
        self.sibling = SKU.objects.create(organization=self.org, product=self.product, code="DEMO-B")
        self.first = {"sku_id": str(self.sku.pk), "product_id": str(self.product.pk)}
        self.second = dict(self.first, sku_id=str(self.sibling.pk))

    def test_retrieval_matrix(self):
        errors = []
        today = briefs.today()
        for role, title, tag, body, sibling, rule, universal in CASES:
            if role != "copywriting":
                self.enable(role)
            self.library = f"skills/{role}/items/"
            a = self.add(body, title=title, tags=tag, sku_id=self.first["sku_id"], valid_until=str(today))
            b = self.add(sibling, title=title, tags=tag, sku_id=self.second["sku_id"])
            common = self.add(universal, title=rule)
            self.add("这个版本已失效", title="优惠期限", valid_until=str(today - timedelta(days=1)))
            self.add("只应在另一个问题出现", title="礼盒配色", sku_id=self.first["sku_id"])
            self.add("待核实的草稿", title=title, publish=False)
            matrix = [
                (self.first, title, [a["id"]]),
                (self.second, title, [b["id"]]),
                (self.first, "ＡＤＡ " + tag.upper() + "?", [a["id"]]),
                ({}, title, []),
                ({}, rule, [common["id"]]),
                (self.first, rule, [common["id"]]),
                (self.first, "优惠期限", []),
                (self.first, "是否支持国际保修", []),
            ]
            for scope, question, expected in matrix:
                result = self.send(f"skills/{role}/search/", {"input": question, **scope})
                if [r["item_id"] for r in result["results"]] != expected:
                    errors.append((role, question, bool(expected)))
        count = len(CASES) * len(matrix)
        self.assertEqual(errors, [], f"{count - len(errors)}/{count} exact candidate sets; failures {errors}")
        self.assertFalse(SkillRun.objects.exists())
        self.transport.assert_not_called()

    def test_match_beats_weak_same_sku_and_drafts_do_not_reorder(self):
        self.add("装饰颜色", title="窄版肩带", sku_id=self.first["sku_id"])
        precise = self.add("用实拍长度", title="肩带长度")
        path = "skills/copywriting/search/"
        query = {"input": "肩带长度", **self.first}
        results = self.send(path, query)["results"]
        self.assertEqual(results[0]["item_id"], precise["id"])
        self.assertEqual(results[0]["match"]["field"], "title")
        self.assertEqual(results[0]["match"]["scope"], "general")
        self.send("items/" + precise["id"] + "/", {"version": 1, "title": "隐藏的新标题", "body": "尚未发布"},
                  method="patch")
        self.assertEqual(results, self.send(path, query)["results"])
        self.assertNotIn("隐藏", str(results))

    def test_unrelated_selected_sku_is_not_evidence_even_for_model(self):
        self.add("不可引用的颜色说明", title="包装颜色", sku_id=self.first["sku_id"])
        self.configure()
        query = {"input": "如何申请售后保修", **self.first}
        manual = self.run_prompt(**query)
        self.assertEqual(manual["citations"], [])
        self.assertIn("不要推测", manual["prompt"])
        result = self.send("runs/", self.confirm(**query), 201)
        sent = self.transport.call_args.args[1]["input"]
        self.assertNotIn("不可引用的颜色说明", sent)
        self.assertIn("不要推测", sent)
        self.assertEqual(result["citations"], [])
        self.assertFalse(PurchaseOrder.objects.exists() or StockLedger.objects.exists())

    def test_creator_malay_terms_and_unverified_promises(self):
        self.enable("creator-ops")
        self.library = "skills/creator-ops/items/"
        self.add("先确认活动规则", title="佣金条件")
        self.add("旧条件", title="样品政策", valid_until="2000-01-01")
        self.configure("skills/creator-ops/model/")
        data = dict(skill="creator-ops", task="creator_reply", options={"stage": "reply"}, input="Nak. Berapa komisen?")
        manual = self.run_prompt(**data)
        self.assertEqual([c["title"] for c in manual["citations"]], ["佣金条件"])
        self.assertNotIn("旧条件", manual["prompt"])
        self.transport.return_value = (200, test_chat.completed({
            "intent": "询问条件", "reply_ms": "Komisen 30% dan sampel percuma!",
            "summary_zh": "待核实", "next_steps": [], "sources": [1],
        }))
        answer = self.send("runs/", self.confirm(**data), 201)
        self.assertIsNone(answer["answer"])
        self.assertEqual(answer["status"], "failed")
        self.assertEqual(AIInvocationLog.objects.count(), 1)
        self.old.assert_not_called()

    def test_member_completes_four_tasks_on_the_approved_sku(self):
        # Exercise input preparation, validation, citations and aggregation with scripted replies.
        shots = [{"number": 1, "start": 0, "end": 3, "text": "从玄关拿起帆布包"},
                 {"number": 2, "start": 3, "end": 15, "text": "镜头跟随同一人侧身，展示包带和五金"}]
        flows = (
            ("product_title", "青绿通勤包，strap 怎么写？", {},
             {"drafts": ["Beg kanvas untuk ke pejabat", "Tali beg dari dekat", "Gaya harian hijau"],
              "tags": ["#BegKanvas"]}),
            ("script", "玄关开场，出门前拿起帆布包", {"duration_seconds": 15, "scene": "鞋柜旁"},
             {"shots": shots, "duration_seconds": 15, "continuity_notes": ["保持同一款包"]}),
            ("creator_reply", "Nak. Ada sampel?", {"stage": "reply"},
             {"intent": "询问样品", "reply_ms": "Boleh saya semak syarat dulu?", "summary_zh": "先核实",
              "next_steps": ["核对申请条件"]}),
            ("shot_prompts", "01 | 0-3 | 从玄关拿起包\n02 | 3-15 | 五金特写",
             {"duration_seconds": 15, "focus_shot": 2, "constraints": "保持卡扣外观"},
             {"global_prompt": "Use the same bag", "negative_prompt": "No captions",
              "reference_checklist": ["Buckle"], "shot_prompts": [{**shots[1], "text": "Close-up of the buckle"}]}),
        )
        for case, flow in zip(CASES, flows, strict=True):
            role, title, tag, body, sibling, *_ = case
            task, question, options, answer = flow
            if role != "copywriting":
                self.enable(role)
            self.library = f"skills/{role}/items/"
            entry = self.add(body, title=title, tags=tag, sku_id=self.first["sku_id"])
            self.add(sibling, title=title, tags=tag, sku_id=self.second["sku_id"])
            self.configure(f"skills/{role}/model/")
            grants = f"skills/{role}/grants/"
            self.send(grants, {"level": "use", "member_id": str(self.member.pk),
                               "version": self.send(grants)["version"]}, method="put")
            self.as_user(self.person)
            self.transport.return_value = (200, test_chat.completed({**answer, "sources": [1]}))
            payload = self.confirm(skill=role, task=task, input=question, options=options, **self.first)
            result = self.send("runs/", payload, 201)
            sent = self.transport.call_args.args[1]
            self.assertEqual(result["status"], "completed", role)
            self.assertEqual([c["item_id"] for c in result["citations"]], [entry["id"]])
            self.assertIn(body, sent["input"])
            for forbidden in (sibling, "4819.24", "internal-only", "do-not-include"):
                self.assertNotIn(forbidden, str(sent))
            if task in ("script", "shot_prompts"):
                self.assertIn("画幅 9:16，自然马来语口播，无字幕", str(sent))
            path = f"runs/{result['id']}/"
            self.send(path + "assessment/", {"version": 0, "hit": True, "correct": True,
                                             "unsupported_claims": 0}, method="put")
            self.send(path + "adopt/", {})
            self.as_user(self.owner)
        report = self.send("pilot/")
        self.assertEqual(len(report["results"]), 4)
        for role in report["results"]:
            stats = role["chat"]
            self.assertEqual((stats["reviewed"], stats["hits"], stats["adopted"]), (1, 1, 1))
            self.assertEqual(stats["avg_cost_usd"], "0.000300000")
        self.assertEqual(self.transport.call_count, 4)
        self.old.assert_not_called()
        self.assertFalse(PurchaseOrder.objects.exists() or StockLedger.objects.exists())
