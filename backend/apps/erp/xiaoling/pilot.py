"""A team sees aggregate counts only. A member scores their own completed run."""
from decimal import Decimal

from django.db.models import Avg, Count, Q, Sum
from rest_framework import serializers

from . import billing, services
from .models import RunAssessment
from .tasks import StrictInput


class Score(StrictInput):
    version = serializers.IntegerField(min_value=0)
    hit = serializers.BooleanField()
    correct = serializers.BooleanField(required=False)
    unsupported_claims = serializers.IntegerField(min_value=0, max_value=999, required=False)


def assess(run, values):
    # RunBase already holds the Agent row lock used by knowledge writes and revocations.
    result = billing.result_for(run)
    if result["status"] != "completed":
        raise services.Conflict("只能评估已完成且引用有效的结果")
    if values["hit"] and not result["citations"]:
        raise serializers.ValidationError("本次没有检索到知识，不能标记为正确命中")
    fields = {"correct", "unsupported_claims"}
    if result["mode"] == "chat":
        if not fields.issubset(values):
            raise serializers.ValidationError("请核对回答正确性和无依据陈述数")
    elif fields.intersection(values):
        raise serializers.ValidationError("指令模式仅评估检索命中")
    mark = getattr(run, "assessment", None)
    revision = values.pop("version")
    if revision != (mark.version if mark else 0):
        raise services.Conflict("评估已在其他设备更新，请重新打开记录")
    mark, _ = RunAssessment.objects.update_or_create(
        run=run, defaults={**values, "version": revision + 1},
    )
    run.save(update_fields=["updated_at"])
    result["assessment"] = mark.summary()
    return result


def report(agents):
    # Historical snapshot at assessment time. Never read the member's input or answer here.
    groups = RunAssessment.objects.filter(
        run__skill__agent__in=agents, run__deleted=False,
    ).values("run__skill__agent_id", prompt=Q(run__call__isnull=True)).annotate(
        reviewed=Count("pk"), retrieved=Count("pk", filter=~Q(run__citations=[])),
        hits=Count("pk", filter=Q(hit=True)), adopted=Count("pk", filter=Q(run__adopted=True)),
        correct=Count("pk", filter=Q(correct=True)), unsupported_claims=Sum("unsupported_claims"),
        elapsed=Avg("run__call__log__latency_ms"), total=Sum("run__call__cost_nanos"),
    )
    by_role = {}
    for row in groups:
        data = {key: row[key] for key in ("reviewed", "retrieved", "hits", "adopted")}
        prompt = row["prompt"]
        if not prompt:
            data.update(correct=row["correct"], unsupported_claims=row["unsupported_claims"],
                        avg_latency_ms=round(row["elapsed"]) if row["elapsed"] is not None else None,
                        avg_cost_usd=billing.money(Decimal(row["total"]) / row["reviewed"]))
        by_role[row["run__skill__agent_id"], prompt] = data
    empty = dict(reviewed=0, retrieved=0, hits=0, adopted=0)
    return [{"code": a.code, "name": a.name, "prompt": by_role.get((a.pk, True), empty),
             "chat": by_role.get((a.pk, False), dict(empty, correct=0, unsupported_claims=0,
                                                     avg_latency_ms=None, avg_cost_usd=None))}
            for a in agents]
