"""Monthly, per-Skill USD estimates. Reserve and settle while holding the parent Agent lock."""
import hashlib
import json
from datetime import datetime, time, timedelta
from decimal import Decimal, ROUND_CEILING

from django.conf import settings
from django.db.models import Avg, Count, Q, Sum
from django.http import Http404
from django.utils import timezone
from rest_framework.exceptions import APIException, PermissionDenied, ValidationError

from ..models import AIInvocationLog, AIProviderConfig
from . import briefs, handoffs, responses, services
from .models import ModelBinding, ModelCall

NANO = 1_000_000_000
PRICES = ("input_price", "cached_price", "output_price")


class OutOfBudget(APIException):
    status_code = 429
    default_detail = "该智能体本月剩余预算不足，可精简内容或切换到免费指令模式。"


def money(nanos):
    return f"{Decimal(nanos) / NANO:.9f}"


def nanos(prices, counts):
    incoming, cached, outgoing = counts
    units = (incoming - cached, cached, outgoing)
    value = sum(Decimal(prices[key]) * count for key, count in zip(PRICES, units))
    return int((value * 1000).to_integral_value(rounding=ROUND_CEILING))


def rates(binding):
    return {key: str(getattr(binding, key)) for key in PRICES}


def estimated_hold(binding, length):
    # Conservative local estimate. Preflight uses zero bytes as a lower bound.
    return nanos(rates(binding), (length + 1024, 0, binding.max_output_tokens))


def available(binding):
    if settings.XIAOLING_PILOT_REVISION or not binding or not binding.enabled:
        return False
    provider = binding.provider
    return (responses.eligible(provider) and binding.model_name == provider.model_name
            and binding.provider_updated_at == provider.updated_at
            and provider.organization_id == binding.skill.agent.organization_id)


def month():
    return briefs.today().replace(day=1)


def summary(skill, binding, period):
    total = skill.calls.filter(month=period).aggregate(
        requests=Count("pk"), successes=Count("pk", filter=Q(log__status="success")),
        failures=Count("pk", filter=Q(log__status="failed")),
        latency=Avg("log__latency_ms", filter=Q(log__status__in=("success", "failed"))),
        pending=Count("pk", filter=Q(held_nanos__gt=0)),
        input_tokens=Sum("log__input_tokens", default=0), cached_tokens=Sum("cached_tokens", default=0),
        output_tokens=Sum("log__output_tokens", default=0),
        cost=Sum("cost_nanos", default=0), held=Sum("held_nanos", default=0),
    )
    spent, held = total.pop("cost"), total.pop("held")
    settled = total["successes"] + total["failures"]
    latency = total.pop("latency")
    total["average_latency_ms"] = round(latency) if latency is not None else None
    total["failure_percent"] = round(total["failures"] * 100 / settled, 2) if settled else None
    budget = int(binding.monthly_budget * NANO) if binding else 0
    return {**total, "month": period.strftime("%Y-%m"), "cost_usd": money(spent), "held_usd": money(held),
            "remaining_usd": money(max(0, budget - spent - held)), "over_usd": money(max(0, spent + held - budget))}


def can_reconcile(call):
    return call.log.status == "uncertain" or (
        call.log.status == "pending" and call.created_at < timezone.now() - timedelta(minutes=15)
    )


def report(skill):
    binding = ModelBinding.objects.filter(skill=skill).select_related("provider").first()
    providers = AIProviderConfig.objects.filter(organization=skill.agent.organization, enabled=True).order_by("name")
    unresolved = skill.calls.filter(held_nanos__gt=0).select_related("log").order_by("created_at")
    return {
        "providers": [{"id": p.pk, "name": p.name, "model": p.model_name}
                      for p in providers if responses.eligible(p)],
        "binding": None if not binding else {
            "provider_id": binding.provider_id, "model": binding.model_name, "enabled": binding.enabled,
            "version": binding.version, "monthly_budget": str(binding.monthly_budget), **rates(binding),
            "daily_limit": binding.daily_limit,
            "max_output_tokens": binding.max_output_tokens, "timeout_seconds": binding.timeout_seconds,
        },
        "available": available(binding), "usage": summary(skill, binding, month()),
        "unresolved": [{"id": c.pk, "at": c.created_at, "model": c.log.model_name, "held_usd": money(c.held_nanos),
                        "can_reconcile": can_reconcile(c), "error_code": c.log.error_code,
                        "reason": responses.MESSAGES.get(c.log.error_code, "")} for c in unresolved],
    }


