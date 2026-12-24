from django.db import transaction
from django.db.models import Q
from django.shortcuts import get_object_or_404
from django.utils.cache import patch_cache_control
from rest_framework.exceptions import NotFound, PermissionDenied, ValidationError
from rest_framework.pagination import PageNumberPagination
from rest_framework.response import Response
from rest_framework.views import APIView

from ..models import Membership
from ..permissions import is_owner, request_organization
from . import briefs, services, tasks
from . import serializers as inputs
from .models import Agent, KnowledgeBase, KnowledgeItem, Skill, SkillGrant, SkillRun

LEVELS = {"use": 1, "edit": 2, "publish": 3, "owner": 4}


def read(schema, request):
    form = schema(data=request.data)
    form.is_valid(raise_exception=True)
    return dict(form.validated_data)


def page(request, queryset, serialize):
    pager = PageNumberPagination()
    rows = pager.paginate_queryset(queryset, request)
    return pager.get_paginated_response([serialize(row) for row in rows])


def describe(agent, level):
    return {
        "code": agent.code, "name": agent.name, "level": level, "enabled": agent.enabled,
        "version": agent.version, "skill_version": agent.skill.version,
        "kb_revision": agent.skill.library.revision,
        "task": tasks.task_for(agent.code), "option_fields": tasks.option_fields(agent.code),
    }


def content(item):
    revision = item.latest
    return {
        "id": item.pk, "version": item.version, "title": revision.title,
        "tags": revision.tags, "source": revision.source, "body": revision.body,
        "valid_until": revision.valid_until,
        "expired": bool(revision.valid_until and revision.valid_until < briefs.today()),
        "sku_id": revision.sku_id, "published": item.published_id == item.latest_id,
        "live_version": item.published.number if item.published_id else None,
        "deleted": item.deleted, "updated_at": item.updated_at,
    }


class Workspace(APIView):
    def initial(self, request, *args, **kwargs):
        super().initial(request, *args, **kwargs)
        self.org = request_organization(request)
        self.owner = is_owner(request.user)
        self.member = get_object_or_404(
            Membership, organization=self.org, user=request.user, active=True, user__is_active=True,
        )

    def finalize_response(self, *args, **kwargs):
        response = super().finalize_response(*args, **kwargs)
        patch_cache_control(response, private=True, no_store=True)
        return response

    def require_owner(self):
        if not self.owner:
            raise PermissionDenied("只有主账号可以管理智能体与成员权限")

    def access(self, code, minimum="use", *, lock=False, include_disabled=False):
        # All writes, including revocation, lock the same parent before checking grants.
        agents = Agent.objects.filter(organization=self.org)
        if lock:
            agents = agents.select_for_update()
        if not (include_disabled and self.owner):
            agents = agents.filter(enabled=True)
        agent = get_object_or_404(agents, code=code)
        skill = agent.skill
        if not self.owner:
            grant = get_object_or_404(skill.grants, member=self.member, member__active=True, member__user__is_active=True)
            if LEVELS[grant.level] < LEVELS[minimum]:
                raise PermissionDenied("没有本知识库的操作权限")
        return skill


class Skills(Workspace):
    def get(self, request):
        agents = Agent.objects.filter(organization=self.org).select_related("skill__library")
        levels = {}
        if not self.owner:
            levels = dict(self.member.skillgrant_set.filter(
                skill__agent__organization=self.org,
            ).values_list("skill_id", "level"))
            agents = agents.filter(enabled=True, skill__in=levels.keys())
        existing = {agent.code for agent in agents}
        available = [
            {"code": code, "name": role.name, "summary": role.summary}
            for code, role in tasks.BUILTINS.items() if code not in existing
        ] if self.owner else []
        return Response({
            "can_manage": self.owner, "available": available,
            "skills": [describe(a, "owner" if self.owner else levels[a.skill.pk]) for a in agents],
        })

    @transaction.atomic
    def post(self, request):
        self.require_owner()
        data = read(inputs.CreateSkill, request)
        instruction = data.pop("instruction")
        agent, created = Agent.objects.get_or_create(
            organization=self.org, code=data["code"], defaults={"name": data["name"]},
        )
        if not created:
            raise services.Conflict("该智能体标识已存在")
        skill = Skill.objects.create(agent=agent, instruction=instruction)
        KnowledgeBase.objects.create(skill=skill)
        services.record(self.member, skill, "skill.create", agent)
        return Response(describe(agent, "owner"), status=201)


class Switch(Workspace):
    @transaction.atomic
    def patch(self, request, code):
        self.require_owner()
        skill = self.access(code, lock=True, include_disabled=True)
        agent = skill.agent
        data = read(inputs.SwitchSkill, request)
        if agent.version != data["version"]:
            raise services.Conflict()
        agent.enabled = data["enabled"]
        agent.version += 1
        agent.save()
        services.record(self.member, skill, "skill.enable" if agent.enabled else "skill.disable", agent)
        return Response(describe(agent, "owner"))


