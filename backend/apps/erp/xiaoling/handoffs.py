"""Explicit, single-hop transfers from a personal script. No model calls or source prompts."""
import hashlib
import json
from datetime import timedelta
from decimal import Decimal

from django.http import Http404
from django.shortcuts import get_object_or_404
from django.utils import timezone
from rest_framework.exceptions import NotFound, ValidationError

from ..permissions import is_owner
from . import briefs, serializers, services, tasks
from .models import Agent, Handoff, SkillRun

EXPIRED = "交接来源、权限或版本已变化，请返回脚本重新预览"
PREVIEW_LIFETIME = timedelta(minutes=30)


def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, default=str).encode()).hexdigest()


def material(data):
    # Target controls (tool, voice, constraints, etc.) remain adjustable after confirmation.
    options = data.get("options", {})
    return digest([data["skill"], data["task"], data["input"], data.get("product_id"), data.get("sku_id"),
                   options.get("duration_seconds"), options.get("script_version")])


def context(source_id, target, member, *, lock=False):
    org = member.organization_id
    agents = Agent.objects.filter(organization_id=org)
    if lock:
        # All writers take the target first, then the one permitted source role.
        agents = agents.select_for_update()
    agent = get_object_or_404(agents, code="short-video")
    source = get_object_or_404(SkillRun.objects.select_related("call__log"), pk=source_id,
                               skill=agent.skill, member=member)
    if (source.deleted or agent.archived or not agent.enabled or target.agent.archived
            or target.agent.organization_id != org or not target.agent.enabled
            or not member.active or not member.user.is_active):
        raise services.Conflict(EXPIRED)
    if not is_owner(member.user) and not (
        agent.skill.grants.filter(member=member).exists() and target.grants.filter(member=member).exists()
    ):
        raise NotFound()
    if (source.payload.get("task") != "script" or source.skill_version != agent.skill.version
            or services.run_result(source)["status"] != "completed"):
        raise services.Conflict(EXPIRED)
    answer = None
    if source.payload["mode"] == "chat":
        if source.call.log.status != "success" or not source.call.answer:
            raise services.Conflict(EXPIRED)
        answer = source.call.answer
    try:
        product = services.product_fields(agent.skill, source.payload)
    except Http404 as exc:
        raise services.Conflict(EXPIRED) from exc
    stamp = digest([source.pk, member.pk, agent.version, agent.skill.version, agent.skill.library.revision,
                    source.payload, source.citations, answer, product, target.pk, target.agent.version,
                    target.version, target.library.revision])
    return source, answer, product, stamp


def selected_lines(data, answer, duration):
    if answer is None:
        if not data["manual"] or data["shots"] or data["excerpts"]:
            raise ValidationError("指令模式请只填写已确认、带原镜号和时码的分镜")
        if data["target"] != "video-prompt":
            return data["manual"], []
        rows = briefs.validate_shots(data["manual"], {"duration_seconds": duration}, selected=True)
        return data["manual"], [number for number, _, _ in rows]
    ids = set(data["shots"])
    if not ids or len(ids) != len(data["shots"]) or data["manual"]:
        raise ValidationError("请勾选要交接的镜头，不能替换模型原稿")
    rows = [row for row in answer["shots"] if row["number"] in ids]
    if len(rows) != len(ids):
        raise ValidationError("选中的镜号不存在")
    if not set(data["excerpts"]).issubset({str(number) for number in ids}):
        raise ValidationError("只能摘录已选中的镜头")
    lines = []
    for row in rows:
        start, end = (format(Decimal(str(row[key])), "f") for key in ("start", "end"))
        original = " ".join(row["text"].splitlines()).strip()
        text = data["excerpts"].get(str(row["number"]), original)
        if text not in original:
            raise ValidationError(f"第 {row['number']} 镜的摘录须为连续原文，请只删减开头或结尾")
        if data["target"] == "video-prompt":
            text = f"{row['number']:02d} | {start}-{end} | {text}"
        lines.append(text)
    return "\n".join(lines), sorted(ids)


def preview(target, member, data):
    source, answer, product, stamp = context(data["source_id"], target, member, lock=True)
    old = source.payload["options"]
    lines, ids = selected_lines(data, answer, old["duration_seconds"])
    code = target.agent.code
    selected = data["include_product"]
    if selected and not product:
        raise ValidationError("原脚本没有关联商品")
    options = {}
    if code == "video-prompt":
        options = {key: old[key] for key in ("duration_seconds", "aspect_ratio", "subtitles", "voiceover")}
        options["script_version"] = f"脚本 {str(source.pk)[:8]} · Skill v{source.skill_version}"
        options["constraints"] = ((old.get("constraints") if data["include_constraints"] else "")
                                  or "保留所选镜头中的人物、商品和原始动作")
        if len(ids) == 1:
            options["focus_shot"] = ids[0]
    else:
        if data["include_constraints"]:
            raise ValidationError("拍摄限制只能交给视频提示词")
        if code == "creator-ops":
            options = {"stage": "invite"}
    # Validate with the destination's schema. A preview is not a run or a quota reservation.
    ticket = Handoff(source=source, target=target, scope_digest=stamp)
    form = serializers.RunInput(data={
        "skill": code, "task": tasks.task_for(code), "mode": "prompt", "request_id": "preview",
        "input": lines, "options": options, "handoff_id": str(ticket.pk),
        "product_id": source.payload["product_id"] if selected else None,
        "sku_id": source.payload["sku_id"] if selected else None,
    })
    form.is_valid(raise_exception=True)
    payload = {k: v for k, v in form.data.items() if k in ("skill", "task", "input", "options", "product_id", "sku_id")}
    ticket.preview_digest = digest(payload)
    ticket.material_digest = material(payload)
    ticket.save()
    return {"id": ticket.pk, "target": target.agent.name, "payload": payload,
            "product": product if selected else {}, "source_version": source.skill_version,
            "expires_at": ticket.created_at + PREVIEW_LIFETIME}


def find(pk, member, *, lock=False):
    rows = Handoff.objects.filter(source__member=member, target__agent__organization_id=member.organization_id)
    if lock:
        rows = rows.select_for_update(of=("self",))
    return get_object_or_404(rows, pk=pk)


def confirm(pk, member, payload):
    ticket = find(pk, member, lock=True)
    target = Agent.objects.select_for_update().get(pk=ticket.target.agent_id).skill
    if ticket.created_at + PREVIEW_LIFETIME <= timezone.now() or digest(payload) != ticket.preview_digest:
        raise services.Conflict("交接预览已过期或内容被修改，请重新预览")
    if context(ticket.source_id, target, member, lock=True)[3] != ticket.scope_digest:
        raise services.Conflict(EXPIRED)
    if not ticket.confirmed_at:
        ticket.confirmed_at = timezone.now()
        ticket.save(update_fields=["confirmed_at", "updated_at"])
        target.events.create(actor=member, action="handoff.confirm", object_id=ticket.pk, version=target.version)
    return {**payload, "handoff_id": str(ticket.pk)}


def valid(target, member, data, *, lock=False):
    if not data.get("handoff_id"):
        return True
    try:
        ticket = find(data["handoff_id"], member)
        return bool(ticket.confirmed_at and ticket.target_id == target.pk
                    and ticket.material_digest == material(data)
                    and context(ticket.source_id, target, member, lock=lock)[3] == ticket.scope_digest)
    except (Http404, NotFound, services.Conflict):
        return False


def require_current(target, member, data):
    if not valid(target, member, data, lock=True):
        raise services.Conflict(EXPIRED)