def configure(skill, data, member):
    if settings.XIAOLING_PILOT_REVISION:
        raise PermissionDenied("试点站只开放指令模式，不允许变更模型配置")
    binding = ModelBinding.objects.filter(skill=skill).first()
    version = data.pop("version")
    if version != (binding.version if binding else 0):
        raise services.Conflict()
    if not data["enabled"] and binding and "provider_id" not in data:
        binding.enabled = False
        binding.version += 1
        binding.save(update_fields=["enabled", "version", "updated_at"])
    else:
        provider = AIProviderConfig.objects.filter(
            organization=skill.agent.organization, pk=data.pop("provider_id", None),
        ).first()
        if not responses.eligible(provider):
            raise ValidationError("请选择本组织已启用、使用官方地址且已配置凭据的 OpenAI 服务")
        binding, _ = ModelBinding.objects.update_or_create(
            skill=skill, defaults={**data, "version": version + 1, "provider": provider,
                                   "model_name": provider.model_name, "provider_updated_at": provider.updated_at},
        )
    services.record(member, skill, "model.configure", binding)


def material(skill, member, binding, data, day):
    # Bind confirmation to the member, request, configuration and exact data sent.
    body, citations = responses.prepare(skill, binding, data)
    serialized = json.dumps(body, sort_keys=True, ensure_ascii=False).encode("utf-8")
    scope = [str(member.pk), str(skill.pk), data["request_id"], str(binding.pk), binding.version,
             skill.version, skill.agent.version, skill.library.revision, str(day), citations,
             str(data["sku_id"]), str(data["product_id"]), str(data.get("handoff_id"))]
    digest = hashlib.sha256(json.dumps(scope, sort_keys=True).encode() + serialized).hexdigest()
    return digest, body, citations, len(serialized)


def still_current(skill, member, binding, data):
    # Re-read the SKU and current knowledge, without charging or checking the quota twice.
    try:
        digest, *_ = material(skill, member, binding, data, briefs.today())
    except (Http404, ValidationError):
        return False
    return digest == data["preview_id"]


def preview(skill, member, data):
    if settings.XIAOLING_PILOT_REVISION:
        raise PermissionDenied("试点站只开放指令模式")
    binding = ModelBinding.objects.filter(skill=skill).select_related("provider").first()
    if not available(binding):
        raise services.Conflict("模型未启用或服务配置已变化，请主账号重新确认绑定")
    day = briefs.today()
    period = day.replace(day=1)
    digest, body, citations, length = material(skill, member, binding, data, day)
    held = estimated_hold(binding, length)
    used = skill.calls.filter(month=period).aggregate(
        spent=Sum("cost_nanos", default=0), held=Sum("held_nanos", default=0),
    )
    if held + used["spent"] + used["held"] > int(binding.monthly_budget * NANO):
        raise OutOfBudget()
    remaining = None
    if binding.daily_limit is not None:
        start = datetime.combine(day, time.min, tzinfo=briefs.MY)
        # Include in-flight, failed and deleted runs. Replaying a request never reaches this check.
        attempts = skill.calls.filter(month=period, log__requested_by_id=member.user_id,
                                      created_at__gte=start, created_at__lt=start + timedelta(days=1)).count()
        remaining = binding.daily_limit - attempts
        if remaining <= 0:
            raise OutOfBudget("你在该智能体的今日次数已用完，马来西亚时间零点重置。仍可生成指令。")
    info = {"preview_id": digest, "model": binding.model_name, "instructions": body["instructions"],
            "input": body["input"], "citations": citations, "max_output_tokens": binding.max_output_tokens,
            "reserve_usd": money(held), "month": period.strftime("%Y-%m"),
            "daily_limit": binding.daily_limit, "daily_remaining": remaining}
    return binding, body, info, period, held


