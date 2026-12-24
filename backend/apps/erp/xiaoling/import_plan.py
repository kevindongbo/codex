"""Build a deterministic diff for one authorized library. No writes or model calls."""
import hashlib
import json
from collections import Counter, defaultdict

from django.db.models import Q

from ..models import Product, SKU
from . import briefs, import_files, serializers
from .import_files import normalized
from .models import ImportEntry, KnowledgeRevision

STATES = ("new", "changed", "duplicate", "deleted", "conflict", "invalid")
FIELDS = ("title", "body", "tags", "source", "valid_until", "sku_id")


def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, default=str).encode()).hexdigest()


def values(revision):
    return {key: getattr(revision, key) for key in FIELDS}


def body_key(data):
    return digest([data["sku_id"], normalized(data["body"])])


def title_key(data):
    return data["sku_id"], normalized(data["title"]).casefold()


def active_skus(skill):
    return SKU.objects.filter(
        organization=skill.agent.organization, active=True, product__status=Product.Status.ACTIVE,
        product__organization=skill.agent.organization,
    )


def prepare(skill, data):
    parts = import_files.split_files(data["files"])
    default = data["sku_id"]
    codes = {fields["sku"] for _, _, key, fields in parts if key and fields.get("sku")}
    scope = active_skus(skill).filter(Q(code__in=codes) | Q(pk=default)).values_list("code", "pk")
    sku_ids = dict(scope)
    default_code = next((code for code, pk in sku_ids.items() if pk == default), "")
    redact = briefs.redact if skill.agent.code == "creator-ops" else lambda text: text
    file_numbers = {f["name"]: number for number, f in enumerate(data["files"], 1)}
    rows = []
    for index, (filename, location, key, fields) in enumerate(parts, 1):
        name = redact(filename)
        row = {"index": index, "file": file_numbers[filename], "filename": name, "location": location, "status": "invalid"}
        rows.append(row)
        if not key:
            row["reason"] = fields
            continue
        code = fields.pop("sku", "") or default_code
        sku_id = sku_ids.get(code)
        if (code and not sku_id) or (default and sku_id != default):
            row["reason"] = "SKU 不可用或与本批选择的规格不一致"
            continue
        if len(name) > 120:
            row["reason"] = "请缩短文件名"
            continue
        # Keep the filename and source location on the normal revision and in the audit trail.
        source = " · ".join(filter(None, (name, location, fields.get("source", ""))))
        fields["source"] = source
        for field in ("title", "body", "tags", "source"):
            fields[field] = redact(fields.get(field, ""))
        form = serializers.Content(data={**fields, "sku_id": sku_id, "valid_until": fields.get("valid_until") or None})
        if not form.is_valid():
            field = next(iter(form.errors))
            labels = {"title": "标题", "body": "正文", "tags": "标签", "source": "来源", "valid_until": "有效至"}
            row["reason"] = f"请检查{labels.get(field, field)}，{form.errors[field][0]}"
            continue
        after = {k: form.validated_data[k] for k in FIELDS}
        row.update(after=after, sku=code, status="new", reason="将创建草稿",
                   source_key=digest([normalized(filename).casefold(), sku_id, key]))
    return rows


def untouched(entry, item):
    if item.deleted or item.latest_id != entry.revision_id or entry.reverted:
        return False
    return item.version == entry.applied_version or (
        item.version == entry.applied_version + 1 and item.published_id == item.latest_id
    )


def same_metadata(before, after, entry, row):
    def source_note(source, origin):
        return source.removeprefix(origin["filename"] + " · " + origin["location"])
    return (all(before[k] == after[k] for k in ("title", "tags", "valid_until"))
            and source_note(before["source"], {"filename": entry.filename, "location": entry.location})
            == source_note(after["source"], row))


class LibraryIndex:
    def __init__(self, library, rows):
        self.bodies, self.titles, self.removed, self.past = {}, {}, set(), set()
        self.origins, self.managed = {}, {}
        items = {item.pk: item for item in library.items.select_related("latest", "published")}
        for item in items.values():
            if item.deleted or not item.latest_id:
                continue
            latest = values(item.latest)
            self.titles[title_key(latest)] = item
            self.bodies[body_key(latest)] = item
            if item.published_id and item.published_id != item.latest_id:
                self.bodies[body_key(values(item.published))] = item
        wanted = {r["source_key"] for r in rows if "source_key" in r}
        entries = ImportEntry.objects.filter(batch__library=library, source_key__in=wanted).select_related(
            "revision").order_by("created_at", "pk")
        for entry in entries:
            item = items.get(entry.revision.item_id)
            if item:
                self.origins[entry.source_key] = item
                if item.latest_id == entry.revision_id:
                    self.managed[item.pk] = entry
        # A renamed file cannot bypass a tombstone or silently reintroduce superseded material.
        history = KnowledgeRevision.objects.filter(item__library=library).values("sku_id", "body", "item__deleted")
        for record in history.iterator():
            (self.removed if record["item__deleted"] else self.past).add(body_key(record))

    def classify(self, row):
        data = row["after"]
        key = body_key(data)
        original = self.origins.get(row["source_key"])
        if (original and original.deleted) or key in self.removed:
            return "deleted", "对应知识已删除，导入不会恢复"
        match = self.bodies.get(key)
        if original:
            if match and match.pk != original.pk:
                return "duplicate", "与本库另一条知识相同"
            entry = self.managed.get(original.pk)
            if not entry or not untouched(entry, original):
                return "conflict", "原条目已人工处理，请在知识库核对"
            before = values(original.latest)
            if body_key(before) == key and same_metadata(before, data, entry, row):
                return "duplicate", "同一来源和内容已导入"
            row.update(item_id=original.pk, version=original.version, before=before)
            return "changed", "只保存新草稿，原发布版继续使用"
        if match:
            return "duplicate", "本库已有相同正文"
        if key in self.past:
            return "conflict", "与本库旧修订相同，请核对最新内容"
        if title_key(data) in self.titles:
            return "conflict", "同一范围已有其他来源的同名知识"
        return "new", "将创建草稿"


def plan(skill, data):
    rows = prepare(skill, data)
    library = LibraryIndex(skill.library, rows)
    keys = defaultdict(set)
    file_bodies = defaultdict(set)
    for row in rows:
        if "source_key" in row:
            keys[row["source_key"]].add(digest(row["after"] | {"source": ""}))
            file_bodies[row["filename"]].add(body_key(row["after"]))
    seen = set()
    for row in rows:
        if "source_key" not in row:
            continue
        key = body_key(row["after"])
        status, reason = library.classify(row)
        if len(keys[row["source_key"]]) > 1 and status != "deleted":
            status, reason = "conflict", "本批同一来源编号或标题有不同内容"
        elif (status == "changed" and body_key(row["before"]) != key
              and body_key(row["before"]) in file_bodies[row["filename"]]):
            status, reason = "conflict", "原正文在文件中移到了其他位置，请核对段落或改用固定编号"
        elif status in ("new", "changed") and key in seen:
            status, reason = "duplicate", "本批已有相同正文"
        if status in ("new", "changed"):
            seen.add(key)
        row.update(status=status, reason=reason)
    counts = Counter(row["status"] for row in rows)
    return rows, {key: counts[key] for key in STATES}
