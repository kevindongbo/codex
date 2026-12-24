"""Two-step, draft-only knowledge imports. All writes hold the same Agent lock as manual edits."""
from collections import Counter
from datetime import timedelta

from django.utils import timezone
from rest_framework.exceptions import NotFound, ValidationError

from . import briefs, services
from .import_plan import active_skus, digest, plan, untouched
from .models import ImportEntry

LIFETIME = timedelta(minutes=30)


def input_digest(data):
    return digest([data["files"], data["sku_id"]])


def snapshot(skill, rows):
    return digest([skill.pk, skill.agent.version, skill.library.revision, rows])


def preview(skill, actor, data):
    rows, counts = plan(skill, data)
    # Discard abandoned, expired preview hashes for this member and library only.
    pending = skill.library.imports.filter(actor=actor, confirmed_at__isnull=True)
    pending.filter(created_at__lt=timezone.now() - LIFETIME).delete()
    batch = skill.library.imports.create(
        actor=actor, request_digest=input_digest(data), preview_digest=snapshot(skill, rows),
    )
    return {"id": batch.pk, "counts": counts, "expires_at": batch.created_at + LIFETIME,
            "rows": [{k: v for k, v in row.items() if k not in ("source_key", "item_id")} for row in rows]}


def record(skill, actor, batch, action):
    skill.events.create(actor=actor, action="import." + action, object_id=batch.pk, version=skill.library.revision)


def confirmation_report(library, rows, selected):
    """Record the outcome, never skipped filenames, titles or bodies."""
    before = library.items.filter(deleted=False).count()
    created = sum(row["index"] in selected and row["status"] == "new" for row in rows)
    skipped = []
    for row in rows:
        if row["index"] in selected:
            continue
        unchecked = row["status"] in ("new", "changed")
        skipped.append({"file": row["file"], "location": row["location"],
                        "status": "unchecked" if unchecked else row["status"],
                        "reason": "未勾选" if unchecked else row["reason"]})
    return {"total": len(rows), "before": before, "after": before + created, "created": created,
            "updated": len(selected) - created, "skipped": skipped}


def confirm(skill, actor, batch, data):
    if batch.actor_id != actor.pk:
        raise NotFound()
    if batch.request_digest != input_digest(data):
        raise services.Conflict("文件或适用范围已变化，请重新预览")
    if batch.confirmed_at:
        if batch.selected != data["selected"]:
            raise services.Conflict("此批次已确认，不能更改选择")
        return
    if batch.created_at + LIFETIME <= timezone.now():
        raise services.Conflict("预览已过期，请重新预览")
    rows, _ = plan(skill, data)
    if snapshot(skill, rows) != batch.preview_digest:
        raise services.Conflict("知识库、权限或商品已变化，请重新预览")
    chosen = {r["index"]: r for r in rows if r["status"] in ("new", "changed")}
    if not set(data["selected"]).issubset(chosen):
        raise ValidationError("仅可选择本次预览中的新增项和变更项")
    batch.report = confirmation_report(skill.library, rows, set(data["selected"]))
    entries = []
    for index in data["selected"]:
        row = chosen[index]
        fields = {**row["after"], "publish": False}
        item = previous = published = None
        if row["status"] == "changed":
            item = skill.library.items.get(pk=row["item_id"])
            previous, published = item.latest_id, item.published_id
            fields["version"] = row["version"]
        item = services.change_item(skill.library, item, "edit" if item else "create", fields)
        entries.append(ImportEntry(
            batch=batch, position=index, filename=row["filename"], location=row["location"],
            source_key=row["source_key"], revision=item.latest, applied_version=item.version,
            previous_latest_id=previous, previous_published_id=published,
        ))
    ImportEntry.objects.bulk_create(entries)
    batch.selected = data["selected"]
    batch.confirmed_at = timezone.now()
    batch.save(update_fields=["confirmed_at", "selected", "report", "updated_at"])
    record(skill, actor, batch, "confirm")


