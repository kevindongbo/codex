from django.db import transaction
from django.db.models import OuterRef, Subquery
from django.shortcuts import get_object_or_404
from django.utils import timezone
from rest_framework import serializers, status
from rest_framework.exceptions import APIException, PermissionDenied
from rest_framework.response import Response
from rest_framework.views import APIView

from .models import Membership, Organization, SKU, Warehouse
from .permissions import OrganizationRolePermission, allowed_warehouse_ids, is_owner, user_has_capability
from .services import write_audit
from .wms_client import WmsClient, WmsError
from .wms_inventory import authorized_warehouses, connect, queue_inventory, reconciliation
from .wms_models import WmsInventoryBatch, WmsInventoryConnection, WmsSkuMapping, WmsWarehouseBinding
from .wms_orders import ORDER_DAYS, reconcile_orders

MESSAGES = {
    "not_configured": "请先在服务器配置极风 WMS 请求地址和开发者凭证。",
    "invalid_config": "极风 WMS 请求地址必须为有效的 HTTPS 服务地址。",
    "credential_config": "服务端凭证加密配置不可用，请联系管理员。",
    "not_connected": "请先完成极风 OMS 授权。",
    "reauthorization_required": "极风授权已失效，请在 OMS 获取新口令并重新授权。",
    "different_oms_account": "当前连接绑定了其他 OMS 账号，请使用原账号重新授权。",
    "warehouse_not_authorized": "当前 OMS 授权下未找到此仓库编号。",
    "binding_disabled": "仓库或同步绑定已停用。",
    "10002": "极风访问令牌无效，请检查授权。",
    "10003": "极风刷新令牌已失效，请重新授权。",
    "10015": "OMS 一次性口令已过期或已使用，请获取新口令。",
    "10041": "极风未识别仓库，请核对仓库编号和授权。",
    "10050": "当前 OMS 账号没有此仓库权限。",
}


def wms_message(code):
    return MESSAGES.get(code, f"极风库存请求失败（{code}）。")


class WmsApiError(APIException):
    def __init__(self, code, request_id=""):
        self.status_code = (
            503 if code in {"not_configured", "invalid_config", "credential_config"}
            else 409 if code in {"not_connected", "binding_disabled", "warehouse_not_authorized", "different_oms_account"}
            else 400 if code in {"10015", "10016"}
            else 502
        )
        super().__init__({"detail": wms_message(code), "code": code, "request_id": request_id})


class AuthorizationInput(serializers.Serializer):
    email = serializers.EmailField(max_length=254)
    token = serializers.CharField(max_length=300, write_only=True)


class BindingInput(serializers.Serializer):
    warehouse_id = serializers.UUIDField()
    external_code = serializers.CharField(max_length=80)
    enabled = serializers.BooleanField(default=True)


class MappingInput(serializers.Serializer):
    external_sku = serializers.CharField(max_length=160, trim_whitespace=False)
    erp_sku = serializers.CharField(max_length=80, trim_whitespace=False)

    def validate_external_sku(self, value):
        if not value.strip():
            raise serializers.ValidationError("请输入极风 SKU。")
        return value


class SnapshotQuery(serializers.Serializer):
    page = serializers.IntegerField(min_value=1, default=1)
    page_size = serializers.IntegerField(min_value=10, max_value=100, default=25)
    filter = serializers.ChoiceField(choices=["all", "matched", "difference", "review"], default="all")
    sku = serializers.CharField(max_length=160, required=False, allow_blank=True)


class OrderSnapshotQuery(serializers.Serializer):
    page = serializers.IntegerField(min_value=1, default=1)
    search = serializers.CharField(max_length=160, required=False, allow_blank=True)
    filter = serializers.ChoiceField(choices=["all", "review", "open"], default="review")


class WmsView(APIView):
    permission_classes = [OrganizationRolePermission]
    capability = "warehouse"

    def handle_exception(self, exc):
        if isinstance(exc, WmsError):
            exc = WmsApiError(exc.code, exc.request_id)
        return super().handle_exception(exc)

    def is_admin(self):
        return is_owner(self.request.user) or (
            self.membership is not None and self.membership.role == Membership.Role.ADMIN
        )

    def require_admin(self):
        if not self.is_admin():
            raise PermissionDenied("只有管理员可以维护极风连接、仓库或 SKU 映射。")

    def connection(self):
        found = WmsInventoryConnection.objects.filter(organization=self.organization).first()
        if not found:
            raise WmsError("not_connected")
        return found

    def allowed_bindings(self):
        bindings = WmsWarehouseBinding.objects.filter(
            organization=self.organization, connection__organization=self.organization, warehouse__organization=self.organization,
        ).select_related("warehouse", "current_batch", "connection")
        allowed = allowed_warehouse_ids(self.request.user, self.membership, self.organization)
        return bindings if allowed is None else bindings.filter(warehouse_id__in=allowed)


