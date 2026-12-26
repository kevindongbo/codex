import time

from django.conf import settings
from django.db import transaction
from django.db.models import F, Max, Q
from django.shortcuts import get_object_or_404
from django.utils.cache import patch_cache_control
from rest_framework.exceptions import MethodNotAllowed, NotFound, PermissionDenied, ValidationError
from rest_framework.pagination import PageNumberPagination
from rest_framework.response import Response
from rest_framework.views import APIView

from ..models import Membership
from ..permissions import is_owner, request_organization
from . import billing, briefs, handoffs, import_files, imports, pilot, preflight, responses, services, tasks, versions
from . import serializers as inputs
from .models import Agent, ImportBatch, KnowledgeBase, KnowledgeItem, ModelCall, Skill, SkillGrant, SkillRun

LEVELS = {"use": 1, "edit": 2, "publish": 3, "manage": 4, "owner": 5}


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
        "model_version": getattr(getattr(agent.skill, "binding", None), "version", 0),
        **({"draft_revision": agent.skill.draft_revision} if level in ("manage", "owner") else {}),
        "can_chat": agent.enabled and billing.available(getattr(agent.skill, "binding", None)),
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
        agents = Agent.objects.filter(organization=self.org, archived=False)
        if lock:
            agents = agents.select_for_update()
        if not (include_disabled and self.owner):
            agents = agents.filter(enabled=True)
        agent = get_object_or_404(agents, code=code)
        if lock:
            # A blocked writer may have lost membership or owner privileges while waiting.
            if not Membership.objects.filter(
                pk=self.member.pk, organization=self.org, active=True, user__is_active=True,
                user__is_superuser=self.owner,
            ).exists():
                raise PermissionDenied("账号权限已变化，请重新进入工作台")
        skill = agent.skill
        if not self.owner:
            grant = get_object_or_404(skill.grants, member=self.member, member__active=True, member__user__is_active=True)
            if LEVELS[grant.level] < LEVELS[minimum]:
                raise PermissionDenied("没有本知识库的操作权限")
        return skill