def summary(batch):
    entries = list(batch.entries.all())
    return {"id": batch.pk, "confirmed_at": batch.confirmed_at, "withdrawn_at": batch.withdrawn_at,
            "files": list(dict.fromkeys(e.filename for e in entries)), "total": len(entries)}


def inspect(skill, batch):
    entries = list(batch.entries.select_related("revision__item", "previous_latest", "previous_published"))
    scoped = {e.revision.sku_id for e in entries if e.revision.sku_id}
    codes = dict(active_skus(skill).filter(pk__in=scoped).values_list("pk", "code"))
    day = briefs.today()
    rows, versions = [], []
    for entry in entries:
        rev = entry.revision
        item = rev.item
        versions.append([item.pk, item.version, item.latest_id, item.published_id])
        if entry.reverted:
            status, effect = "withdrawn", "已撤回"
        elif item.library_id != skill.library.pk or not untouched(entry, item) or batch.withdrawn_at:
            status = "protected"
            effect = "已删除，保持原状" if item.deleted else "后续已修改或处理，跳过"
        else:
            status = "published" if item.published_id == rev.pk else "draft"
            if not entry.previous_latest_id:
                effect = "移入回收站"
            elif status == "draft":
                effect = "恢复原稿，不改变发布状态"
            elif entry.previous_published_id:
                effect = f"恢复原稿及原发布版 v{entry.previous_published.number}"
            else:
                effect = "退回原草稿，停止引用本版"
        blocked = ""
        if rev.sku_id and rev.sku_id not in codes:
            blocked = "SKU 不可用"
        elif rev.valid_until and rev.valid_until < day:
            blocked = "已过期"
        rows.append({"position": entry.position, "title": rev.title, "filename": entry.filename,
                     "location": entry.location, "status": status, "effect": effect,
                     "sku": codes.get(rev.sku_id, ""), "blocked": blocked,
                     "body": rev.body if status in ("draft", "published") else "",
                     "valid_until": rev.valid_until, "tags": rev.tags, "source": rev.source})
    counts = Counter(row["status"] for row in rows)
    counts = {key: counts[key] for key in ("draft", "published", "protected", "withdrawn")}
    counts["publishable"] = sum(1 for r in rows if r["status"] == "draft" and not r["blocked"])
    check = digest([batch.pk, batch.withdrawn_at, skill.agent.version, skill.library.revision, rows, versions])
    return {"id": batch.pk, "confirmed_at": batch.confirmed_at, "withdrawn_at": batch.withdrawn_at,
            "entries": rows, "counts": counts, "report": batch.report, "confirmation": check}, entries


def revert(library, entry):
    item = entry.revision.item
    if entry.previous_latest_id:
        # The older revision is immutable. Move pointers back without rewriting any text.
        item.latest_id = entry.previous_latest_id
        item.published_id = entry.previous_published_id
        item.version += 1
        item.save(update_fields=["latest", "published", "version", "updated_at"])
        library.revision += 1
        library.save(update_fields=["revision", "updated_at"])
        ImportEntry.objects.filter(batch__library=library, revision_id=item.latest_id, reverted=False).update(
            applied_version=item.version)
    else:
        services.change_item(library, item, "delete", {"version": item.version})
    entry.reverted = True
    entry.save(update_fields=["reverted", "updated_at"])


def operate(skill, actor, batch, confirmation, action):
    state, entries = inspect(skill, batch)
    if batch.withdrawn_at or confirmation != state["confirmation"]:
        raise services.Conflict("批次或知识库状态已变化，请重新查看影响范围")
    count = 0
    for row, entry in zip(state["entries"], entries):
        if row["status"] not in ("draft", "published"):
            continue
        if action == "publish":
            if row["status"] != "draft" or row["blocked"]:
                continue
            item = entry.revision.item
            services.change_item(skill.library, item, "publish", {"version": item.version})
        else:
            revert(skill.library, entry)
        count += 1
    if not count:
        raise services.Conflict("没有符合条件的条目")
    if action == "withdraw":
        batch.withdrawn_at = timezone.now()
        batch.save(update_fields=["withdrawn_at", "updated_at"])
    record(skill, actor, batch, action)