class ConnectionView(WmsView):
    # POST always checks the administrator role independently of warehouse permission.
    capability = None
    write_roles = {Membership.Role.ADMIN}

    def get(self, request):
        found = WmsInventoryConnection.objects.filter(organization=self.organization).first()
        return Response({
            "connected": found is not None,
            "needs_authorization": bool(found and (
                found.needs_authorization or found.refresh_expires_at <= timezone.now()
            )),
            "can_configure": self.is_admin(),
            "can_sync": is_owner(request.user) or (
                self.membership is not None and user_has_capability(request.user, self.membership, "warehouse")
            ),
        })

    def post(self, request):
        self.require_admin()
        values = AuthorizationInput(data=request.data)
        values.is_valid(raise_exception=True)
        connect(organization=self.organization, actor=request.user, **values.validated_data)
        return Response({"connected": True, "needs_authorization": False})


class WarehouseView(ConnectionView):
    def get(self, request):
        self.require_admin()
        warehouses = authorized_warehouses(self.connection(), WmsClient())
        return Response([{"code": key, "name": name} for key, name in sorted(warehouses.items())])


class BindingsView(ConnectionView):
    def get(self, request):
        recent = WmsInventoryBatch.objects.filter(binding=OuterRef("pk")).order_by("-created_at")
        bindings = self.allowed_bindings().annotate(
            last_status=Subquery(recent.values("status")[:1]),
            last_error=Subquery(recent.values("error_code")[:1]),
        ).order_by("warehouse__name", "external_code")
        return Response([{
            "id": row.pk, "warehouse_id": row.warehouse_id, "warehouse_name": row.warehouse.name,
            "external_code": row.external_code, "enabled": row.enabled and row.warehouse.active,
            "last_status": row.last_status, "error": wms_message(row.last_error) if row.last_error else "",
            "last_success_at": row.current_batch.finished_at if row.current_batch_id else None,
        } for row in bindings])

    def post(self, request):
        self.require_admin()
        parsed = BindingInput(data=request.data)
        parsed.is_valid(raise_exception=True)
        data = parsed.validated_data
        conn = self.connection()
        warehouse = get_object_or_404(Warehouse, pk=data["warehouse_id"], organization=self.organization)
        if data["enabled"] and (
            not warehouse.active or data["external_code"] not in authorized_warehouses(
                conn, WmsClient(), [data["external_code"]],
            )
        ):
            raise WmsError("warehouse_not_authorized")
        with transaction.atomic():
            Organization.objects.select_for_update(no_key=True).get(pk=self.organization.pk)
            binding = WmsWarehouseBinding.objects.select_for_update().filter(
                connection=conn, external_code=data["external_code"],
            ).first()
            if binding and binding.warehouse_id != warehouse.pk:
                raise serializers.ValidationError("该极风仓库已有 ERP 映射，请核对历史绑定。")
            if data["enabled"] and WmsWarehouseBinding.objects.filter(warehouse=warehouse, enabled=True).exclude(
                pk=binding.pk if binding else None,
            ).exists():
                raise serializers.ValidationError("该 ERP 仓库已有启用的极风仓库绑定。")
            if binding is None:
                if not data["enabled"]:
                    raise serializers.ValidationError("没有可停用的仓库绑定。")
                binding = WmsWarehouseBinding.objects.create(
                    connection=conn, external_code=data["external_code"], warehouse=warehouse, organization=self.organization,
                )
            elif binding.enabled != data["enabled"]:
                binding.enabled = data["enabled"]
                binding.save(update_fields=["enabled", "updated_at"])
                if not binding.enabled:
                    binding.batches.filter(status__in=["queued", "running"]).update(
                        status=WmsInventoryBatch.Status.FAILED, error_code="binding_disabled", finished_at=timezone.now(),
                    )
            write_audit(organization=self.organization, actor=request.user, action="wms.bind_warehouse", instance=binding,
                        after={"enabled": binding.enabled, "warehouse_id": str(warehouse.pk), "external_code": binding.external_code})
        return Response({"id": binding.pk, "enabled": binding.enabled})


