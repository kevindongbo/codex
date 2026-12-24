"""Instruction revisions and soft deletion. Caller holds the parent Agent row lock."""
import hashlib
import json
from copy import copy

from django.shortcuts import get_object_or_404
from django.utils import timezone
from rest_framework.exceptions import ValidationError

from . import serializers, services, tasks
from .models import ModelBinding


def state(skill):
    draft = None
    if skill.draft_instruction:
        draft = {"instruction": skill.draft_instruction, "from_version": skill.draft_origin,
                 "tested_at": skill.draft_tested_at}
    return {
        "version": skill.version, "instruction": skill.instruction, "draft": draft,
        "draft_revision": skill.draft_revision,
        "history": list(skill.versions.values("number", "instruction", "created_at", "tested_at", "from_version")),
    }


def trial(skill, sample):
    # Use the production task checks and knowledge retrieval without creating a real run.
    code = skill.agent.code
    options = {
        "short-video": {"duration_seconds": 15, "scene": "日常通勤"},
        "creator-ops": {"stage": "reply"},
        "video-prompt": {"duration_seconds": 15, "constraints": "保持同一人物和商品外观"},
    }
    form = serializers.RunInput(data={
        "request_id": "trial", "skill": code, "task": tasks.task_for(code), "mode": "prompt",
        "input": sample, "options": options.get(code, {}),
    })
    form.is_valid(raise_exception=True)
    candidate = copy(skill)
    candidate.instruction = skill.draft_instruction
    prompt, citations = services.prepare_prompt(candidate, form.validated_data)
    return {"prompt": prompt, "citations": citations, "model_called": False}


def change(skill, member, data, action):
    if (skill.version, skill.draft_revision) != (data["version"], data["draft_revision"]):
        raise services.Conflict("发布版或草稿已更新，请保留自己的修改并刷新核对")
    if action == "draft":
        origin = data.get("from_version")
        instruction = (get_object_or_404(skill.versions, number=origin).instruction
                       if origin else data["instruction"])
        if instruction == skill.instruction:
            raise ValidationError("与当前发布版相同，无需保存")
        skill.draft_instruction = instruction
        skill.draft_origin = origin
    elif not skill.draft_instruction:
        raise services.Conflict("请先保存草稿")
    elif action == "try":
        result = trial(skill, data["input"])
        skill.draft_tested_at = timezone.now()
        skill.save(update_fields=["draft_tested_at", "updated_at"])
        services.record(member, skill, "skill.try", skill)
        return result
    else:
        if action == "publish":
            if not skill.draft_tested_at:
                raise services.Conflict("请先试跑本次保存的草稿")
            skill.version += 1
            skill.instruction = skill.draft_instruction
            skill.versions.create(number=skill.version, instruction=skill.instruction, author=member,
                                  tested_at=skill.draft_tested_at, from_version=skill.draft_origin)
        elif action != "discard":
            raise ValidationError("不支持的版本操作")
        skill.draft_instruction = ""
        skill.draft_origin = None
    skill.draft_tested_at = None
    skill.draft_revision += 1
    skill.save()
    services.record(member, skill, "skill." + action, skill)
    return state(skill)


def impact(skill):
    info = {
        "name": skill.agent.name, "version": skill.agent.version, "skill_version": skill.version,
        "kb_revision": skill.library.revision, "draft_revision": skill.draft_revision,
        "members": skill.grants.count(), "items": skill.library.items.filter(deleted=False).count(),
        "runs": skill.runs.filter(deleted=False).count(), "pending": skill.calls.filter(held_nanos__gt=0).count(),
        "binding_version": getattr(getattr(skill, "binding", None), "version", None),
    }
    confirmation = hashlib.sha256((str(skill.pk) + json.dumps(info, sort_keys=True)).encode()).hexdigest()
    return {**info, "confirmation": confirmation}


def archive(skill, member, confirmation):
    if confirmation != impact(skill)["confirmation"]:
        raise services.Conflict("影响范围已变化，请重新确认")
    skill.grants.all().delete()
    binding = ModelBinding.objects.filter(skill=skill).first()
    if binding:
        binding.enabled = False
        binding.version += 1
        binding.save(update_fields=["enabled", "version", "updated_at"])
    set_archived(skill.agent, member, True)


def set_archived(agent, member, archived):
    agent.archived = archived
    agent.enabled = False
    agent.version += 1
    agent.save(update_fields=["archived", "enabled", "version", "updated_at"])
    services.record(member, agent.skill, "skill.recycle" if archived else "skill.restore", agent)