class Skills(Workspace):
    def get(self, request):
        agents = Agent.objects.filter(organization=self.org).select_related("skill__library", "skill__binding__provider")
        if not self.owner:
            agents = agents.filter(enabled=True, skill__grants__member=self.member).annotate(
                access_level=F("skill__grants__level"))
        existing = {agent.code for agent in agents}
        available = [
            {"code": code, "name": role.name, "summary": role.summary}
            for code, role in tasks.BUILTINS.items() if code not in existing
        ] if self.owner else []
        return Response({
            "can_manage": self.owner, "available": available,
            "pilot_revision": settings.XIAOLING_PILOT_REVISION,
            "skills": [describe(a, "owner" if self.owner else a.access_level) for a in agents if not a.archived],
            "day": briefs.today(),
            "activity": SkillRun.objects.filter(member=self.member, skill__agent__organization=self.org).aggregate(
                last=Max("updated_at"))["last"],
            "archived": [{"code": a.code, "name": a.name, "version": a.version}
                         for a in agents if self.owner and a.archived],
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
        skill.versions.create(number=skill.version, instruction=instruction, author=self.member)
        KnowledgeBase.objects.create(skill=skill)
        services.record(self.member, skill, "skill.create", agent)
        return Response(describe(agent, "owner"), status=201)


class Versions(Workspace):
    def get(self, request, code, action=None):
        if action:
            raise MethodNotAllowed("GET")
        return Response(versions.state(self.access(code, "manage")))

    @transaction.atomic
    def post(self, request, code, action="draft"):
        skill = self.access(code, "manage", lock=True)
        schema = {"draft": inputs.Draft, "try": inputs.Trial}.get(action, inputs.Revision)
        return Response(versions.change(skill, self.member, read(schema, request), action))


class Impact(Workspace):
    def get(self, request, code):
        self.require_owner()
        return Response(versions.impact(self.access(code, include_disabled=True)))


class Lifecycle(Workspace):
    @transaction.atomic
    def post(self, request, code, restore=False):
        self.require_owner()
        if restore:
            agent = get_object_or_404(Agent.objects.select_for_update(), organization=self.org, code=code, archived=True)
            if agent.version != read(inputs.Expected, request)["version"]:
                raise services.Conflict()
            versions.set_archived(agent, self.member, False)
            return Response(describe(agent, "owner"))
        skill = self.access(code, lock=True, include_disabled=True)
        versions.archive(skill, self.member, read(inputs.Recycle, request)["confirmation"])
        return Response({"archived": True})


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


class Imports(Workspace):
    def get(self, request, code):
        skill = self.access(code, "edit")
        batches = skill.library.imports.filter(confirmed_at__isnull=False).prefetch_related("entries")
        return page(request, batches, imports.summary)

    @transaction.atomic
    def post(self, request, code):
        data = read(import_files.Selection, request)
        skill = self.access(code, "edit", lock=True)
        return Response(imports.preview(skill, self.member, data), status=201)


class BatchBase(Workspace):
    def authorized(self, pk, level="edit", *, preview=False):
        batch = get_object_or_404(
            ImportBatch.objects.select_related("library__skill__agent"),
            pk=pk, library__skill__agent__organization=self.org,
        )
        skill = self.access(batch.library.skill.agent.code, level, lock=True)
        rows = skill.library.imports.all()
        rows = rows.filter(actor=self.member) if preview else rows.filter(confirmed_at__isnull=False)
        return skill, get_object_or_404(rows, pk=pk)


class Batch(BatchBase):
    @transaction.atomic
    def get(self, request, pk):
        skill, batch = self.authorized(pk)
        return Response(imports.inspect(skill, batch)[0])

    @transaction.atomic
    def delete(self, request, pk):
        _, batch = self.authorized(pk, preview=True)
        if batch.confirmed_at:
            raise services.Conflict("已确认的批次请通过批次撤回处理")
        batch.delete()
        return Response(status=204)


class BatchAction(BatchBase):
    @transaction.atomic
    def post(self, request, pk, action):
        if action == "confirm":
            skill, batch = self.authorized(pk, preview=True)
            imports.confirm(skill, self.member, batch, read(import_files.Confirm, request))
        elif action in ("publish", "withdraw"):
            skill, batch = self.authorized(pk, "publish")
            operation = read(import_files.Operation, request)
            imports.operate(skill, self.member, batch, operation["confirmation"], action)
        else:
            raise NotFound()
        return Response(imports.inspect(skill, batch)[0])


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
        _, matches = services.search_matches(skill, read(inputs.Query, request))
        return Response({"results": [{**services.citation(hit), "body": hit.body, "match": reason}
                                     for hit, reason in matches]})


class ModelSettings(Workspace):
    def get(self, request, code):
        self.require_owner()
        return Response(billing.report(self.access(code, include_disabled=True)))

    @transaction.atomic
    def put(self, request, code):
        self.require_owner()
        skill = self.access(code, lock=True, include_disabled=True)
        billing.configure(skill, read(inputs.PriceInput, request), self.member)
        return Response(billing.report(skill))


class Reconcile(Workspace):
    @transaction.atomic
    def post(self, request, code):
        self.require_owner()
        if settings.XIAOLING_PILOT_REVISION:
            raise PermissionDenied("试点站不开放模型费用核对")
        skill = self.access(code, lock=True, include_disabled=True)
        billing.reconcile(skill, self.member, read(inputs.ReconcileInput, request))
        return Response(billing.report(skill))


class Handoffs(Workspace):
    @transaction.atomic
    def post(self, request):
        data = read(inputs.Selection, request)
        target = self.access(data["target"], lock=True)
        return Response(handoffs.preview(target, self.member, data), status=201)


class CancelHandoff(Workspace):
    @transaction.atomic
    def delete(self, request, pk):
        ticket = handoffs.find(pk, self.member, lock=True)
        if ticket.confirmed_at:
            raise services.Conflict("交接已确认，请清空目标工作区")
        ticket.delete()
        return Response(status=204)


class ConfirmHandoff(Workspace):
    @transaction.atomic
    def post(self, request, pk):
        data = read(inputs.ConfirmHandoff, request)
        return Response(handoffs.confirm(pk, self.member, data["payload"]))


class Preview(Workspace):
    @transaction.atomic
    def post(self, request):
        data = read(inputs.PreviewInput, request)
        skill = self.access(data["skill"], lock=True)
        if SkillRun.objects.filter(member=self.member, request_id=data["request_id"]).exists():
            raise services.Conflict("该请求已有记录，请到个人历史查看")
        handoffs.require_current(skill, self.member, data)
        return Response(billing.preview(skill, self.member, data)[2])


class Runs(Workspace):
    def get(self, request):
        skill = self.access(request.query_params.get("skill", ""))
        rows = skill.runs.filter(member=self.member, deleted=False).select_related("call__log")

        def summary(row):
            current = handoffs.valid(skill, self.member, row.payload)
            chat = row.payload["mode"] == "chat"
            status = row.call.log.status if chat else "completed"
            return {
                "id": row.pk, "input": row.payload["input"][:100] if current else "交接已失效",
                "sku_id": row.payload["sku_id"] if current else None, "skill_version": row.skill_version,
                "mode": row.payload["mode"], "request_id": row.request_id,
                "usage": billing.usage_for(row.call) if chat else None,
                "status": status if current else "outdated", "created_at": row.created_at, "adopted": row.adopted,
            }
        return page(request, rows, summary)

    def post(self, request):
        data = read(inputs.SubmitInput, request)
        with transaction.atomic():
            # Serialize the same member's request IDs, then the entire Skill's budget.
            get_object_or_404(Membership.objects.select_for_update(), pk=self.member.pk, active=True)
            skill = self.access(data["skill"], lock=True)
            payload = dict(inputs.SubmitInput(data).data)
            existing = SkillRun.objects.filter(member=self.member, request_id=data["request_id"]).first()
            if existing:
                if existing.deleted or existing.payload != payload or existing.skill_id != skill.pk:
                    raise services.Conflict("请求编号已使用，请重新生成")
                return Response(billing.result_for(existing))

            handoffs.require_current(skill, self.member, data)
            if data["mode"] == "chat":
                binding, body, info, period, held = billing.preview(skill, self.member, data)
                if data["preview_id"] != info["preview_id"]:
                    raise services.Conflict("材料或配置有变化，请重新预览")
                prompt, citations = "", info["citations"]
            else:
                prompt, citations = services.prepare_prompt(skill, data)
            run = skill.runs.create(
                member=self.member, request_id=data["request_id"], payload=payload, prompt=prompt,
                citations=citations, kb_revision=skill.library.revision, skill_version=skill.version,
            )
            if data["mode"] == "prompt":
                return Response(billing.result_for(run), status=201)
            call = billing.reserve(run, binding, period, held)

        # Commit the pending record before I/O. Never retry a request with unknown outcome.
        start = time.monotonic()
        outcome = responses.invoke(binding.provider, body, binding.timeout_seconds, data, len(citations))
        latency = int((time.monotonic() - start) * 1000)
        return self.finish(call.pk, data, outcome, latency)

    @transaction.atomic
    def finish(self, pk, data, outcome, latency):
        agent = Agent.objects.select_for_update().get(code=data["skill"], organization=self.org)
        call = ModelCall.objects.select_related("log", "run", "skill__binding__provider").get(pk=pk)
        run = call.run
        member = Membership.objects.filter(pk=self.member.pk, organization=self.org, active=True,
                                           user__is_active=True).select_related("user").first()
        allowed = bool(run and not run.deleted and agent.enabled and not agent.archived and member and (
            is_owner(member.user) or call.skill.grants.filter(member=member).exists()
        ))
        if call.log.status == "pending":
            binding = getattr(call.skill, "binding", None)
            if (not allowed or not billing.available(binding) or binding.version != call.binding_version
                    or not handoffs.valid(call.skill, member, data, lock=True)
                    or not billing.still_current(call.skill, member, binding, data)):
                outcome = responses.Outcome("changed", outcome.usage, attempted=outcome.attempted)
            billing.settle(call, outcome, latency)
        # Returning an explicit response commits usage even if the caller lost access.
        if not allowed:
            return Response({"detail": "该记录不可用"}, status=404)
        return Response(billing.result_for(run), status=201)


class RunBase(Workspace):
    def authorized(self, pk):
        rows = SkillRun.objects.filter(member=self.member, deleted=False, skill__agent__organization=self.org)
        code = get_object_or_404(rows.select_related("skill__agent"), pk=pk).skill.agent.code
        skill = self.access(code, lock=True)
        return get_object_or_404(rows, pk=pk, skill=skill)


class Run(RunBase):
    @transaction.atomic
    def get(self, request, pk):
        return Response(billing.result_for(self.authorized(pk)))

    @transaction.atomic
    def delete(self, request, pk):
        run = self.authorized(pk)
        ModelCall.objects.filter(run=run).update(answer=None)
        if hasattr(run, "assessment"):
            run.assessment.delete()
        run.deleted = True
        run.prompt = ""
        run.payload = {}
        run.citations = []
        run.save()
        return Response(status=204)


class Assessment(RunBase):
    @transaction.atomic
    def put(self, request, pk):
        return Response(pilot.assess(self.authorized(pk), read(pilot.Score, request)))


class PilotCheck(Workspace):
    @transaction.atomic
    def post(self, request, code):
        self.require_owner()
        skill = self.access(code, lock=True)
        return Response(preflight.check(skill, read(preflight.Selection, request)))


class PilotReport(Workspace):
    def get(self, request):
        self.require_owner()
        agents = Agent.objects.filter(organization=self.org, archived=False)
        return Response(pilot.dated_report(agents, request.query_params))


class Adopt(RunBase):
    @transaction.atomic
    def post(self, request, pk):
        run = self.authorized(pk)
        if billing.result_for(run)["status"] != "completed":
            raise services.Conflict("仅可采用已完成且引用有效的结果")
        run.adopted = True
        run.save(update_fields=["adopted", "updated_at"])
        return Response(billing.result_for(run))
