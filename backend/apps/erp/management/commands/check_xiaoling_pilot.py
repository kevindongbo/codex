"""Read-only, aggregate checks for the dedicated synthetic trial tenant."""
import json

from django.conf import settings
from django.contrib.auth import get_user_model
from django.core.management.base import BaseCommand, CommandError
from django.utils import timezone

from apps.erp import models as erp
from apps.erp.xiaoling.models import (
    KnowledgeItem, ModelBinding, ModelCall, RunAssessment, SkillGrant, SkillRun,
)


class Command(BaseCommand):
    help = "仅检查独立试点包的初始、试用或收尾状态。结果不证明真机验收和团队签收。"

    def add_arguments(self, parser):
        parser.add_argument("--stage", choices=("before", "during", "after"), required=True)

    def handle(self, *, stage, **options):
        if not settings.XIAOLING_PILOT_REVISION:
            raise CommandError("请在独立试点站运行")
        members = erp.Membership.objects.filter(user__is_superuser=False)
        viewers = members.filter(role="viewer", permissions=["view"], user__is_staff=False)
        active = viewers.filter(active=True, user__is_active=True)
        users = get_user_model().objects
        sku = erp.SKU.objects.filter(active=True, product__status=erp.Product.Status.ACTIVE)
        grants = SkillGrant.objects.all()
        runs = SkillRun.objects.all()
        member_runs = runs.filter(member__in=members, deleted=False)
        published = KnowledgeItem.objects.filter(deleted=False, published__isnull=False).count()
        business = sum(model.objects.count() for model in (
            erp.PurchaseOrder, erp.Receipt, erp.StockLedger, erp.StockTransfer,
            erp.SalesOrder, erp.Shipment, erp.ReturnOrder, erp.ReturnReceipt,
        ))
        failures = []
        total = members.count()
        if (not 1 <= total <= 2 or viewers.count() != total or users.count() != total + 1
                or users.filter(is_superuser=True, is_active=True).count() != 1
                or erp.Organization.objects.count() != 1 or not erp.Organization.objects.filter(active=True).exists()):
            failures.append("accounts")
        if (erp.Product.objects.count() != 1 or erp.SKU.objects.count() != 2
                or set(sku.values_list("code", flat=True)) != {"PILOT-A", "PILOT-B"}):
            failures.append("catalog")
        if business:
            failures.append("business_records")
        usage = erp.AIInvocationLog.objects.count()
        if (usage or ModelBinding.objects.exists() or ModelCall.objects.exists()
                or erp.AIProviderConfig.objects.exists() or runs.filter(payload__mode="prompt").count() != runs.count()):
            failures.append("model_activity_or_configuration")
        if stage == "during":
            if not grants.exists() or grants.exclude(
                member__in=active, level=SkillGrant.Level.USE, skill__agent__enabled=True, skill__agent__archived=False,
            ).exists():
                failures.append("grants")
            if not published:
                failures.append("knowledge")
        else:
            if grants.exists():
                failures.append("grants")
            if published:
                failures.append("knowledge")
            if stage == "before" and runs.exists():
                failures.append("existing_runs")
        self.stdout.write(json.dumps({
            "revision": settings.XIAOLING_PILOT_REVISION, "checked_at": timezone.now().isoformat(),
            "stage": stage, "members": total, "active_members": active.count(),
            "grants": grants.count(), "published": published, "runs": runs.count(),
            "members_with_visible_runs": member_runs.order_by().values("member_id").distinct().count(),
            "visible_member_scores": RunAssessment.objects.filter(run__in=member_runs).count(),
            "invocations": usage, "business_records": business, "failures": failures,
        }))
        if failures:
            raise CommandError("试点状态需要复核，详见 failures")