class MappingView(ConnectionView):
    def post(self, request):
        self.require_admin()
        parsed = MappingInput(data=request.data)
        parsed.is_valid(raise_exception=True)
        data = parsed.validated_data
        conn = self.connection()
        sku = get_object_or_404(SKU, organization=self.organization, code=data["erp_sku"], active=True, product__status="active")
        with transaction.atomic():
            mapping, _ = WmsSkuMapping.objects.update_or_create(
                connection=conn, external_sku=data["external_sku"], defaults={"organization": self.organization, "sku": sku},
            )
            write_audit(organization=self.organization, actor=request.user, action="wms.map_sku", instance=mapping,
                        after={"external_sku": mapping.external_sku, "erp_sku": sku.code})
        return Response({"external_sku": mapping.external_sku, "erp_sku": sku.code})


class SnapshotView(WmsView):
    def get(self, request, binding_id):
        binding = get_object_or_404(self.allowed_bindings(), pk=binding_id)
        parsed = SnapshotQuery(data=request.query_params)
        parsed.is_valid(raise_exception=True)
        options = parsed.validated_data
        rows = reconciliation(binding)
        needle = options.get("sku", "").casefold()
        if needle:
            rows = [row for row in rows if any(needle in (row[k] or "").casefold() for k in ("external_sku", "erp_sku"))]
        filters = options["filter"]
        if filters == "review":
            rows = [row for row in rows if row["status"] not in {"matched", "difference"}]
        elif filters != "all":
            rows = [row for row in rows if row["status"] == filters]
        size = options["page_size"]
        start = (options["page"] - 1) * size
        return Response({
            "snapshot_id": binding.current_batch_id, "captured_at": binding.current_batch.finished_at if binding.current_batch_id else None,
            "total": len(rows), "rows": rows[start:start + size],
        })

    def post(self, request, binding_id):
        binding = get_object_or_404(self.allowed_bindings(), pk=binding_id)
        batch = queue_inventory(binding.pk)
        return Response({"batch_id": batch.pk, "status": batch.status}, status=status.HTTP_202_ACCEPTED)


class WarehouseInventoryOverviewView(WmsView):
    def get(self, request, warehouse_id):
        allowed = allowed_warehouse_ids(request.user, self.membership, self.organization)
        warehouses = Warehouse.objects.filter(organization=self.organization, active=True)
        if allowed is not None:
            warehouses = warehouses.filter(pk__in=allowed)
        get_object_or_404(warehouses, pk=warehouse_id)
        binding = self.allowed_bindings().filter(
            warehouse_id=warehouse_id, warehouse__active=True, enabled=True,
        ).first()
        if not binding:
            return Response({"bound": False})
        rows = reconciliation(binding)
        wms_rows = [row["wms"] for row in rows if row["wms"] is not None]
        stock = {}
        for key in ("total", "available", "locked"):
            values = [row[key] for row in wms_rows]
            stock[key] = sum(values) if binding.current_batch_id and None not in values else None
        return Response({
            "bound": True,
            "binding_id": binding.pk,
            "external_code": binding.external_code,
            "snapshot_id": binding.current_batch_id,
            "captured_at": binding.current_batch.finished_at if binding.current_batch_id else None,
            "stock": stock,
            "rows": rows,
            "last_status": binding.batches.order_by("-created_at").values_list("status", flat=True).first(),
        })


class OrderSnapshotView(WmsView):
    def get(self, request, binding_id):
        binding = get_object_or_404(self.allowed_bindings(), pk=binding_id, enabled=True, warehouse__active=True)
        parsed = OrderSnapshotQuery(data=request.query_params)
        parsed.is_valid(raise_exception=True)
        snapshot = binding.order_snapshot
        result = {"days": ORDER_DAYS, "from": snapshot.get("from"), "to": snapshot.get("to"), "total": 0, "rows": []}
        if not snapshot.get("to"):
            result["error"] = snapshot.get("error")
            return Response(result)
        rows = reconcile_orders(binding, reconciliation(binding))
        selected = parsed.validated_data
        query = selected.get("search", "").casefold()
        if query:
            fields = ("wms_number", "erp_number", "platform_number", "wms_sku", "erp_sku")
            rows = [row for row in rows if any(query in (row[field] or "").casefold() for field in fields)]
        if selected["filter"] == "review":
            rows = [row for row in rows if row["result"] not in {"terminal_match", "reservation_candidate"}]
        elif selected["filter"] == "open":
            rows = [row for row in rows if row["wms_status"] not in {7, 9}]
        start = (selected["page"] - 1) * 25
        result.update(total=len(rows), rows=rows[start:start + 25])
        return Response(result)
