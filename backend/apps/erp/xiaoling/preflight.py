"""Owner-only dry run. Never create grants, runs, reservations or model requests."""
from datetime import datetime, time, timedelta
from decimal import Decimal

from django.conf import settings
from django.db.models import Count, F, Q
from rest_framework import serializers

from ..models import Membership, Product, SKU
from . import billing, briefs, services
from .tasks import StrictInput


class Selection(StrictInput):
    members = serializers.ListField(child=serializers.UUIDField(), allow_empty=False, max_length=20)
    sku_ids = serializers.ListField(child=serializers.UUIDField(), max_length=20, default=list)
    mode = serializers.ChoiceField(choices=("prompt", "chat"))

    def validate(self, data):
        for field in ("members", "sku_ids"):
            if len(set(data[field])) != len(data[field]):
                raise serializers.ValidationError("成员或商品规格重复，请重新选择")
        return data


def check(skill, data):
    org = skill.agent.organization
    day = briefs.today()
    people = Membership.objects.filter(
        pk__in=data["members"], organization=org, active=True, user__is_active=True, user__is_superuser=False,
    )
    users = dict(people.values_list("pk", "user_id"))
    selected = data["sku_ids"]
    codes = dict(SKU.objects.filter(
        pk__in=selected, organization=org, product__organization=org, active=True,
        product__status=Product.Status.ACTIVE,
    ).values_list("pk", "code"))
    if len(users) != len(data["members"]) or len(codes) != len(selected):
        raise serializers.ValidationError("成员或 SKU 已不可用，请刷新后重新选择")

    checks = []

    def row(label, note, state="ready"):
        checks.append({"label": label, "note": note, "state": state})

    granted = skill.grants.filter(member_id__in=users).count()
    row("成员授权", f"已授权 {granted} / {len(users)} 人", "ready" if granted == len(users) else "blocked")
    counts = dict(services.current_items(skill, day).filter(
        Q(published__sku_id__isnull=True) | Q(published__sku_id__in=selected),
        published__item_id=F("pk"),
    ).order_by().values_list("published__sku_id").annotate(total=Count("pk")))
    general = counts.get(None, 0)
    coverage = [{"sku": codes[pk], "scoped": counts.get(pk, 0), "general": general} for pk in selected]
    if not selected:
        coverage = [{"sku": "", "scoped": 0, "general": general}]
    if any(not (r["scoped"] or general) for r in coverage):
        row("知识覆盖", "存在没有生效知识的范围，请先核对发布状态或有效期", "blocked")
    elif selected and any(not r["scoped"] for r in coverage):
        row("知识覆盖", "部分规格只有通用资料，请核对是否适用", "review")
    else:
        row("知识覆盖", "已找到生效资料，请用实际问题复核命中内容")

    if data["mode"] == "prompt":
        row("生成方式", "指令模式不发起模型请求")
    elif settings.XIAOLING_PILOT_REVISION:
        row("生成方式", "试点站只开放指令模式", "blocked")
    else:
        binding = getattr(skill, "binding", None)
        if not billing.available(binding):
            row("模型配置", "模型未启用或 ERP 配置已变化", "blocked")
        else:
            row("模型配置", "已绑定，尚未测试服务连通性")
            period = day.replace(day=1)
            usage = billing.summary(skill, binding, period)
            remaining = Decimal(usage["remaining_usd"]) * billing.NANO
            enough = remaining > 0 and remaining >= billing.estimated_hold(binding, 0)
            note = "实际预留以单次预览为准" if enough else "无法满足最低预留"
            row("月度预算", f"本月剩余 US$ {usage['remaining_usd']}，{note}", "ready" if enough else "blocked")
            if usage["pending"]:
                row("费用核对", f"本月有 {usage['pending']} 笔预留未结算", "review")
            if binding.daily_limit is not None:
                # Same scope as billing.preview, including pending and failed attempts.
                start = datetime.combine(day, time.min, tzinfo=briefs.MY)
                attempts = dict(skill.calls.filter(
                    month=period, log__requested_by_id__in=users.values(),
                    created_at__gte=start, created_at__lt=start + timedelta(days=1),
                ).order_by().values_list("log__requested_by_id").annotate(total=Count("pk")))
                exhausted = sum(attempts.get(uid, 0) >= binding.daily_limit for uid in users.values())
                row("每日额度", f"今日 {exhausted} 人已用完次数", "blocked" if exhausted else "ready")
    states = {r["state"] for r in checks}
    return {"state": "blocked" if "blocked" in states else "review" if "review" in states else "ready",
            "checks": checks, "coverage": coverage, "mode": data["mode"], "day": day,
            "skill_version": skill.version, "kb_revision": skill.library.revision}