def reserve(run, binding, period, held):
    log = AIInvocationLog.objects.create(
        organization=run.skill.agent.organization, provider=binding.provider, feature="xiaoling." + run.payload["task"],
        model_name=binding.model_name, status="pending", attempts=1, requested_by=run.member.user,
    )
    return ModelCall.objects.create(
        run=run, skill=run.skill, month=period, log=log, held_nanos=held,
        prices=rates(binding), binding_version=binding.version,
    )


def settle(call, outcome, latency):
    log = call.log
    log.latency_ms = latency
    log.attempts = int(outcome.attempted)
    log.error_code = outcome.error
    log.error_message = responses.MESSAGES.get(outcome.error, "")
    log.status = "failed" if outcome.error else "success"
    if outcome.usage is None:
        log.status = "uncertain"
    else:
        log.input_tokens, call.cached_tokens, log.output_tokens = outcome.usage
        call.cost_nanos = nanos(call.prices, outcome.usage)
        call.held_nanos = 0
    log.save(update_fields=["latency_ms", "attempts", "error_code", "error_message", "status", "input_tokens",
                            "output_tokens", "updated_at"])
    call.answer = outcome.answer
    call.save(update_fields=["answer", "cached_tokens", "cost_nanos", "held_nanos", "reconciled_at", "updated_at"])


def reconcile(skill, member, data):
    call = skill.calls.select_for_update().select_related("log").filter(pk=data["call_id"]).first()
    if not call or not can_reconcile(call):
        raise services.Conflict("该记录不可核对或已结算")
    counts = (data["input_tokens"], data["cached_tokens"], data["output_tokens"])
    call.reconciled_at = timezone.now()
    settle(call, responses.Outcome(call.log.error_code or "interrupted", counts), call.log.latency_ms)
    skill.events.create(actor=member, action="model.reconcile", object_id=call.pk, version=call.binding_version)


def usage_for(call):
    log = call.log
    return {"model": log.model_name, "input_tokens": log.input_tokens, "cached_tokens": call.cached_tokens,
            "output_tokens": log.output_tokens, "latency_ms": log.latency_ms,
            "cost_usd": money(call.cost_nanos) if not call.held_nanos else None,
            "held_usd": money(call.held_nanos), "reconciled": bool(call.reconciled_at)}


def result_for(run):
    result = services.run_result(run)
    if run.payload.get("handoff_id"):
        if handoffs.valid(run.skill, run.member, run.payload):
            result["handoff_id"] = run.payload["handoff_id"]
        else:
            result.update(status="outdated", input="", prompt="", options={}, sku_id=None, product_id=None,
                          citations=[], warnings=[handoffs.EXPIRED], missing_fields=[])
    if run.payload.get("mode") != "chat":
        if result["status"] == "completed" and hasattr(run, "assessment"):
            result["assessment"] = run.assessment.summary()
        return result
    call = run.call
    log = call.log
    status = {"success": "completed"}.get(log.status, log.status)
    if result["status"] == "outdated" or log.error_code == "changed":
        status = "outdated"
    if log.error_message:
        result["warnings"].append(log.error_message)
    if status == "completed" and hasattr(run, "assessment"):
        result["assessment"] = run.assessment.summary()
    return {**result, "mode": "chat", "status": status, "model_called": bool(log.attempts),
            "answer": call.answer if status == "completed" else None, "error_code": log.error_code,
            "usage": usage_for(call)}
