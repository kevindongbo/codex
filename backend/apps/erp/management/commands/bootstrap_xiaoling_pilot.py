"""Initialize one empty, isolated test tenant. Never import, grant or reset existing accounts."""
from django.conf import settings
from django.contrib.auth import get_user_model
from django.core.management.base import BaseCommand, CommandError
from django.db import transaction

from apps.erp.models import Membership, Organization, Product, SKU, Warehouse
from apps.erp.single_tenant import ensure_internal_organization


class Command(BaseCommand):
    help = "为独立小灵试点库初始化模拟规格和只读成员，不设置密码、不授予 Skill"

    def add_arguments(self, parser):
        parser.add_argument("--members", type=int, choices=(1, 2), required=True)

    @transaction.atomic
    def handle(self, *, members, **options):
        if not settings.XIAOLING_PILOT_REVISION or members not in (1, 2):
            raise CommandError("仅限独立小灵试点包和 1–2 名成员")
        users = get_user_model().objects
        owner = users.select_for_update().filter(is_superuser=True, is_active=True).first()
        if not owner or users.count() != 1 or Organization.objects.exists():
            raise CommandError("只允许在已建唯一主账号、尚未初始化组织的空白试点库执行")
        org = ensure_internal_organization(owner)
        product = Product.objects.create(organization=org, name="试用帆布包", status=Product.Status.ACTIVE)
        for code in ("PILOT-A", "PILOT-B"):
            SKU.objects.create(organization=org, product=product, code=code)
        warehouse = Warehouse.objects.get(organization=org, code="DEFAULT")
        for number in range(1, members + 1):
            user = users.create_user(username=f"pilot-{number:02d}", password=None)
            member = Membership.objects.create(
                organization=org, user=user, role=Membership.Role.VIEWER, permissions=["view"],
                display_name=f"试用成员 {number:02d}",
            )
            member.authorized_warehouses.add(warehouse)
        self.stdout.write(f"已初始化 2 个模拟 SKU 和 {members} 名只读成员，尚未开放成员登录或授权智能体。")
