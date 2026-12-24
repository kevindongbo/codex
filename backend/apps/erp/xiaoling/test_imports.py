"""Only synthetic knowledge, isolated libraries and a test database."""
import json
from datetime import timedelta
from unittest.mock import patch

from django.test import TestCase
from django.utils import timezone

from . import tests as base
from .models import KnowledgeItem, KnowledgeRevision, SkillRun


def upload(name, content):
    return {"name": name, "content": content}


def catalog(*records):
    return upload("帆布包.json", json.dumps(records, ensure_ascii=False))


def record(key, text, **attrs):
    return {"key": key, "title": "帆布包" + key, "body": text, **attrs}


class ImportTests(TestCase):
    setUp = base.XiaolingTests.setUp
    send = base.XiaolingTests.send
    grant = base.XiaolingTests.grant
    as_user = base.XiaolingTests.as_user
    enable = base.XiaolingTests.enable
    add = base.XiaolingTests.add
    run_prompt = base.XiaolingTests.run_prompt
    path = "skills/copywriting/imports/"

    def preview(self, *files, status=201, **options):
        self.data = {"files": list(files), **options}
        return self.send(self.path, self.data, status)

    def confirm(self, plan, selected=None, status=200, **changes):
        if selected is None:
            selected = [row["index"] for row in plan["rows"] if row["status"] == "new"]
        return self.send(f"imports/{plan['id']}/confirm/",
                         {**self.data, "selected": selected, **changes}, status)

    def detail(self, plan, status=200):
        return self.send(f"imports/{plan['id']}/", status=status)

    def action(self, detail, op, status=200):
        return self.send(f"imports/{detail['id']}/{op}/", {"confirmation": detail["confirmation"]}, status)

    def test_four_formats_provenance_and_drafts_only(self):
        plan = self.preview(
            upload("说明.txt", "\ufeff帆布包开口\r\n开放式\r\n\r\n背面没有口袋"),
            upload("卖点.md", "# 场景\n通勤收纳\n\n# 保养\n避免机洗"),
            upload("列表.csv", '编号,标题,正文,标签,SKU,有效至\nx,尺寸,"长,宽\n两行",测量,DEMO-A,2038-12-10'),
            catalog(record("A", "有两个外袋", tags=["口袋", "收纳"])))
        self.assertEqual([r["status"] for r in plan["rows"]], ["new"] * 6)
        self.assertFalse(KnowledgeItem.objects.exists())
        self.assertEqual(self.send(self.path)["count"], 0)
        detail = self.confirm(plan)
        self.assertEqual(detail["counts"]["draft"], 6)
        self.assertEqual(len(detail["entries"]), 6)
        self.assertFalse(KnowledgeItem.objects.filter(published__isnull=False).exists())
        self.assertIn("有两个外袋", str(self.send(self.library)))
        self.assertNotIn("有两个外袋", self.run_prompt()["prompt"])
        csv = KnowledgeRevision.objects.get(title="尺寸")
        self.assertEqual(csv.body, "长,宽\n两行")
        self.assertEqual(str(csv.valid_until), "2038-12-10")
        self.assertEqual(csv.sku_id, self.sku.pk)
        self.assertIn("列表.csv", csv.source)
        self.assertIn("第 2 行", csv.source)
        self.assertIn("卖点.md", str(detail))
        self.assertEqual(self.send(self.path)["count"], 1)
        self.assertEqual(self.confirm(plan)["id"], detail["id"])
        self.assertEqual(KnowledgeItem.objects.count(), 6)
        self.confirm(plan, [1], 409)

    def test_long_text_splits_and_malformed_rows_are_isolated(self):
        plan = self.preview(upload("长文.txt", "甲" * 3001), upload("错误.json", "{"),
                            upload("坏.csv", "title,body\n合格,首行\n缺正文,\n额外,字段,三"),
                            catalog({"title": "拒绝配置", "body": "不应导入", "publish": True},
                                    record("A", "无效日期", valid_until="2026-02-31"),
                                    record("B", "未知范围", sku="missing")))
        self.assertEqual(plan["counts"]["new"], 3)
        self.assertEqual(plan["counts"]["invalid"], 6)
        self.assertEqual("".join(r["after"]["body"] for r in plan["rows"][:2]), "甲" * 3001)
        self.assertNotIn("不应导入", str(plan))
        self.confirm(plan, [1, 3], 400)
        self.assertFalse(KnowledgeItem.objects.exists())
        self.confirm(plan)
        self.assertEqual(KnowledgeItem.objects.count(), 3)

    def test_confirmed_report_is_stable_and_omits_unselected_material(self):
        self.add("已有知识")
        plan = self.preview(catalog(record("A", "原说明"), record("B", "不应留存的正文"),
                                    record("C", "原说明")), upload("错误.csv", "标题,正文\n空行,"))
        first = self.confirm(plan, [1])
        report = first["report"]
        self.assertEqual((report["total"], report["created"], report["updated"]), (4, 1, 0))
        self.assertEqual((report["before"], report["after"]), (1, 2))
        self.assertEqual([row["status"] for row in report["skipped"]], ["unchecked", "duplicate", "invalid"])
        self.assertEqual([row["file"] for row in report["skipped"]], [1, 1, 2])
        self.assertNotIn("不应留存", str(first))
        self.assertNotIn("错误.csv", str(first))
        next_batch = self.confirm(self.preview(catalog(record("A", "改动说明"))), [1])
        self.assertEqual(next_batch["report"], dict(total=1, before=2, after=2, created=0, updated=1, skipped=[]))
        self.action(next_batch, "withdraw")
        self.action(self.detail(first), "withdraw")
        self.assertEqual(self.detail(first)["report"], report)

    def test_type_size_path_and_role_validation(self):
        for files in ([], [upload("../private.txt", "a")], [upload("a.exe", "a")],
                      [upload("a.md", "甲" * 90000)], [upload("a.txt", "a\0b")],
                      [upload("a.txt", "a"), upload("A.TXT", "b")],
                      [upload("a.txt", "\n\n".join(map(str, range(201))))],
                      [upload("a.txt", ""), upload("b.csv", "title,body\n好,一行")]):
            with self.subTest(files=len(files)):
                self.preview(*files, status=400)
        self.preview(upload("a.txt", "安全文本"), status=400, publish=True)
        self.preview(upload("a.txt", "安全文本"), status=400, attachment_ids=["x"])
        self.assertFalse(KnowledgeItem.objects.exists())
        self.assertFalse(SkillRun.objects.exists())

    def test_duplicate_within_batch_across_files_scopes_and_independent_skills(self):
        file = catalog(record("A", "统一   口径"), record("B", "统一 口径"),
                       record("C", "统一 口径", sku="DEMO-A"))
        plan = self.preview(file, upload("另一份.txt", "统一 口径"))
        self.assertEqual([r["status"] for r in plan["rows"]], ["new", "duplicate", "new", "duplicate"])
        self.confirm(plan, [1, 2], 400)
        self.confirm(plan)
        repeated = self.preview(file)
        self.assertEqual(repeated["counts"]["duplicate"], 3)
        self.enable("short-video")
        self.path = "skills/short-video/imports/"
        self.assertEqual(self.preview(file)["counts"]["new"], 2)

    def test_same_keys_conflict_and_manual_title_never_overwritten(self):
        self.add("人工内容")
        plan = self.preview(catalog(record("K", "a"), record("K", "b"),
                                    record("用词", "试图替换人工内容")))
        self.assertEqual(plan["counts"]["conflict"], 3)
        self.confirm(plan, [3], 400)
        self.assertIn("人工内容", self.run_prompt()["prompt"])

    def test_changed_draft_retains_live_and_reverse_restores_previous_pointers(self):
        first = self.confirm(self.preview(catalog(record("A", "旧卖点"))))
        self.action(first, "publish")
        next_plan = self.preview(catalog(record("A", "新卖点")))
        diff = next_plan["rows"][0]
        self.assertEqual(diff["status"], "changed")
        self.assertEqual(diff["before"]["body"], "旧卖点")
        self.assertEqual(diff["after"]["body"], "新卖点")
        second = self.confirm(next_plan, [1])
        self.assertIn("旧卖点", self.run_prompt()["prompt"])
        self.assertNotIn("新卖点", self.run_prompt()["prompt"])
        released = self.action(second, "publish")
        self.assertIn("新卖点", self.run_prompt()["prompt"])
        withdrawn = self.action(released, "withdraw")
        self.assertEqual(withdrawn["counts"]["withdrawn"], 1)
        self.assertIn("旧卖点", self.run_prompt()["prompt"])
        self.assertEqual(KnowledgeItem.objects.get().latest.body, "旧卖点")
        self.assertEqual(KnowledgeRevision.objects.count(), 2)
        self.action(released, "withdraw", 409)
        self.action(withdrawn, "publish", 409)

    def test_recycle_and_manual_edits_are_preserved_after_withdrawal(self):
        file = catalog(record("A", "已人工修订前"), record("B", "保持删除"), record("C", "未改动"))
        detail = self.confirm(self.preview(file))
        a, b, c = [KnowledgeItem.objects.get(latest__title="帆布包" + s) for s in "ABC"]
        self.send(f"items/{a.pk}/", {"version": 1, "title": "修订", "body": "手工纠正", "publish": True},
                  method="patch")
        self.send(f"items/{b.pk}/", {"version": 1}, method="delete")
        self.action(detail, "withdraw", 409)
        current = self.detail(detail)
        self.assertEqual(current["counts"]["protected"], 2)
        done = self.action(current, "withdraw")
        self.assertEqual(done["counts"]["withdrawn"], 1)
        a.refresh_from_db()
        self.assertEqual(a.published.body, "手工纠正")
        self.assertTrue(KnowledgeItem.objects.get(pk=c.pk).deleted)
        self.assertEqual(KnowledgeItem.objects.filter(deleted=True).count(), 2)
        plan = self.preview(file)
        self.assertEqual([r["status"] for r in plan["rows"]], ["conflict", "deleted", "deleted"])
        self.confirm(plan, [3], 400)
        self.assertEqual(self.preview(catalog(record("B", "换了正文")))["counts"]["deleted"], 1)

    def test_preview_rechecks_payload_scope_and_library_version(self):
        file = catalog(record("A", "展示内容"))
        plan = self.preview(file)
        self.confirm(plan, status=409, files=[catalog(record("A", "改动内容"))])
        self.confirm(plan, [1, 1], 400)
        self.confirm(plan, [], 400)
        self.confirm(plan, [999], 400)
        self.add("其他人新加的知识")
        self.confirm(plan, status=409)
        scoped = self.preview(file, sku_id=str(self.sku.pk))
        self.sku.active = False
        self.sku.save()
        self.confirm(scoped, status=409)
        self.assertEqual(KnowledgeItem.objects.count(), 1)

    def test_cancellation_expiry_and_permissions(self):
        from .models import ImportBatch
        file = catalog(record("A", "内部测试"))
        plan = self.preview(file)
        self.send(f"imports/{plan['id']}/", {}, 204, "delete")
        self.confirm(plan, status=404)
        expired = self.preview(file)
        ImportBatch.objects.filter(pk=expired["id"]).update(created_at=timezone.now() - timedelta(hours=1))
        self.confirm(expired, status=409)
        self.grant("use")
        self.as_user(self.person)
        self.preview(file, status=403)
        self.send(self.path, status=403)
        self.as_user(self.owner)
        self.grant("edit")
        owner_preview = self.preview(file)
        self.as_user(self.person)
        self.confirm(owner_preview, status=404)
        mine = self.preview(file)
        detail = self.confirm(mine)
        self.action(detail, "publish", 403)
        self.action(detail, "withdraw", 403)
        self.as_user(self.owner)
        self.grant("none")
        self.as_user(self.person)
        self.detail(detail, 404)
        self.send(self.path, status=404)

    def test_redaction_and_atomic_failure(self):
        self.enable("creator-ops")
        self.path = "skills/creator-ops/imports/"
        file = catalog(record("A", "联系 demo@example.invalid"), record("B", "另一项"))
        plan = self.preview(file)
        self.assertNotIn("demo@example.invalid", str(plan))
        from . import services
        original = services.change_item
        def fail_second(library, item, action, data):
            if data["title"] == "帆布包B":
                raise services.Conflict()
            return original(library, item, action, data)
        with patch.object(services, "change_item", side_effect=fail_second):
            self.confirm(plan, status=409)
        self.assertFalse(KnowledgeItem.objects.exists())
        self.confirm(plan, [1])
        self.assertNotIn("demo@example.invalid", KnowledgeRevision.objects.get().body)
        self.assertEqual(SkillRun.objects.count(), 0)

    def test_reordering_csv_is_not_a_change_and_moved_paragraphs_are_not_overwritten(self):
        self.confirm(self.preview(upload("商品.csv", "key,title,body\na,标签甲,第一条\nb,标签乙,第二条")))
        repeated = self.preview(upload("商品.csv", "key,title,body\r\nb,标签乙,第二条\r\na,标签甲,第一条"))
        self.assertEqual(repeated["counts"]["duplicate"], 2)
        self.confirm(self.preview(upload("口径.txt", "卖点甲\n\n卖点乙")))
        inserted = self.preview(upload("口径.txt", "新开头\n\n卖点甲\n\n卖点乙"))
        self.assertEqual(inserted["rows"][0]["status"], "conflict")
        self.assertEqual(inserted["counts"]["changed"], 0)
        self.confirm(inserted, [1], 400)

    def test_two_batches_reverse_in_order_and_keep_revisions(self):
        first = self.confirm(self.preview(catalog(record("A", "原文一"))))
        self.action(first, "publish")
        second = self.confirm(self.preview(catalog(record("A", "原文二"))), [1])
        self.assertEqual(self.detail(first)["counts"]["protected"], 1)
        self.action(self.detail(first), "withdraw", 409)
        self.action(second, "withdraw")
        original = self.detail(first)
        self.assertEqual(original["counts"]["published"], 1)
        self.action(original, "withdraw")
        self.assertTrue(KnowledgeItem.objects.get().deleted)
        self.assertEqual(KnowledgeRevision.objects.count(), 2)

    def test_expired_inactive_and_manually_disabled_are_not_published(self):
        detail = self.confirm(self.preview(catalog(record("A", "正式口径"), record("B", "已过期", valid_until="2001-01-01"),
                                                   record("C", "指定范围", sku="DEMO-A"))))
        self.sku.active = False
        self.sku.save()
        self.action(detail, "publish", 409)
        report = self.action(self.detail(detail), "publish")
        self.assertEqual(report["counts"]["published"], 1)
        item = KnowledgeItem.objects.get(latest__title="帆布包A")
        self.send(f"items/{item.pk}/disable/", {"version": item.version})
        self.assertEqual(self.detail(report)["counts"]["protected"], 1)
        self.action(self.detail(report), "publish", 409)
        self.assertFalse(KnowledgeItem.objects.filter(published__isnull=False).exists())

    def test_markdown_fences_structured_validation_and_stale_receipts(self):
        fence = chr(96) * 3
        plan = self.preview(upload("示例.markdown", f"# 示例\n{fence}\n# 示例里的标题\n\n代码行\n{fence}\n\n结论"),
                            upload("失效.json", '{"title":"a","body":"b","body":"c"}'),
                            upload("错.csv", 'title,body\n第一行,正文\n第二行,"引号没闭合'))
        self.assertEqual((plan["counts"]["new"], plan["counts"]["invalid"]), (2, 2))
        self.assertIn("# 示例里的标题", plan["rows"][0]["after"]["body"])
        self.assertEqual(self.send(self.path)["count"], 0)
        self.grant("use")
        self.confirm(plan, status=409)

    def test_body_from_deleted_revision_and_rejected_config_are_not_reimported(self):
        item = self.add("旧说明")
        self.send("items/" + item["id"] + "/", {"version": 1, "title": "新说明", "body": "手工新内容"},
                  method="patch")
        self.send("items/" + item["id"] + "/", {"version": 2}, method="delete")
        plan = self.preview(upload("不同来源.txt", "旧说明"),
                            catalog({"title": "配置", "body": "不允许", "model": "unknown"}))
        self.assertEqual([r["status"] for r in plan["rows"]], ["deleted", "invalid"])
        self.assertNotIn("手工新内容", str(plan))
        self.assertNotIn("不允许", str(plan))
        self.confirm(plan, [1], 400)