class Grants(Workspace):
    def candidates(self):
        return Membership.objects.filter(
            organization=self.org, active=True, user__is_active=True, user__is_superuser=False,
        ).select_related("user").order_by("display_name", "id")

    def get(self, request, code):
        self.require_owner()
        skill = self.access(code, include_disabled=True)
        levels = dict(skill.grants.values_list("member_id", "level"))
        return Response({"version": skill.agent.version, "members": [
            {"id": m.pk, "name": m.display_name or m.user.get_username(), "level": levels.get(m.pk, "none")}
            for m in self.candidates()
        ]})

    @transaction.atomic
    def put(self, request, code):
        self.require_owner()
        data = read(inputs.Grant, request)
        skill = self.access(code, lock=True, include_disabled=True)
        if skill.agent.version != data["version"]:
            raise services.Conflict()
        member = get_object_or_404(self.candidates(), pk=data["member_id"])
        if data["level"] == "none":
            skill.grants.filter(member=member).delete()
        else:
            skill.grants.update_or_create(member=member, defaults={"level": data["level"]})
        skill.agent.version += 1
        skill.agent.save(update_fields=["version", "updated_at"])
        skill.events.create(actor=self.member, action="grant." + data["level"],
                            object_id=member.pk, version=skill.agent.version)
        return Response({"version": skill.agent.version})


class Items(Workspace):
    def get(self, request, code):
        skill = self.access(code, "edit")
        rows = skill.library.items.select_related("latest", "published").filter(
            deleted=request.query_params.get("deleted") == "1",
        )
        query = request.query_params.get("q", "").strip()[:120]
        if query:
            rows = rows.filter(Q(latest__title__icontains=query) | Q(latest__tags__icontains=query)
                               | Q(latest__body__icontains=query))
        return page(request, rows, content)

    @transaction.atomic
    def post(self, request, code):
        return save_item(self, request, "create", code=code)


def save_item(view, request, action, *, code=None, pk=None):
    if action not in {"create", "edit", "publish", "disable", "delete", "restore"}:
        raise NotFound()
    schema = {"create": inputs.Content, "edit": inputs.EditContent}.get(action, inputs.Expected)
    data = read(schema, request)
    if pk is not None:
        code = get_object_or_404(
            KnowledgeItem.objects.select_related("library__skill__agent"),
            pk=pk, library__skill__agent__organization=view.org,
        ).library.skill.agent.code
    publishing = action not in ("create", "edit") or data.get("publish")
    skill = view.access(code, "publish" if publishing else "edit", lock=True)
    item = get_object_or_404(skill.library.items, pk=pk) if pk is not None else None
    if code == "creator-ops" and action in ("create", "edit"):
        for key in ("title", "tags", "body", "source"):
            data[key] = briefs.redact(data[key])
    if data.get("sku_id"):
        services.visible_sku(view.org, data["sku_id"])
    if action == "publish" and item.latest.sku_id:
        services.visible_sku(view.org, item.latest.sku_id)
    item = services.change_item(skill.library, item, action, data)
    services.record(view.member, skill, "item." + action, item)
    return Response(content(item), status=201 if action == "create" else 200)


class Item(Workspace):
    @transaction.atomic
    def patch(self, request, pk):
        return save_item(self, request, "edit", pk=pk)

    @transaction.atomic
    def delete(self, request, pk):
        return save_item(self, request, "delete", pk=pk)


class Transition(Workspace):
    @transaction.atomic
    def post(self, request, pk, action):
        if action not in ("publish", "disable", "restore"):
            raise NotFound()
        return save_item(self, request, action, pk=pk)


class Search(Workspace):
    @transaction.atomic
    def post(self, request, code):
        skill = self.access(code, "edit", lock=True)
        _, hits = services.search(skill, read(inputs.Query, request))
        return Response({"results": [{**services.citation(hit), "body": hit.body} for hit in hits]})


class Runs(Workspace):
    def get(self, request):
        skill = self.access(request.query_params.get("skill", ""))
        rows = skill.runs.filter(member=self.member, deleted=False)
        return page(request, rows, lambda row: {
            "id": row.pk, "input": row.payload["input"][:100], "sku_id": row.payload["sku_id"],
            "created_at": row.created_at, "adopted": row.adopted,
        })

    @transaction.atomic
    def post(self, request):
        data = read(inputs.RunInput, request)
        skill = self.access(data["skill"], lock=True)
        # Canonical representation keeps UUIDs JSON-safe and retries comparable.
        payload = dict(inputs.RunInput(data).data)
        existing = SkillRun.objects.filter(member=self.member, request_id=data["request_id"]).first()
        if existing:
            if existing.deleted or existing.payload != payload or existing.skill_id != skill.pk:
                raise services.Conflict("请求编号已使用，请重新生成")
            return Response(services.run_result(existing))
        prompt, citations = services.prepare_prompt(skill, data)
        run = skill.runs.create(
            member=self.member, request_id=data["request_id"], payload=payload, prompt=prompt,
            citations=citations, kb_revision=skill.library.revision, skill_version=skill.version,
        )
        return Response(services.run_result(run), status=201)


class RunBase(Workspace):
    def authorized(self, pk):
        rows = SkillRun.objects.filter(member=self.member, deleted=False, skill__agent__organization=self.org)
        code = get_object_or_404(rows.select_related("skill__agent"), pk=pk).skill.agent.code
        skill = self.access(code, lock=True)
        return get_object_or_404(rows, pk=pk, skill=skill)


class Run(RunBase):
    @transaction.atomic
    def get(self, request, pk):
        return Response(services.run_result(self.authorized(pk)))

    @transaction.atomic
    def delete(self, request, pk):
        run = self.authorized(pk)
        run.deleted = True
        run.prompt = ""
        run.payload = {}
        run.citations = []
        run.save()
        return Response(status=204)


class Adopt(RunBase):
    @transaction.atomic
    def post(self, request, pk):
        run = self.authorized(pk)
        if services.run_result(run)["status"] == "outdated":
            raise services.Conflict("引用已变化，请重新生成")
        run.adopted = True
        run.save(update_fields=["adopted", "updated_at"])
        return Response(services.run_result(run))
