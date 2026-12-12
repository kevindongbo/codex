import re
import uuid
from decimal import Decimal
from urllib.parse import urlparse
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from django.contrib.auth import get_user_model
from django.core.exceptions import ImproperlyConfigured
from django.db import models, transaction
from django.utils import timezone
from rest_framework import serializers

from .models import (
    AIInvocationLog, AIProviderConfig, AIRecommendation, AlphaShopConfig, AuditLog, CompetitorProduct, CompetitorSnapshot, CompetitorSellerGroup, CompetitorSellerSnapshot, ForwarderParcelStock, LocalImport, Membership, Organization, OwnStore,
    Product, ProductImage, ProfitCalculationBatch, ProfitCalculationStrategy, ProfitCalculationWorkingConfig, ProfitPlan, ProfitPlanVersion, PurchaseOrder, PurchaseOrderLine, PurchaseShipment, PurchaseShipmentLine, Receipt, ReceiptLine,
    ReplenishmentPolicy, ReplenishmentSettings, ReplenishmentRecommendation,
    ReturnLine, ReturnOrder, ReturnReceipt, ReturnReceiptLine, SalesOrder, SalesOrderLine, Shipment, ShipmentLine,
    SKU, StockBalance, StockLedger, StockLedgerReversal, StockTransfer, StockTransferLine, StockTransferPackage, StockTransferPackageLine, StoreProduct, Supplier, TikTokShopConnection, TikTokShopSyncRun, UploadedMediaAsset, Warehouse,
    CreatorAttribution, CreatorCollaboration, CreatorContent, CreatorFollowUp, CreatorProfile, CreatorSample,
)
from .profit_serializers import ProfitCalculationSerializer, ProfitItemSerializer
from .permissions import PERMISSION_CATALOG, request_organization
from .secure_config import encrypt_secret
from .inbound import calculate_inbound_snapshot
from .forwarder import purchase_tracking_matches, tracking_number


SELECTION_PLATFORMS = ("tiktok", "amazon")
SELECTION_LISTING_TIMES = ("90", "180")


class ProductSelectionKeywordInputSerializer(serializers.Serializer):
    platform = serializers.ChoiceField(choices=SELECTION_PLATFORMS, default="tiktok")
    region = serializers.CharField(min_length=2, max_length=2, default="MY")
    keyword = serializers.CharField(min_length=1, max_length=120, trim_whitespace=True)
    listing_time = serializers.ChoiceField(choices=SELECTION_LISTING_TIMES, required=False, allow_blank=True)

    def validate_region(self, value):
        return value.upper()


class ProductSelectionReportInputSerializer(ProductSelectionKeywordInputSerializer):
    min_price = serializers.DecimalField(max_digits=12, decimal_places=2, min_value=0, required=False, allow_null=True)
    max_price = serializers.DecimalField(max_digits=12, decimal_places=2, min_value=0, required=False, allow_null=True)
    min_volume = serializers.IntegerField(min_value=0, required=False, allow_null=True)
    max_volume = serializers.IntegerField(min_value=0, required=False, allow_null=True)
    min_rating = serializers.DecimalField(max_digits=3, decimal_places=2, min_value=0, max_value=5, required=False, allow_null=True)
    max_rating = serializers.DecimalField(max_digits=3, decimal_places=2, min_value=0, max_value=5, required=False, allow_null=True)

    def validate(self, attrs):
        for minimum, maximum, label in (
            ("min_price", "max_price", "价格"),
            ("min_volume", "max_volume", "销量"),
            ("min_rating", "max_rating", "评分"),
        ):
            if attrs.get(minimum) is not None and attrs.get(maximum) is not None and attrs[minimum] > attrs[maximum]:
                raise serializers.ValidationError({maximum: f"{label}上限不能小于下限。"})
        return attrs


def _context_organization(serializer):
    view = serializer.context.get("view")
    organization = getattr(view, "organization", None)
    if organization is not None:
        return organization
    request = serializer.context.get("request")
    return request_organization(request) if request is not None else None


def _draft_warehouse(organization):
    """Return a usable warehouse for an incomplete order without colliding on DEFAULT."""
    warehouse = Warehouse.objects.filter(organization=organization, active=True).order_by("created_at", "id").first()
    if warehouse is not None:
        return warehouse

    warehouse = Warehouse.objects.filter(organization=organization, code="DEFAULT").first()
    if warehouse is not None:
        if not warehouse.active:
            warehouse.active = True
            warehouse.save(update_fields=["active", "updated_at"])
        return warehouse

    return Warehouse.objects.create(
        organization=organization,
        code="DEFAULT",
        name="默认仓",
    )


class OrganizationValidationMixin:
    """Scope writable relations and provide a single tenant assertion helper."""

    def get_organization(self):
        return _context_organization(self)

    def scope_relation(self, field_name, model, *, lookup="organization"):
        organization = self.get_organization()
        field = self.fields.get(field_name)
        if organization is not None and field is not None and hasattr(field, "queryset"):
            field.queryset = model.objects.filter(**{lookup: organization})

    def require_same_organization(self, value, label):
        organization = self.get_organization()
        if value is not None and organization is not None and value.organization_id != organization.id:
            raise serializers.ValidationError({label: "不属于当前组织"})


class OrganizationSerializer(serializers.ModelSerializer):
    class Meta:
        model = Organization
        fields = "__all__"
        read_only_fields = ["id", "created_at", "updated_at"]


class MembershipSerializer(serializers.ModelSerializer):
    username = serializers.CharField(source="user.username", read_only=True)
    user_id = serializers.PrimaryKeyRelatedField(source="user", queryset=get_user_model().objects.all(), write_only=True)

    class Meta:
        model = Membership
        fields = ["id", "organization", "user_id", "username", "role", "display_name", "authorized_warehouses", "active", "created_at", "updated_at"]
        read_only_fields = ["id", "organization", "created_at", "updated_at"]


class InternalAccountSerializer(serializers.Serializer):
    username = serializers.CharField(max_length=150)
    display_name = serializers.CharField(max_length=80, required=False, allow_blank=True)
    password = serializers.CharField(write_only=True, required=False, min_length=8)
    role = serializers.ChoiceField(choices=Membership.Role.choices, required=False)
    warehouse_ids = serializers.ListField(child=serializers.UUIDField(), required=False, allow_empty=True)
    permissions = serializers.ListField(
        child=serializers.ChoiceField(choices=tuple(PERMISSION_CATALOG)),
        required=False,
        allow_empty=True,
    )
    active = serializers.BooleanField(required=False)

    def validate_username(self, value):
        value = value.strip()
        if not value:
            raise serializers.ValidationError("账号名不能为空")
        return value

    def validate_permissions(self, value):
        return sorted(set(value))


class ScopedSerializer(serializers.ModelSerializer):
    class Meta:
        read_only_fields = ["id", "organization", "created_at", "updated_at"]


class ProfitCalculationStrategyConfigSerializer(serializers.Serializer):
    country = serializers.ChoiceField(choices=("MY",), default="MY")
    seller_type = serializers.ChoiceField(choices=("cross_border", "local"), default="cross_border")
    shop_identity = serializers.ChoiceField(choices=("marketplace", "mall"), default="marketplace")
    bxp = serializers.BooleanField(default=False)
    commission_adjustment = serializers.DecimalField(max_digits=6, decimal_places=2, default=Decimal("1.00"), min_value=Decimal("-100"), max_value=Decimal("100"))
    buyer_pays_shipping = serializers.BooleanField(default=False)
    buyer_shipping_region = serializers.ChoiceField(choices=("west_malaysia", "east_malaysia"), default="west_malaysia")
    transaction_fee_adjustment = serializers.DecimalField(max_digits=6, decimal_places=2, default=Decimal("0.00"), min_value=Decimal("-100"), max_value=Decimal("100"))
    display_currency = serializers.ChoiceField(choices=("MYR", "CNY"), default="MYR")
    advertising_rebate_percent = serializers.DecimalField(
        max_digits=5, decimal_places=2, default=Decimal("0.00"),
        min_value=Decimal("0"), max_value=Decimal("100"),
    )

    def validate(self, attrs):
        # A disabled buyer-shipping switch makes the delivery region irrelevant.
        # Store one canonical value so a later activation cannot revive stale east-MY
        # delivery settings by accident.
        if not attrs.get("buyer_pays_shipping", False):
            attrs["buyer_shipping_region"] = "west_malaysia"
        return attrs


class ProfitCalculationStrategySerializer(ScopedSerializer):
    config = ProfitCalculationStrategyConfigSerializer()
    created_by_name = serializers.CharField(source="created_by.username", read_only=True, default=None)
    updated_by_name = serializers.CharField(source="updated_by.username", read_only=True, default=None)

    class Meta(ScopedSerializer.Meta):
        model = ProfitCalculationStrategy
        fields = ["id", "name", "config", "is_default", "created_by_name", "updated_by_name", "created_at", "updated_at"]
        read_only_fields = ["id", "is_default", "created_by_name", "updated_by_name", "created_at", "updated_at"]


class ProfitCalculationWorkingConfigSerializer(ScopedSerializer):
    config = ProfitCalculationStrategyConfigSerializer()
    updated_by_name = serializers.CharField(source="updated_by.username", read_only=True, default=None)

    class Meta(ScopedSerializer.Meta):
        model = ProfitCalculationWorkingConfig
        fields = [
            "id", "config", "rate_mode", "manual_cny_per_myr", "manual_usd_per_myr",
            "revision", "updated_by_name", "updated_at",
        ]
        read_only_fields = ["id", "revision", "updated_by_name", "updated_at"]

    def validate(self, attrs):
        mode = attrs.get("rate_mode", getattr(self.instance, "rate_mode", "auto"))
        if mode == "manual" and (
            attrs.get("manual_cny_per_myr", getattr(self.instance, "manual_cny_per_myr", None)) is None
            or attrs.get("manual_usd_per_myr", getattr(self.instance, "manual_usd_per_myr", None)) is None
        ):
            raise serializers.ValidationError("手工汇率模式必须同时填写 CNY/MYR 与 USD/MYR。")
        return attrs


class WarehouseSerializer(ScopedSerializer):
    def validate(self, attrs):
        if self.instance and self.instance.warehouse_type == Warehouse.Type.FORWARDER and (
            attrs.get("warehouse_type", Warehouse.Type.FORWARDER) != Warehouse.Type.FORWARDER
        ) and StockBalance.objects.filter(warehouse=self.instance).filter(
            models.Q(forwarder_parcels__remaining__gt=0) | models.Q(manual_forwarder_parcels__remaining__gt=0)
        ).exists():
            raise serializers.ValidationError({"warehouse_type": "有未发完的采购包裹，暂不能改为其他仓库类型"})
        if self.instance is None:
            if not str(attrs.get("code", "")).strip():
                attrs["code"] = f"WH-{uuid.uuid4().hex[:8].upper()}"
            if not str(attrs.get("name", "")).strip():
                attrs["name"] = "待完善仓库"
        return attrs

    def validate_timezone(self, value):
        try:
            ZoneInfo(value)
        except (ValueError, ZoneInfoNotFoundError) as exc:
            raise serializers.ValidationError("请输入有效的 IANA 时区，例如 Asia/Kuala_Lumpur") from exc
        return value

    def validate_country(self, value):
        return value.upper()

    def validate_address(self, value):
        if not isinstance(value, dict):
            raise serializers.ValidationError("地址必须是键值对象")
        return value

    def validate_contact(self, value):
        if not isinstance(value, dict):
            raise serializers.ValidationError("联系人必须是键值对象")
        return value

    class Meta(ScopedSerializer.Meta):
        model = Warehouse
        fields = "__all__"
        extra_kwargs = {
            "code": {"required": False, "allow_blank": True},
            "name": {"required": False, "allow_blank": True},
        }


class ProductImageSerializer(OrganizationValidationMixin, serializers.ModelSerializer):
    url = serializers.CharField(max_length=560000)

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self.scope_relation("product", Product)

    def validate(self, attrs):
        self.require_same_organization(attrs.get("product", getattr(self.instance, "product", None)), "product")
        url = attrs.get("url", getattr(self.instance, "url", ""))
        is_https_url = isinstance(url, str) and url.lower().startswith("https://")
        is_uploaded_image = isinstance(url, str) and re.match(
            r"^data:image/(?:png|jpe?g|webp);base64,[A-Za-z0-9+/=\s]+$", url, re.IGNORECASE
        )
        if not (is_https_url or is_uploaded_image):
            raise serializers.ValidationError({"url": "商品图片必须使用 HTTPS 地址或本地上传的 JPG、PNG、WebP 图片"})
        return attrs

    class Meta:
        model = ProductImage
        fields = "__all__"
        read_only_fields = ["id", "created_at", "updated_at"]


class UploadedMediaAssetSerializer(ScopedSerializer):
    file = serializers.FileField(write_only=True, required=True)
    url = serializers.SerializerMethodField(read_only=True)

    class Meta:
        model = UploadedMediaAsset
        fields = ["id", "file", "url", "original_name", "content_type", "size", "created_at"]
        read_only_fields = ["id", "url", "original_name", "content_type", "size", "created_at"]

    def get_url(self, obj):
        request = self.context.get("request")
        if not obj.file:
            return ""
        relative_url = "/api/media-assets/{}/content/".format(obj.pk)
        return request.build_absolute_uri(relative_url) if request else relative_url


class SKUSerializer(OrganizationValidationMixin, ScopedSerializer):
    store_products = serializers.SerializerMethodField(read_only=True)

    def get_store_products(self, obj):
        return [{
            "id": str(item.pk), "store": str(item.store_id), "store_name": item.store.name,
            "store_active": item.store.is_active, "sale_price_myr": str(item.sale_price_myr) if item.sale_price_myr is not None else None,
            "price_amount": str(item.price_amount) if item.price_amount is not None else (str(item.sale_price_myr) if item.sale_price_myr is not None else None),
            "country": item.country, "currency": item.currency,
            "product_url": item.product_url,
            "commission_override_percent": None if item.commission_override_percent is None else str(item.commission_override_percent),
            "include_in_list_calculation": item.include_in_list_calculation,
        } for item in obj.store_products.all()]
    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self.scope_relation("product", Product)

    def validate(self, attrs):
        self.require_same_organization(attrs.get("product", getattr(self.instance, "product", None)), "product")
        if self.instance is None and not str(attrs.get("code", "")).strip():
            attrs["code"] = f"SKU-{uuid.uuid4().hex[:8].upper()}"
        if self.instance is not None and "code" in attrs and not attrs["code"].strip():
            raise serializers.ValidationError({"code": "请输入 SKU 编码"})
        for field in ("packed_weight_g", "purchase_cost_cny", "default_creator_commission_percent"):
            value = attrs.get(field)
            if value is not None and value < 0:
                raise serializers.ValidationError({field: "不能小于 0"})
        return attrs

    class Meta(ScopedSerializer.Meta):
        model = SKU
        fields = "__all__"
        extra_kwargs = {
            "barcode": {"required": False, "allow_blank": True},
            "code": {"required": False, "allow_blank": True},
        }


class ProductSerializer(OrganizationValidationMixin, ScopedSerializer):
    activate_on_create = serializers.BooleanField(write_only=True, required=False)
    images = ProductImageSerializer(many=True, read_only=True)
    skus = SKUSerializer(many=True, read_only=True)

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self.scope_relation("default_supplier", Supplier)

    def validate(self, attrs):
        if "status" in getattr(self, "initial_data", {}):
            raise serializers.ValidationError({"status": "请使用启用或停用动作修改商品状态"})
        self.require_same_organization(
            attrs.get("default_supplier", getattr(self.instance, "default_supplier", None)),
            "default_supplier",
        )
        if self.instance is not None and "activate_on_create" in attrs:
            raise serializers.ValidationError({"activate_on_create": "仅用于新建商品"})
        if self.instance is None and not str(attrs.get("name", "")).strip():
            if attrs.get("activate_on_create"):
                raise serializers.ValidationError({"name": "请填写商品名称"})
            attrs["name"] = "待完善商品"
        if attrs.get("monitoring_enabled", getattr(self.instance, "monitoring_enabled", False)) and not attrs.get(
            "source_url", getattr(self.instance, "source_url", "")
        ):
            raise serializers.ValidationError({"source_url": "开启商品监控需要填写商品链接"})
        return attrs

    class Meta(ScopedSerializer.Meta):
        model = Product
        fields = "__all__"
        read_only_fields = ScopedSerializer.Meta.read_only_fields + ["status"]
        extra_kwargs = {"name": {"required": False, "allow_blank": True}}


class SupplierSerializer(ScopedSerializer):
    def validate(self, attrs):
        if self.instance is None:
            if not str(attrs.get("code", "")).strip():
                attrs["code"] = f"SUP-{uuid.uuid4().hex[:8].upper()}"
            if not str(attrs.get("name", "")).strip():
                attrs["name"] = "待完善供应商"
        return attrs

    class Meta(ScopedSerializer.Meta):
        model = Supplier
        fields = "__all__"
        extra_kwargs = {
            "code": {"required": False, "allow_blank": True},
            "name": {"required": False, "allow_blank": True},
        }


class PurchaseOrderLineSerializer(serializers.ModelSerializer):
    quantity_in_transit = serializers.SerializerMethodField()

    def get_quantity_in_transit(self, line):
        if line.purchase_order.status not in {PurchaseOrder.Status.SUBMITTED, PurchaseOrder.Status.PARTIAL}:
            return "0.000"
        shipped = PurchaseShipmentLine.objects.filter(
            purchase_line=line, purchase_shipment__confirmed_at__isnull=False,
        ).aggregate(total=models.Sum("quantity_shipped"))["total"] or Decimal("0")
        exceptions = PurchaseShipmentLine.objects.filter(
            purchase_line=line, purchase_shipment__confirmed_at__isnull=False,
        ).aggregate(total=models.Sum("quantity_exception_closed"))["total"] or Decimal("0")
        return str(max(Decimal("0"), shipped - line.quantity_received - exceptions).quantize(Decimal("0.001")))

    class Meta:
        model = PurchaseOrderLine
        fields = [
            "id", "sku", "quantity_ordered", "quantity_received", "quantity_unshipped_closed", "quantity_in_transit",
            "unit_cost", "created_at", "updated_at",
        ]
        read_only_fields = ["id", "quantity_received", "quantity_unshipped_closed", "quantity_in_transit", "created_at", "updated_at"]


class PurchaseShipmentLineSerializer(serializers.ModelSerializer):
    sku = serializers.CharField(source="purchase_line.sku.code", read_only=True)

    class Meta:
        model = PurchaseShipmentLine
        fields = ["id", "purchase_line", "sku", "quantity_shipped", "quantity_exception_closed", "created_at", "updated_at"]
        read_only_fields = ["id", "sku", "created_at", "updated_at"]


class PurchaseShipmentSerializer(serializers.ModelSerializer):
    lines = PurchaseShipmentLineSerializer(many=True, read_only=True)

    class Meta:
        model = PurchaseShipment
        fields = ["id", "tracking_number", "domestic_tracking_number", "international_tracking_number", "confirmed_at", "confirmed_by", "closed_at", "closed_reason", "lines", "created_at", "updated_at"]
        read_only_fields = ["id", "created_at", "updated_at"]


class PurchaseOrderSerializer(OrganizationValidationMixin, ScopedSerializer):
    lines = PurchaseOrderLineSerializer(many=True, required=False)
    shipments = PurchaseShipmentSerializer(many=True, read_only=True)
    in_transit_quantity = serializers.SerializerMethodField()
    pending_shipment_quantity = serializers.SerializerMethodField()
    purchaser_display_name = serializers.SerializerMethodField()
    last_received_at = serializers.SerializerMethodField()

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        organization = self.get_organization()
        if organization is not None:
            self.fields["supplier"].queryset = Supplier.objects.filter(
                organization=organization, active=True
            )
            self.fields["warehouse"].queryset = Warehouse.objects.filter(
                organization=organization, active=True
            )
            self.fields["lines"].child.fields["sku"].queryset = SKU.objects.filter(
                organization=organization, active=True, product__status=Product.Status.ACTIVE
            )
            self.fields["purchaser"].queryset = get_user_model().objects.filter(
                erp_memberships__organization=organization,
                erp_memberships__active=True,
                erp_memberships__employment_status="employed",
                is_active=True,
            ).distinct()
            if isinstance(self.instance, PurchaseOrder) and self.instance.purchaser_id:
                from django.db.models import Q
                self.fields["purchaser"].queryset = get_user_model().objects.filter(
                    Q(pk__in=self.fields["purchaser"].queryset.values("pk")) | Q(pk=self.instance.purchaser_id))


    def get_last_received_at(self, order):
        if hasattr(order, "last_received_at"):
            received_at = order.last_received_at
        else:
            received_at = order.receipts.filter(
                organization_id=order.organization_id, status=Receipt.Status.COMPLETED,
            ).aggregate(latest=models.Max("received_at"))["latest"]
        return serializers.DateTimeField().to_representation(received_at)

    def get_purchaser_display_name(self, order):
        if not order.purchaser_id:
            return ""
        membership = order.purchaser.erp_memberships.filter(organization=order.organization).first()
        name = (membership.display_name if membership else "") or order.purchaser.get_username()
        return name + ("（已离职）" if membership and membership.employment_status == "departed" else "")

    def get_in_transit_quantity(self, order):
        if order.status not in {PurchaseOrder.Status.SUBMITTED, PurchaseOrder.Status.PARTIAL}:
            return "0.000"
        shipped = PurchaseShipmentLine.objects.filter(
            purchase_shipment__purchase_order=order,
            purchase_shipment__confirmed_at__isnull=False,
        ).aggregate(total=models.Sum("quantity_shipped"))["total"] or Decimal("0")
        exceptions = PurchaseShipmentLine.objects.filter(
            purchase_shipment__purchase_order=order,
            purchase_shipment__confirmed_at__isnull=False,
        ).aggregate(total=models.Sum("quantity_exception_closed"))["total"] or Decimal("0")
        received = sum((line.quantity_received for line in order.lines.all()), Decimal("0"))
        return str(max(Decimal("0"), shipped - received - exceptions).quantize(Decimal("0.001")))

    def get_pending_shipment_quantity(self, order):
        if order.status not in {PurchaseOrder.Status.SUBMITTED, PurchaseOrder.Status.PARTIAL}:
            return "0.000"
        ordered = sum((line.quantity_ordered for line in order.lines.all()), Decimal("0"))
        closed = sum((line.quantity_unshipped_closed for line in order.lines.all()), Decimal("0"))
        shipped = PurchaseShipmentLine.objects.filter(
            purchase_shipment__purchase_order=order,
            purchase_shipment__confirmed_at__isnull=False,
        ).aggregate(total=models.Sum("quantity_shipped"))["total"] or Decimal("0")
        return str(max(Decimal("0"), ordered - shipped - closed).quantize(Decimal("0.001")))

    def validate(self, attrs):
        if "status" in getattr(self, "initial_data", {}):
            raise serializers.ValidationError({"status": "请使用提交或取消动作修改采购单状态"})
        self.require_same_organization(attrs.get("supplier", getattr(self.instance, "supplier", None)), "supplier")
        self.require_same_organization(attrs.get("warehouse", getattr(self.instance, "warehouse", None)), "warehouse")
        lines = attrs.get("lines")
        if self.instance is not None and lines is not None:
            raise serializers.ValidationError({"lines": "单据明细创建后不可直接覆盖，请使用专用业务动作"})
        if self.instance is not None and self.instance.status != PurchaseOrder.Status.DRAFT:
            frozen = {"supplier", "warehouse", "currency", "number"}.intersection(attrs)
            if frozen:
                raise serializers.ValidationError("采购单提交后，供应商、仓库、币种和单号不可修改")
        seen = set()
        for line in lines or []:
            line_sku = line.get("sku")
            if line_sku is None:
                if not str(line.get("external_sku_code", "")).strip():
                    raise serializers.ValidationError({"lines": "未映射订单行必须保留外部 SKU 编码"})
                continue
            self.require_same_organization(line_sku, "lines")
            if not line_sku.active or line_sku.product.status != Product.Status.ACTIVE:
                raise serializers.ValidationError({"lines": "采购单只能选择已启用商品的有效 SKU"})
            if line_sku.pk in seen:
                raise serializers.ValidationError({"lines": "同一 SKU 只能出现一次"})
            seen.add(line_sku.pk)
        return attrs

    class Meta(ScopedSerializer.Meta):
        model = PurchaseOrder
        fields = "__all__"
        read_only_fields = ScopedSerializer.Meta.read_only_fields + ["status"]
        extra_kwargs = {
            "number": {"required": False, "allow_blank": True},
            "supplier": {"required": False, "allow_null": True},
            "warehouse": {"required": False, "allow_null": True},
        }

    @transaction.atomic
    def create(self, validated_data):
        lines = validated_data.pop("lines", [])
        organization = validated_data["organization"]
        if not validated_data.get("supplier"):
            validated_data["supplier"] = Supplier.objects.create(
                organization=organization,
                code=f"SUP-{uuid.uuid4().hex[:8].upper()}",
                name="待完善供应商",
            )
        if not validated_data.get("warehouse"):
            validated_data["warehouse"] = _draft_warehouse(organization)
        if not str(validated_data.get("number", "")).strip():
            validated_data["number"] = f"PO-DRAFT-{uuid.uuid4().hex[:10].upper()}"
        purchase_order = PurchaseOrder.objects.create(**validated_data)
        for line in lines:
            PurchaseOrderLine.objects.create(purchase_order=purchase_order, **line)
        return purchase_order


class PurchaseOrderEditLineInputSerializer(serializers.Serializer):
    sku = serializers.PrimaryKeyRelatedField(queryset=SKU.objects.all())
    quantity_ordered = serializers.DecimalField(max_digits=14, decimal_places=3, min_value=Decimal("0.001"))
    unit_cost = serializers.DecimalField(max_digits=14, decimal_places=4, min_value=Decimal("0"))


class PurchaseShipmentEditLineInputSerializer(serializers.Serializer):
    sku = serializers.PrimaryKeyRelatedField(queryset=SKU.objects.all())
    quantity_shipped = serializers.DecimalField(max_digits=14, decimal_places=3, min_value=Decimal("0.001"))


class PurchaseShipmentEditInputSerializer(serializers.Serializer):
    id = serializers.UUIDField(required=False)
    tracking_number = serializers.CharField(max_length=120, required=False, allow_blank=True, default="")
    domestic_tracking_number = serializers.CharField(max_length=120, required=False, allow_blank=True)
    international_tracking_number = serializers.CharField(max_length=120, required=False, allow_blank=True)
    lines = PurchaseShipmentEditLineInputSerializer(many=True, required=False)


class PurchaseStageLineInputSerializer(serializers.Serializer):
    purchase_line = serializers.PrimaryKeyRelatedField(queryset=PurchaseOrderLine.objects.all())
    quantity = serializers.DecimalField(max_digits=14, decimal_places=3, min_value=Decimal("0.001"))


class PurchaseStageCloseInputSerializer(serializers.Serializer):
    reason = serializers.CharField(max_length=240)
    lines = PurchaseStageLineInputSerializer(many=True)

    def validate_lines(self, value):
        if not value:
            raise serializers.ValidationError("至少需要一条 SKU 明细")
        return value


class PurchaseOrderEditInputSerializer(OrganizationValidationMixin, serializers.Serializer):
    number = serializers.CharField(max_length=60, required=False, allow_blank=True)
    supplier = serializers.PrimaryKeyRelatedField(queryset=Supplier.objects.all(), required=False, allow_null=True)
    warehouse = serializers.PrimaryKeyRelatedField(queryset=Warehouse.objects.all(), required=False)
    purchaser = serializers.PrimaryKeyRelatedField(queryset=get_user_model().objects.all(), required=False, allow_null=True)
    currency = serializers.CharField(max_length=3, required=False)
    extra_cost = serializers.DecimalField(max_digits=14, decimal_places=4, min_value=Decimal("0"), required=False)
    ordered_at = serializers.DateTimeField(required=False, allow_null=True)
    expected_at = serializers.DateTimeField(required=False, allow_null=True)
    notes = serializers.CharField(required=False, allow_blank=True)
    lines = PurchaseOrderEditLineInputSerializer(many=True)
    shipments = PurchaseShipmentEditInputSerializer(many=True, required=False)

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        organization = self.get_organization()
        if organization is None:
            return
        self.fields["supplier"].queryset = Supplier.objects.filter(organization=organization)
        self.fields["warehouse"].queryset = Warehouse.objects.filter(organization=organization, active=True)
        self.fields["purchaser"].queryset = get_user_model().objects.filter(
            erp_memberships__organization=organization,
            erp_memberships__active=True,
            erp_memberships__employment_status="employed",
            is_active=True,
        ).distinct()
        original = self.context.get("purchase_order")
        if original is not None and original.organization_id == organization.pk and original.purchaser_id:
            from django.db.models import Q
            self.fields["purchaser"].queryset = get_user_model().objects.filter(
                Q(pk__in=self.fields["purchaser"].queryset.values("pk")) | Q(pk=original.purchaser_id))
        existing_skus = original.lines.values("sku_id") if original is not None else SKU.objects.none().values("pk")
        self.fields["lines"].child.fields["sku"].queryset = SKU.objects.filter(organization=organization).filter(
            models.Q(active=True, product__status=Product.Status.ACTIVE) | models.Q(pk__in=existing_skus)
        )
        self.fields["shipments"].child.fields["lines"].child.fields["sku"].queryset = SKU.objects.filter(
            organization=organization
        ).filter(models.Q(active=True) | models.Q(pk__in=existing_skus))

    def validate(self, attrs):
        seen = set()
        for line in attrs.get("lines", []):
            if line["sku"].pk in seen:
                raise serializers.ValidationError({"lines": "同一个 SKU 只能出现一次。"})
            seen.add(line["sku"].pk)
        shipment_numbers = set()
        for shipment in attrs.get("shipments", []):
            number = shipment["tracking_number"].strip()
            if number and number.lower() in shipment_numbers:
                raise serializers.ValidationError({"shipments": "同一采购单的物流单号不能重复。"})
            shipment_numbers.add(number.lower())
            assigned = set()
            for shipment_line in shipment.get("lines", []):
                sku_id = shipment_line["sku"].pk
                if sku_id not in seen:
                    raise serializers.ValidationError({"shipments": "物流包裹中只能选择本采购单的 SKU。"})
                if sku_id in assigned:
                    raise serializers.ValidationError({"shipments": "同一物流包裹内不能重复填写 SKU。"})
                assigned.add(sku_id)
        return attrs


class ReceiptLineSerializer(serializers.ModelSerializer):
    class Meta:
        model = ReceiptLine
        fields = "__all__"
        read_only_fields = ["id", "receipt", "created_at", "updated_at"]


class ReceiptSerializer(ScopedSerializer):
    lines = ReceiptLineSerializer(many=True, read_only=True)

    class Meta(ScopedSerializer.Meta):
        model = Receipt
        fields = "__all__"


class ReceiveLineInputSerializer(serializers.Serializer):
    purchase_line = serializers.PrimaryKeyRelatedField(queryset=PurchaseOrderLine.objects.all())
    quantity = serializers.DecimalField(max_digits=14, decimal_places=3)
    unit_cost = serializers.DecimalField(max_digits=14, decimal_places=4, required=False)


class ReceiveInputSerializer(OrganizationValidationMixin, serializers.Serializer):
    purchase_order = serializers.PrimaryKeyRelatedField(queryset=PurchaseOrder.objects.all())
    purchase_shipment = serializers.PrimaryKeyRelatedField(
        queryset=PurchaseShipment.objects.all(), required=False, allow_null=True
    )
    number = serializers.CharField(max_length=60)
    idempotency_key = serializers.CharField(max_length=120)
    lines = ReceiveLineInputSerializer(many=True)

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        organization = self.get_organization()
        if organization is not None:
            self.fields["purchase_order"].queryset = PurchaseOrder.objects.filter(organization=organization)
            self.fields["lines"].child.fields["purchase_line"].queryset = PurchaseOrderLine.objects.filter(
                purchase_order__organization=organization
            )
            self.fields["purchase_shipment"].queryset = PurchaseShipment.objects.filter(
                purchase_order__organization=organization
            )

    def validate_lines(self, lines):
        if not lines:
            raise serializers.ValidationError("至少需要一条收货明细")
        if any(line["quantity"] <= 0 for line in lines):
            raise serializers.ValidationError("收货数量必须大于 0")
        return lines


class WarehouseItemInputSerializer(serializers.Serializer):
    warehouse = serializers.UUIDField()
    sku = serializers.UUIDField()
    listed = serializers.BooleanField()


class ForwarderAssignmentSerializer(serializers.Serializer):
    shipment = serializers.UUIDField(required=False)
    tracking = serializers.CharField(max_length=120, required=False)
    quantity = serializers.DecimalField(max_digits=14, decimal_places=3, min_value=Decimal("0.001"))

    def validate(self, attrs):
        if bool(attrs.get("shipment")) == bool(attrs.get("tracking")):
            raise serializers.ValidationError("请选择采购包裹，或输入一个实际快递单号")
        return attrs


class ForwarderReviewSerializer(serializers.Serializer):
    parcel = serializers.UUIDField()
    expected_tracking = serializers.CharField(max_length=120)
    expected_remaining = serializers.DecimalField(max_digits=14, decimal_places=3, min_value=Decimal("0.001"))
    tracking = serializers.CharField(max_length=120, allow_blank=True)


class ParcelAllocationsField(serializers.DictField):
    def __init__(self, **kwargs):
        super().__init__(child=serializers.DecimalField(max_digits=14, decimal_places=3, min_value=Decimal("0.001")), **kwargs)


class StockBalanceSerializer(ScopedSerializer):
    forwarder_stock = serializers.SerializerMethodField()

    def to_representation(self, balance):
        data = super().to_representation(balance)
        blocked = (data["forwarder_stock"] or {}).get("blocked_manual_parcels", [])
        if blocked:
            available = balance.available - sum(Decimal(item["remaining"]) for item in blocked)
            data["available"] = self._quantity_text(max(Decimal("0"), available))
        return data

    def get_forwarder_stock(self, balance):
        if balance.warehouse.warehouse_type != Warehouse.Type.FORWARDER:
            return None
        rows = list(balance.forwarder_parcels.select_related("shipment__purchase_order").order_by("shipment__created_at", "shipment_id"))
        manual_rows = list(balance.manual_forwarder_parcels.order_by("created_at", "pk"))
        conflicting_numbers = purchase_tracking_matches(balance, [row.tracking for row in manual_rows])
        active_manual = set(StockBalance.objects.filter(
            warehouse_id=balance.warehouse_id, organization_id=balance.organization_id,
        ).filter(
            manual_forwarder_parcels__tracking__in=[row.tracking for row in manual_rows],
            manual_forwarder_parcels__remaining__gt=0,
        ).values_list("manual_forwarder_parcels__tracking", flat=True)) if manual_rows else set()
        active = set(ForwarderParcelStock.objects.filter(
            shipment_id__in=[row.shipment_id for row in rows], remaining__gt=0,
        ).values_list("shipment_id", flat=True)) if rows else set()
        unassigned = balance.on_hand - sum(row.remaining for row in rows + manual_rows)
        candidates = []
        if unassigned > 0:
            totals = dict(ReceiptLine.objects.filter(
                sku_id=balance.sku_id, receipt__status=Receipt.Status.COMPLETED,
                receipt__warehouse_id=balance.warehouse_id, receipt__organization_id=balance.organization_id,
                receipt__purchase_shipment__isnull=False,
            ).values("receipt__purchase_shipment_id").annotate(total=models.Sum("quantity")).values_list("receipt__purchase_shipment_id", "total"))
            registered = {row.shipment_id: row.received for row in rows}
            for shipment in PurchaseShipment.objects.filter(pk__in=totals).select_related("purchase_order"):
                number = tracking_number(shipment)
                available = min(unassigned, totals[shipment.pk] - registered.get(shipment.pk, 0))
                if number and available > 0:
                    candidates.append({
                        "shipment": shipment.pk, "tracking": number, "purchase": shipment.purchase_order.number,
                        "available": str(available), "registered": str(registered.get(shipment.pk, 0)),
                    })
        return {
            "unassigned": str(unassigned),
            "blocked_manual_parcels": [
                {"id": str(row.pk), "tracking": row.tracking, "remaining": str(row.remaining)}
                for row in manual_rows if row.tracking in conflicting_numbers and row.remaining > 0
            ],
            "parcels": [{
                "shipment": row.shipment_id, "tracking": tracking_number(row.shipment),
                "purchase": row.shipment.purchase_order.number, "received": str(row.received),
                "remaining": str(row.remaining), "source": "receipt",
            } for row in rows if row.shipment_id in active] + [{
                "shipment": row.pk, "tracking": row.tracking, "purchase": "手工归属",
                "received": str(row.received), "remaining": str(row.remaining), "source": "manual",
            } for row in manual_rows if row.tracking in active_manual and row.tracking not in conflicting_numbers],
            "candidates": candidates,
            "manual_registered": {row.tracking: str(row.received) for row in manual_rows if row.tracking not in conflicting_numbers},
        }
    available = serializers.DecimalField(max_digits=14, decimal_places=3, read_only=True)
    purchased_pending_shipment = serializers.SerializerMethodField()
    in_transit = serializers.SerializerMethodField()
    inbound_total = serializers.SerializerMethodField()
    purchased_pending_sources = serializers.SerializerMethodField()
    in_transit_sources = serializers.SerializerMethodField()

    def _inbound_snapshot(self, balance):
        cache = getattr(self, "_inbound_snapshot_cache", None)
        if cache is None:
            cache = self._inbound_snapshot_cache = {}
        if balance.pk not in cache:
            cache[balance.pk] = calculate_inbound_snapshot(
                organization=balance.organization,
                warehouse=balance.warehouse,
                sku=balance.sku,
                balance=balance,
            )
        return cache[balance.pk]

    def get_purchased_pending_shipment(self, balance):
        return self._quantity_text(self._inbound_snapshot(balance).purchased_pending_shipment)

    def get_in_transit(self, balance):
        return self._quantity_text(self._inbound_snapshot(balance).in_transit)

    def get_inbound_total(self, balance):
        return self._quantity_text(self._inbound_snapshot(balance).inbound_total)

    def get_purchased_pending_sources(self, balance):
        return self._serialize_inbound_sources(self._inbound_snapshot(balance).pending_sources)

    def get_in_transit_sources(self, balance):
        return self._serialize_inbound_sources(self._inbound_snapshot(balance).transit_sources)

    @staticmethod
    def _serialize_inbound_sources(sources):
        return [
            {
                key: StockBalanceSerializer._quantity_text(value) if key in {
                    "planned_quantity", "received_quantity", "exception_closed_quantity", "remaining_quantity"
                } else value
                for key, value in source.items()
            }
            for source in sources
        ]

    @staticmethod
    def _quantity_text(value):
        return format(Decimal(value).quantize(Decimal("0.001")), "f")

    class Meta(ScopedSerializer.Meta):
        model = StockBalance
        fields = "__all__"
        read_only_fields = ScopedSerializer.Meta.read_only_fields + ["on_hand", "reserved", "purchased_pending_shipment", "in_transit", "listed"]


class StockLedgerSerializer(ScopedSerializer):
    is_reversed = serializers.SerializerMethodField()
    reversal_info = serializers.SerializerMethodField()

    def get_is_reversed(self, obj):
        return hasattr(obj, "reversal")

    def get_reversal_info(self, obj):
        reversal = getattr(obj, "reversal", None)
        if reversal is None:
            return None
        return {
            "id": str(reversal.pk),
            "reversal_ledger": str(reversal.reversal_ledger_id),
            "reason": reversal.reason,
            "reversed_by": str(reversal.reversed_by_id) if reversal.reversed_by_id else None,
            "reversed_at": reversal.reversed_at,
        }

    class Meta(ScopedSerializer.Meta):
        model = StockLedger
        fields = "__all__"


class ReplenishmentPolicySerializer(OrganizationValidationMixin, ScopedSerializer):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self.scope_relation("warehouse", Warehouse)
        self.scope_relation("sku", SKU)

    def validate(self, attrs):
        self.require_same_organization(
            attrs.get("warehouse", getattr(self.instance, "warehouse", None)),
            "warehouse",
        )
        self.require_same_organization(
            attrs.get("sku", getattr(self.instance, "sku", None)), "sku"
        )
        return attrs

    class Meta(ScopedSerializer.Meta):
        model = ReplenishmentPolicy
        fields = "__all__"


class ReplenishmentBatchFieldsSerializer(serializers.Serializer):
    primary_warehouse = serializers.UUIDField(required=False, allow_null=True)
    target_coverage_days = serializers.IntegerField(required=False, allow_null=True, min_value=1, max_value=2147483647)
    manual_lead_time_days = serializers.IntegerField(required=False, allow_null=True, min_value=1, max_value=2147483647)
    min_order_qty = serializers.DecimalField(required=False, allow_null=True, max_digits=14, decimal_places=3, min_value=Decimal('0.001'))
    pack_size = serializers.DecimalField(required=False, allow_null=True, max_digits=14, decimal_places=3, min_value=Decimal('0.001'))
    safety_stock = serializers.DecimalField(required=False, allow_null=True, max_digits=14, decimal_places=3, min_value=0)
    velocity_weight_3 = serializers.DecimalField(required=False, max_digits=5, decimal_places=3, min_value=0, max_value=1)
    velocity_weight_7 = serializers.DecimalField(required=False, max_digits=5, decimal_places=3, min_value=0, max_value=1)
    velocity_weight_15 = serializers.DecimalField(required=False, max_digits=5, decimal_places=3, min_value=0, max_value=1)
    velocity_weight_30 = serializers.DecimalField(required=False, max_digits=5, decimal_places=3, min_value=0, max_value=1)

    def to_internal_value(self, data):
        if isinstance(data, dict):
            # Preserve the existing UI's empty-string reset contract.
            data = {key: None if value == '' and key in self.fields and self.fields[key].allow_null else value for key, value in data.items()}
        return super().to_internal_value(data)

    def validate(self, attrs):
        if not attrs:
            raise serializers.ValidationError('请选择至少一个需要修改的参数')
        keys = ('velocity_weight_3', 'velocity_weight_7', 'velocity_weight_15', 'velocity_weight_30')
        if any(key in attrs for key in keys):
            if not all(key in attrs for key in keys):
                raise serializers.ValidationError('SKU 独立权重必须同时填写 3/7/15/30 天四项。')
            if sum((attrs[key] for key in keys), Decimal('0')) != Decimal('1'):
                raise serializers.ValidationError('3/7/15/30 天权重合计必须为 100%。')
        return attrs


class ReplenishmentRecomputeInputSerializer(serializers.Serializer):
    warehouse = serializers.UUIDField()
    sku_ids = serializers.ListField(child=serializers.UUIDField(), required=False, default=list)


class ReplenishmentBatchInputSerializer(serializers.Serializer):
    warehouse = serializers.UUIDField(required=False)
    sku_ids = serializers.ListField(child=serializers.UUIDField(), allow_empty=False)
    fields = ReplenishmentBatchFieldsSerializer()


class ReplenishmentRecommendationQuerySerializer(
    OrganizationValidationMixin, serializers.Serializer
):
    warehouse = serializers.PrimaryKeyRelatedField(queryset=Warehouse.objects.all())

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self.scope_relation("warehouse", Warehouse)

    def validate_warehouse(self, value):
        if not value.active:
            raise serializers.ValidationError("仓库已停用")
        return value


class StockTransferLineSerializer(serializers.ModelSerializer):
    class Meta:
        model = StockTransferLine
        fields = ["id", "sku", "quantity", "received_quantity", "exception_closed_quantity", "created_at", "updated_at"]
        read_only_fields = ["id", "created_at", "updated_at"]


class StockTransferSerializer(OrganizationValidationMixin, ScopedSerializer):
    lines = StockTransferLineSerializer(many=True)

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        organization = self.get_organization()
        if organization is not None:
            warehouse_queryset = Warehouse.objects.filter(organization=organization)
            self.fields["source_warehouse"].queryset = warehouse_queryset
            self.fields["destination_warehouse"].queryset = warehouse_queryset
            self.fields["lines"].child.fields["sku"].queryset = SKU.objects.filter(
                organization=organization, active=True
            )

    def validate(self, attrs):
        if "status" in getattr(self, "initial_data", {}):
            raise serializers.ValidationError({"status": "请使用发出、收货或取消动作修改状态"})
        source = attrs.get("source_warehouse", getattr(self.instance, "source_warehouse", None))
        destination = attrs.get(
            "destination_warehouse", getattr(self.instance, "destination_warehouse", None)
        )
        self.require_same_organization(source, "source_warehouse")
        self.require_same_organization(destination, "destination_warehouse")
        if source is not None and destination is not None and source.pk == destination.pk:
            raise serializers.ValidationError("来源仓和目标仓不能相同")
        lines = attrs.get("lines")
        if self.instance is None and not lines:
            raise serializers.ValidationError({"lines": "调拨单至少需要一条明细"})
        if self.instance is not None:
            if self.instance.status != StockTransfer.Status.DRAFT:
                raise serializers.ValidationError("已发出或已取消的调拨单不可编辑")
            if lines is not None:
                raise serializers.ValidationError({"lines": "调拨明细创建后不可直接覆盖"})
        seen = set()
        for line in lines or []:
            self.require_same_organization(line["sku"], "lines")
            if line["sku"].pk in seen:
                raise serializers.ValidationError({"lines": "同一 SKU 只能出现一次"})
            seen.add(line["sku"].pk)
        return attrs

    @transaction.atomic
    def create(self, validated_data):
        lines = validated_data.pop("lines")
        transfer = StockTransfer.objects.create(**validated_data)
        for line in lines:
            StockTransferLine.objects.create(transfer=transfer, **line)
        return transfer

    class Meta(ScopedSerializer.Meta):
        model = StockTransfer
        fields = "__all__"
        read_only_fields = ScopedSerializer.Meta.read_only_fields + [
            "status", "dispatch_idempotency_key", "receive_idempotency_key",
            "dispatched_at", "dispatched_by", "received_at", "received_by", "closed_at", "closed_by",
        ]


class TransferPostInputSerializer(serializers.Serializer):
    idempotency_key = serializers.CharField(max_length=120)


class TransferDispatchInputSerializer(TransferPostInputSerializer):
    parcel_allocations = serializers.DictField(child=ParcelAllocationsField(), required=False)


class TransferReceiveInputSerializer(TransferPostInputSerializer):
    quantities = serializers.DictField(
        child=serializers.DecimalField(max_digits=14, decimal_places=3, min_value=Decimal("0.001")),
        required=False,
    )


class TransferExceptionCloseInputSerializer(TransferReceiveInputSerializer):
    reason = serializers.CharField(max_length=240, required=False, allow_blank=True, trim_whitespace=True, default="")


class TransferCompleteWithExceptionInputSerializer(TransferPostInputSerializer):
    reason = serializers.CharField(max_length=240, required=False, allow_blank=True, trim_whitespace=True, default="")


class CreatorProfileSerializer(ScopedSerializer):
    incomplete = serializers.SerializerMethodField()
    created_by_name = serializers.CharField(source="created_by.username", read_only=True, default=None)
    updated_by_name = serializers.CharField(source="updated_by.username", read_only=True, default=None)

    class Meta(ScopedSerializer.Meta):
        model = CreatorProfile
        fields = "__all__"
        read_only_fields = ScopedSerializer.Meta.read_only_fields + [
            "archived_at", "archived_by", "created_by", "updated_by",
        ]

    def validate_display_name(self, value):
        value = str(value or "").strip()
        if not value:
            raise serializers.ValidationError("达人名称/昵称不能为空")
        return value

    def validate_contact(self, value):
        if not isinstance(value, dict):
            raise serializers.ValidationError("联系方式必须是键值对象")
        return value

    def validate_tags(self, value):
        if not isinstance(value, list):
            raise serializers.ValidationError("标签必须是列表")
        return value

    def get_incomplete(self, obj):
        return not all((obj.platform, obj.account_name, obj.country, obj.contact))


class CreatorRelatedSerializerMixin(OrganizationValidationMixin):
    relation_fields = ()

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        organization = self.get_organization()
        if organization is None:
            return
        mapping = {
            "creator": CreatorProfile,
            "collaboration": CreatorCollaboration,
            "store": OwnStore,
            "sku": SKU,
        }
        for field_name in self.relation_fields:
            field = self.fields.get(field_name)
            if field is not None and hasattr(field, "queryset"):
                field.queryset = mapping[field_name].objects.filter(organization=organization)

    def validate(self, attrs):
        for field_name in self.relation_fields:
            value = attrs.get(field_name, getattr(self.instance, field_name, None) if self.instance else None)
            if value is not None:
                self.require_same_organization(value, field_name)
        creator = attrs.get("creator", getattr(self.instance, "creator", None) if self.instance else None)
        collaboration = attrs.get("collaboration", getattr(self.instance, "collaboration", None) if self.instance else None)
        if collaboration is not None and creator is not None and collaboration.creator_id != creator.pk:
            raise serializers.ValidationError("合作记录不属于所选达人")
        return attrs


class CreatorCollaborationSerializer(CreatorRelatedSerializerMixin, ScopedSerializer):
    relation_fields = ("creator", "store", "sku")

    class Meta(ScopedSerializer.Meta):
        model = CreatorCollaboration
        fields = "__all__"
        read_only_fields = ScopedSerializer.Meta.read_only_fields + ["created_by", "updated_by"]


class CreatorSampleSerializer(CreatorRelatedSerializerMixin, ScopedSerializer):
    relation_fields = ("collaboration", "sku")

    class Meta(ScopedSerializer.Meta):
        model = CreatorSample
        fields = "__all__"
        read_only_fields = ScopedSerializer.Meta.read_only_fields


class CreatorContentSerializer(CreatorRelatedSerializerMixin, ScopedSerializer):
    relation_fields = ("collaboration",)

    class Meta(ScopedSerializer.Meta):
        model = CreatorContent
        fields = "__all__"
        read_only_fields = ScopedSerializer.Meta.read_only_fields


class CreatorFollowUpSerializer(CreatorRelatedSerializerMixin, ScopedSerializer):
    relation_fields = ("creator", "collaboration")

    class Meta(ScopedSerializer.Meta):
        model = CreatorFollowUp
        fields = "__all__"
        read_only_fields = ScopedSerializer.Meta.read_only_fields + ["created_by"]


class CreatorAttributionSerializer(CreatorRelatedSerializerMixin, ScopedSerializer):
    recorded_by_name = serializers.CharField(source="recorded_by.username", read_only=True, default=None)
    relation_fields = ("creator", "collaboration", "store")

    class Meta(ScopedSerializer.Meta):
        model = CreatorAttribution
        fields = "__all__"
        read_only_fields = ScopedSerializer.Meta.read_only_fields + ["recorded_by"]


class ProfitRecordItemInputSerializer(ProfitItemSerializer):
    sku = serializers.PrimaryKeyRelatedField(queryset=SKU.objects.all(), required=False, allow_null=True)
    sku_code = serializers.CharField(max_length=160, required=False, allow_blank=True)
    image_url = serializers.CharField(max_length=4096, required=False, allow_blank=True)
    store = serializers.PrimaryKeyRelatedField(queryset=OwnStore.objects.all(), required=False, allow_null=True)
    plan_name = serializers.CharField(max_length=160, required=False, allow_blank=True)
    action = serializers.ChoiceField(choices=("new_plan", "new_version"), default="new_plan")
    target_plan = serializers.PrimaryKeyRelatedField(queryset=ProfitPlan.objects.all(), required=False, allow_null=True)

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        organization = _context_organization(self)
        if organization is not None:
            self.fields["sku"].queryset = SKU.objects.filter(organization=organization)
            self.fields["store"].queryset = OwnStore.objects.filter(organization=organization)
            self.fields["target_plan"].queryset = ProfitPlan.objects.filter(organization=organization)

    def validate(self, attrs):
        if attrs.get("action") == "new_version" and attrs.get("target_plan") is None:
            raise serializers.ValidationError({"target_plan": "保存新版本必须指定目标方案"})
        if attrs.get("sku") is None and not str(attrs.get("sku_code") or attrs.get("sku_name") or "").strip():
            raise serializers.ValidationError("未关联 ERP SKU 时必须提供 SKU 编码或名称快照")
        return attrs


class ProfitBatchSaveInputSerializer(ProfitCalculationSerializer):
    idempotency_key = serializers.CharField(max_length=120)
    items = ProfitRecordItemInputSerializer(many=True, allow_empty=False)


class ProfitPlanVersionSerializer(ScopedSerializer):
    created_by_name = serializers.CharField(source="created_by.username", read_only=True, default=None)

    class Meta(ScopedSerializer.Meta):
        model = ProfitPlanVersion
        fields = [
            "id", "organization", "plan", "batch", "version_number", "input_snapshot",
            "result_snapshot", "exchange_rate_snapshot", "rule_version", "created_by",
            "created_by_name", "created_at", "updated_at",
        ]
        read_only_fields = fields


class ProfitPlanSerializer(ScopedSerializer):
    latest_version = serializers.SerializerMethodField()
    created_by_name = serializers.CharField(source="created_by.username", read_only=True, default=None)
    updated_by_name = serializers.CharField(source="updated_by.username", read_only=True, default=None)

    class Meta(ScopedSerializer.Meta):
        model = ProfitPlan
        fields = "__all__"
        read_only_fields = ScopedSerializer.Meta.read_only_fields + [
            "source_batch", "sku", "store", "sku_code_snapshot", "sku_name_snapshot",
            "image_url_snapshot", "created_by", "updated_by", "archived_at", "archived_by",
        ]

    def get_latest_version(self, obj):
        versions = getattr(obj, "current_versions", None)
        if versions is None:
            version = obj.versions.select_related("created_by").order_by("-version_number").first()
        else:
            version = versions[0] if versions else None
        return ProfitPlanVersionSerializer(version).data if version is not None else None


class ProfitRecalculateInputSerializer(serializers.Serializer):
    version = serializers.PrimaryKeyRelatedField(queryset=ProfitPlanVersion.objects.all(), required=False, allow_null=True)


class StockTransferPackageLineInputSerializer(OrganizationValidationMixin, serializers.Serializer):
    sku = serializers.PrimaryKeyRelatedField(queryset=SKU.objects.all())
    quantity = serializers.DecimalField(max_digits=14, decimal_places=3, min_value=Decimal("0.001"))

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        organization = self.get_organization()
        if organization is not None:
            self.fields["sku"].queryset = SKU.objects.filter(organization=organization, active=True)


class StockTransferPackageInputSerializer(serializers.Serializer):
    id = serializers.UUIDField(required=False)
    tracking_number = serializers.CharField(max_length=120, required=False, allow_blank=True, default="")
    lines = StockTransferPackageLineInputSerializer(many=True, required=False)

    def validate_lines(self, lines):
        if not lines:
            raise serializers.ValidationError("每个物流包至少需要一条 SKU 数量。")
        seen = set()
        for line in lines:
            if line["sku"].pk in seen:
                raise serializers.ValidationError("同一个物流包内同一 SKU 只能出现一次。")
            seen.add(line["sku"].pk)
        return lines


class TransferPackagesInputSerializer(serializers.Serializer):
    packages = StockTransferPackageInputSerializer(many=True)

    def validate_packages(self, packages):
        if not packages:
            raise serializers.ValidationError("至少需要一个物流包；物流单号可稍后补录。")
        return packages


class StockTransferPackageLineSerializer(serializers.ModelSerializer):
    class Meta:
        model = StockTransferPackageLine
        fields = ["id", "sku", "quantity", "created_at", "updated_at"]
        read_only_fields = ["id", "created_at", "updated_at"]


class StockTransferPackageSerializer(ScopedSerializer):
    lines = StockTransferPackageLineSerializer(many=True, read_only=True)

    class Meta(ScopedSerializer.Meta):
        model = StockTransferPackage
        fields = ["id", "transfer", "tracking_number", "confirmed_at", "lines", "created_at", "updated_at"]
        read_only_fields = fields


class AdjustmentInputSerializer(OrganizationValidationMixin, serializers.Serializer):
    parcel_allocations = ParcelAllocationsField(required=False)
    warehouse = serializers.PrimaryKeyRelatedField(queryset=Warehouse.objects.all())
    sku = serializers.PrimaryKeyRelatedField(queryset=SKU.objects.all())
    delta = serializers.DecimalField(max_digits=14, decimal_places=3)
    reason = serializers.CharField(max_length=240, required=False, allow_blank=True, default="")
    idempotency_key = serializers.CharField(max_length=120)

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        organization = self.get_organization()
        if organization is not None:
            self.fields["warehouse"].queryset = Warehouse.objects.filter(organization=organization)
            self.fields["sku"].queryset = SKU.objects.filter(organization=organization)

    def validate_delta(self, value):
        if value == 0:
            raise serializers.ValidationError("调整数量不能为 0")
        return value


class ManualStockMovementInputSerializer(OrganizationValidationMixin, serializers.Serializer):
    parcel_allocations = ParcelAllocationsField(required=False)
    warehouse = serializers.PrimaryKeyRelatedField(queryset=Warehouse.objects.all())
    sku = serializers.PrimaryKeyRelatedField(queryset=SKU.objects.all())
    quantity = serializers.DecimalField(max_digits=14, decimal_places=3, min_value=Decimal("0.001"))
    reason = serializers.CharField(max_length=240, required=False, allow_blank=True, default="")
    idempotency_key = serializers.CharField(max_length=120)

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        organization = self.get_organization()
        if organization is not None:
            self.fields["warehouse"].queryset = Warehouse.objects.filter(organization=organization)
            self.fields["sku"].queryset = SKU.objects.filter(organization=organization)


class StockLedgerReversalInputSerializer(serializers.Serializer):
    reason = serializers.CharField(max_length=240, required=False, allow_blank=True, default="")


class ReplenishmentSettingsSerializer(ScopedSerializer):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        organization = _context_organization(self)
        if organization is not None:
            self.fields["ai_provider"].queryset = AIProviderConfig.objects.filter(organization=organization)

    def validate(self, attrs):
        values = [attrs.get(name, getattr(self.instance, name, None)) for name in ("velocity_weight_3", "velocity_weight_7", "velocity_weight_15", "velocity_weight_30")]
        if sum((Decimal(str(value)) for value in values), Decimal("0")) != Decimal("1"):
            raise serializers.ValidationError("3/7/15/30 天权重合计必须为 100%。")
        return attrs

    class Meta(ScopedSerializer.Meta):
        model = ReplenishmentSettings
        fields = "__all__"
        read_only_fields = ScopedSerializer.Meta.read_only_fields

    def validate(self, attrs):
        weights = [
            attrs.get("velocity_weight_3", getattr(self.instance, "velocity_weight_3", Decimal("0.400"))),
            attrs.get("velocity_weight_7", getattr(self.instance, "velocity_weight_7", Decimal("0"))),
            attrs.get("velocity_weight_15", getattr(self.instance, "velocity_weight_15", Decimal("0"))),
            attrs.get("velocity_weight_30", getattr(self.instance, "velocity_weight_30", Decimal("0"))),
        ]
        if sum(weights) != Decimal("1.000"):
            raise serializers.ValidationError({
                "non_field_errors": "近3/7/15/30天销量权重之和必须恰好为 1.000"
            })
        safety_margin_ratio = attrs.get(
            "safety_margin_ratio", getattr(self.instance, "safety_margin_ratio", Decimal("0.200"))
        )
        if safety_margin_ratio < 0 or safety_margin_ratio > 1:
            raise serializers.ValidationError({"safety_margin_ratio": "建议安全余量比例必须在 0 到 1 之间"})
        provider = attrs.get("ai_provider", getattr(self.instance, "ai_provider", None))
        enabled = attrs.get("ai_enabled", getattr(self.instance, "ai_enabled", False))
        if enabled and (provider is None or not provider.enabled or not provider.api_key_encrypted):
            raise serializers.ValidationError({"ai_provider": "启用自动 AI 分析前，请选择一个已启用且已保存密钥的模型。"})
        return attrs


class TikTokShopConnectionSerializer(ScopedSerializer):
    class Meta(ScopedSerializer.Meta):
        model = TikTokShopConnection
        fields = [
            "id", "organization", "label", "region", "open_id", "shop_id", "shop_name", "seller_type",
            "access_token_expires_at",
            "refresh_token_expires_at", "granted_scopes", "status", "last_error", "authorized_by",
            "authorized_at", "disconnected_at", "created_at", "updated_at",
        ]
        read_only_fields = fields


class TikTokAuthorizationStartSerializer(serializers.Serializer):
    region = serializers.CharField(max_length=8, default="MY")

    def validate_region(self, value):
        return value.upper()


class TikTokSyncStartSerializer(serializers.Serializer):
    resource = serializers.ChoiceField(choices=TikTokShopSyncRun.Resource.choices)


class TikTokShopSyncRunSerializer(ScopedSerializer):
    class Meta(ScopedSerializer.Meta):
        model = TikTokShopSyncRun
        fields = "__all__"
        read_only_fields = ScopedSerializer.Meta.read_only_fields


class AlphaShopConfigSerializer(ScopedSerializer):
    access_key = serializers.CharField(write_only=True, required=False, allow_blank=False, trim_whitespace=False)
    secret_key = serializers.CharField(write_only=True, required=False, allow_blank=False, trim_whitespace=False)
    has_access_key = serializers.SerializerMethodField(read_only=True)
    has_secret_key = serializers.SerializerMethodField(read_only=True)

    class Meta(ScopedSerializer.Meta):
        model = AlphaShopConfig
        fields = [
            "id", "organization", "access_key", "secret_key", "has_access_key", "has_secret_key",
            "api_base_url", "enabled", "analysis_provider", "analysis_enabled",
            "configured_by", "last_configured_at", "created_at", "updated_at",
        ]
        read_only_fields = ScopedSerializer.Meta.read_only_fields + [
            "has_access_key", "has_secret_key", "configured_by", "last_configured_at",
        ]

    def get_has_access_key(self, obj):
        return bool(obj.access_key_encrypted)

    def get_has_secret_key(self, obj):
        return bool(obj.secret_key_encrypted)

    def validate_api_base_url(self, value):
        base_url = str(value).rstrip("/")
        parsed = urlparse(base_url)
        if parsed.scheme != "https" or not parsed.netloc:
            raise serializers.ValidationError("选品 API 地址必须是有效的 HTTPS 地址。")
        return base_url

    def validate_analysis_provider(self, value):
        if value is None:
            return value
        organization = _context_organization(self)
        if organization is not None and value.organization_id != organization.pk:
            raise serializers.ValidationError("只能选择当前组织已保存的大模型配置。")
        if not value.enabled or not value.api_key_encrypted:
            raise serializers.ValidationError("请选择已启用且已保存 API Key 的大模型配置。")
        return value

    def validate(self, attrs):
        creating = self.instance is None
        if creating and (not attrs.get("access_key") or not attrs.get("secret_key")):
            raise serializers.ValidationError({"access_key": "首次保存需要同时填写 Access Key 和 Secret Key。"})
        provider = attrs.get("analysis_provider", getattr(self.instance, "analysis_provider", None))
        enabled = attrs.get("analysis_enabled", getattr(self.instance, "analysis_enabled", False))
        if enabled and provider is None:
            raise serializers.ValidationError({"analysis_provider": "启用选品大模型分析时，请选择一个模型。"})
        return attrs

    def _encrypt_keys(self, validated_data):
        access_key = validated_data.pop("access_key", None)
        secret_key = validated_data.pop("secret_key", None)
        try:
            if access_key is not None:
                validated_data["access_key_encrypted"] = encrypt_secret(access_key)
            if secret_key is not None:
                validated_data["secret_key_encrypted"] = encrypt_secret(secret_key)
        except ImproperlyConfigured as exc:
            raise serializers.ValidationError({"secret_key": str(exc)}) from exc

    def create(self, validated_data):
        self._encrypt_keys(validated_data)
        return super().create(validated_data)

    def update(self, instance, validated_data):
        self._encrypt_keys(validated_data)
        return super().update(instance, validated_data)


class AIProviderConfigSerializer(ScopedSerializer):
    api_key = serializers.CharField(write_only=True, required=False, allow_blank=False, trim_whitespace=False)
    has_api_key = serializers.SerializerMethodField(read_only=True)

    class Meta(ScopedSerializer.Meta):
        model = AIProviderConfig
        fields = [
            "id", "organization", "name", "api_base_url", "model_name", "api_key", "has_api_key",
            "default_parameters", "timeout_seconds", "max_retries", "enabled", "created_at", "updated_at",
        ]
        read_only_fields = ScopedSerializer.Meta.read_only_fields + ["has_api_key"]

    def get_has_api_key(self, obj):
        return bool(obj.api_key_encrypted)

    def validate(self, attrs):
        base_url = str(attrs.get("api_base_url", getattr(self.instance, "api_base_url", ""))).rstrip("/")
        parsed = urlparse(base_url)
        if parsed.scheme not in {"https", "http"} or not parsed.netloc:
            raise serializers.ValidationError({"api_base_url": "API 地址必须是有效的 HTTP(S) 地址。"})
        if parsed.netloc.lower() == "api.deepseek.com" and parsed.path.rstrip("/") == "/anthropic":
            raise serializers.ValidationError({
                "api_base_url": "当前系统使用 OpenAI Chat Completions；DeepSeek 请填写 https://api.deepseek.com，不要填写 /anthropic。"
            })
        model_name = str(attrs.get("model_name", getattr(self.instance, "model_name", ""))).strip()
        if parsed.netloc.lower() == "api.deepseek.com" and model_name == "deepseek":
            raise serializers.ValidationError({
                "model_name": "DeepSeek 模型请填写 deepseek-v4-flash 或 deepseek-v4-pro。"
            })
        parameters = attrs.get("default_parameters", getattr(self.instance, "default_parameters", {})) or {}
        if not isinstance(parameters, dict):
            raise serializers.ValidationError({"default_parameters": "请求参数必须是 JSON 对象。"})
        reserved = {"model", "messages", "api_key", "authorization"}.intersection(
            {str(key).lower() for key in parameters}
        )
        if reserved:
            raise serializers.ValidationError({
                "default_parameters": "请求参数不能覆盖系统管理的字段：" + "、".join(sorted(reserved))
            })
        return attrs

    def create(self, validated_data):
        api_key = validated_data.pop("api_key", "")
        if not api_key:
            raise serializers.ValidationError({"api_key": "首次保存必须提供 API Key"})
        try:
            validated_data["api_key_encrypted"] = encrypt_secret(api_key)
        except ImproperlyConfigured as exc:
            raise serializers.ValidationError({"api_key": str(exc)}) from exc
        return super().create(validated_data)

    def update(self, instance, validated_data):
        api_key = validated_data.pop("api_key", None)
        if api_key is not None:
            try:
                validated_data["api_key_encrypted"] = encrypt_secret(api_key)
            except ImproperlyConfigured as exc:
                raise serializers.ValidationError({"api_key": str(exc)}) from exc
        return super().update(instance, validated_data)


class AIInvocationLogSerializer(ScopedSerializer):
    class Meta(ScopedSerializer.Meta):
        model = AIInvocationLog
        fields = "__all__"
        read_only_fields = ScopedSerializer.Meta.read_only_fields


class AIRecommendationSerializer(ScopedSerializer):
    class Meta(ScopedSerializer.Meta):
        model = AIRecommendation
        fields = "__all__"
        read_only_fields = ScopedSerializer.Meta.read_only_fields + ["status", "confirmed_by", "confirmed_at", "rejection_reason"]


class AIRecommendationInputSerializer(serializers.Serializer):
    provider = serializers.PrimaryKeyRelatedField(queryset=AIProviderConfig.objects.all())
    kind = serializers.ChoiceField(choices=AIRecommendation.Kind.choices)
    input_data = serializers.JSONField()

    def validate(self, attrs):
        organization = _context_organization(self)
        if organization is not None and attrs["provider"].organization_id != organization.id:
            raise serializers.ValidationError({"provider": "大模型配置不属于当前组织"})
        return attrs


class AIRecommendationConfirmationSerializer(serializers.Serializer):
    reason = serializers.CharField(max_length=240, required=False, allow_blank=True, default="")


class SalesOrderLineSerializer(serializers.ModelSerializer):
    class Meta:
        model = SalesOrderLine
        fields = ["id", "sku", "external_sku_code", "external_listing_id", "quantity", "quantity_reserved", "quantity_shipped", "unit_price", "created_at", "updated_at"]
        read_only_fields = ["id", "quantity_reserved", "quantity_shipped", "created_at", "updated_at"]
        extra_kwargs = {"sku": {"required": False, "allow_null": True}}


class SalesOrderSerializer(OrganizationValidationMixin, ScopedSerializer):
    lines = SalesOrderLineSerializer(many=True, required=False)

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        organization = self.get_organization()
        if organization is not None:
            self.fields["warehouse"].queryset = Warehouse.objects.filter(
                organization=organization, active=True
            )
            self.fields["lines"].child.fields["sku"].queryset = SKU.objects.filter(
                organization=organization, active=True, product__status=Product.Status.ACTIVE
            )

    def validate(self, attrs):
        if "status" in getattr(self, "initial_data", {}):
            raise serializers.ValidationError({"status": "请使用确认、锁库、拣货、复核、出库或取消动作修改订单状态"})
        self.require_same_organization(attrs.get("warehouse", getattr(self.instance, "warehouse", None)), "warehouse")
        lines = attrs.get("lines")
        if self.instance is not None and lines is not None:
            raise serializers.ValidationError({"lines": "订单明细创建后不可直接覆盖，请使用专用业务动作"})
        if self.instance is not None and self.instance.status != SalesOrder.Status.DRAFT:
            frozen = {"warehouse", "number", "external_ref"}.intersection(attrs)
            if frozen:
                raise serializers.ValidationError("订单确认后，仓库、单号和外部单号不可修改")
        seen = set()
        for line in lines or []:
            sku = line.get("sku")
            if sku is None:
                if not str(line.get("external_sku_code", "")).strip():
                    raise serializers.ValidationError({"lines": "未映射订单行必须保留外部 SKU 编码"})
                continue
            self.require_same_organization(sku, "lines")
            if not sku.active or sku.product.status != Product.Status.ACTIVE:
                raise serializers.ValidationError({"lines": "订单只能选择已启用商品的有效 SKU"})
            if sku.pk in seen:
                raise serializers.ValidationError({"lines": "同一 SKU 只能出现一次"})
            seen.add(sku.pk)
        return attrs

    class Meta(ScopedSerializer.Meta):
        model = SalesOrder
        fields = "__all__"
        read_only_fields = ScopedSerializer.Meta.read_only_fields + ["status"]
        extra_kwargs = {
            "number": {"required": False, "allow_blank": True},
            "warehouse": {"required": False, "allow_null": True},
            "external_ref": {"required": False, "allow_blank": True},
            "customer": {"required": False},
            "notes": {"required": False, "allow_blank": True},
        }

    @transaction.atomic
    def create(self, validated_data):
        lines = validated_data.pop("lines", [])
        organization = validated_data["organization"]
        if not str(validated_data.get("number", "")).strip():
            validated_data["number"] = f"SO-DRAFT-{uuid.uuid4().hex[:10].upper()}"
        order = SalesOrder.objects.create(**validated_data)
        for line in lines:
            SalesOrderLine.objects.create(order=order, **line)
        return order


class AllocateInputSerializer(serializers.Serializer):
    idempotency_key = serializers.CharField(max_length=120)


class OrderWarehouseInputSerializer(OrganizationValidationMixin, serializers.Serializer):
    warehouse = serializers.PrimaryKeyRelatedField(queryset=Warehouse.objects.all())
    idempotency_key = serializers.CharField(max_length=120)

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        organization = self.get_organization()
        if organization is not None:
            self.fields["warehouse"].queryset = Warehouse.objects.filter(
                organization=organization, active=True
            )


class ConfirmAndShipInputSerializer(serializers.Serializer):
    idempotency_key = serializers.CharField(max_length=120)
    number = serializers.CharField(max_length=60, required=False, allow_blank=True)
    tracking_number = serializers.CharField(max_length=100, required=False, allow_blank=True)


class ShipInputSerializer(serializers.Serializer):
    number = serializers.CharField(max_length=60)
    tracking_number = serializers.CharField(max_length=100, required=False, allow_blank=True)
    idempotency_key = serializers.CharField(max_length=120)


class ShipmentLineSerializer(serializers.ModelSerializer):
    class Meta:
        model = ShipmentLine
        fields = "__all__"


class ShipmentSerializer(ScopedSerializer):
    lines = ShipmentLineSerializer(many=True, read_only=True)

    class Meta(ScopedSerializer.Meta):
        model = Shipment
        fields = "__all__"


class ReturnLineSerializer(serializers.ModelSerializer):
    class Meta:
        model = ReturnLine
        fields = "__all__"
        read_only_fields = ["id", "return_order", "quantity_received", "created_at", "updated_at"]


class ReturnReceiptLineSerializer(serializers.ModelSerializer):
    class Meta:
        model = ReturnReceiptLine
        fields = "__all__"
        read_only_fields = [field.name for field in ReturnReceiptLine._meta.fields]


class ReturnReceiptSerializer(serializers.ModelSerializer):
    lines = ReturnReceiptLineSerializer(many=True, read_only=True)

    class Meta:
        model = ReturnReceipt
        fields = "__all__"
        read_only_fields = [field.name for field in ReturnReceipt._meta.fields]


class ReturnOrderSerializer(OrganizationValidationMixin, ScopedSerializer):
    lines = ReturnLineSerializer(many=True)
    receipts = ReturnReceiptSerializer(many=True, read_only=True)

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self.scope_relation("original_order", SalesOrder)
        self.scope_relation("warehouse", Warehouse)
        organization = self.get_organization()
        if organization is not None:
            self.fields["lines"].child.fields["sku"].queryset = SKU.objects.filter(organization=organization)

    def validate(self, attrs):
        if "status" in getattr(self, "initial_data", {}):
            raise serializers.ValidationError({"status": "退货状态只能由收货动作推进"})
        original_order = attrs.get("original_order", getattr(self.instance, "original_order", None))
        warehouse = attrs.get("warehouse", getattr(self.instance, "warehouse", None))
        self.require_same_organization(original_order, "original_order")
        self.require_same_organization(warehouse, "warehouse")
        lines = attrs.get("lines")
        if self.instance is not None and lines is not None:
            raise serializers.ValidationError({"lines": "退货明细创建后不可直接覆盖"})
        if self.instance is not None and {"original_order", "warehouse", "number"}.intersection(attrs):
            raise serializers.ValidationError("退货单创建后，原订单、仓库和单号不可修改")
        if self.instance is None:
            if original_order is None:
                raise serializers.ValidationError({"original_order": "当前版本只允许按已出库订单创建退货"})
            if original_order.status != SalesOrder.Status.SHIPPED:
                raise serializers.ValidationError({"original_order": "只有已出库订单可以退货"})
            if warehouse is None or warehouse.pk != original_order.warehouse_id:
                raise serializers.ValidationError({"warehouse": "退货仓库必须与原订单出库仓一致"})
            if not lines:
                raise serializers.ValidationError({"lines": "退货单至少需要一条明细"})

            proposed = {}
            for line in lines:
                sku = line["sku"]
                self.require_same_organization(sku, "lines")
                if line["quantity_expected"] <= 0:
                    raise serializers.ValidationError({"lines": "预计退货数量必须大于 0"})
                proposed[sku.pk] = proposed.get(sku.pk, 0) + line["quantity_expected"]

            for sku_id, quantity in proposed.items():
                shipped = sum(
                    (line.quantity_shipped for line in original_order.lines.filter(sku_id=sku_id)),
                    0,
                )
                already_requested = sum(
                    (
                        line.quantity_expected
                        for line in ReturnLine.objects.filter(
                            return_order__original_order=original_order,
                            sku_id=sku_id,
                        ).exclude(return_order__status=ReturnOrder.Status.REJECTED)
                    ),
                    0,
                )
                if already_requested + quantity > shipped:
                    raise serializers.ValidationError({"lines": "累计退货数量不能超过原订单已出库数量"})
        return attrs

    class Meta(ScopedSerializer.Meta):
        model = ReturnOrder
        fields = "__all__"
        read_only_fields = ScopedSerializer.Meta.read_only_fields + ["status", "received_at"]

    @transaction.atomic
    def create(self, validated_data):
        lines = validated_data.pop("lines")
        return_order = ReturnOrder.objects.create(**validated_data)
        for line in lines:
            ReturnLine.objects.create(return_order=return_order, **line)
        return return_order


class ReturnReceiveLineInputSerializer(serializers.Serializer):
    return_line = serializers.PrimaryKeyRelatedField(queryset=ReturnLine.objects.all())
    quantity = serializers.DecimalField(max_digits=14, decimal_places=3)


class ReturnReceiveInputSerializer(OrganizationValidationMixin, serializers.Serializer):
    idempotency_key = serializers.CharField(max_length=120)
    lines = ReturnReceiveLineInputSerializer(many=True)

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        organization = self.get_organization()
        if organization is not None:
            self.fields["lines"].child.fields["return_line"].queryset = ReturnLine.objects.filter(
                return_order__organization=organization
            )

    def validate_lines(self, lines):
        if not lines:
            raise serializers.ValidationError("至少需要一条退货收货明细")
        if any(line["quantity"] <= 0 for line in lines):
            raise serializers.ValidationError("退货收货数量必须大于 0")
        return lines


class CompetitorProductSerializer(OrganizationValidationMixin, ScopedSerializer):
    # Use a CharField rather than DRF URLField so an internal media URL such as
    # http://testserver/api/media-assets/<id>/content/ is accepted in every environment.
    image_url = serializers.CharField(required=False, allow_blank=True, max_length=4096)
    seller_rating = serializers.DecimalField(max_digits=4, decimal_places=2, min_value=0, max_value=5, required=False, allow_null=True, write_only=True)
    seller_is_star = serializers.BooleanField(required=False, write_only=True)
    seller_type = serializers.ChoiceField(choices=("brand", "normal"), required=False, write_only=True)
    seller_group_data = serializers.SerializerMethodField(read_only=True)

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self.scope_relation("linked_product", Product)

    def validate(self, attrs):
        self.require_same_organization(
            attrs.get("linked_product", getattr(self.instance, "linked_product", None)),
            "linked_product",
        )
        if self.instance is None and not str(attrs.get("name", "")).strip():
            attrs["name"] = "待完善竞品"
        if self.instance is None and not str(attrs.get("url", "")).strip():
            raise serializers.ValidationError({"url": "商品链接必填"})
        return attrs

    def get_seller_group_data(self, obj):
        group = obj.seller_group
        if group is None:
            return None
        return {"id": str(group.pk), "name": group.display_name, "rating": group.rating, "is_star": group.is_star, "seller_type": group.seller_type}

    def _save_group(self, validated_data, instance=None):
        seller = str(validated_data.get("seller", getattr(instance, "seller", ""))).strip()
        group_values = {
            "rating": validated_data.pop("seller_rating", serializers.empty),
            "is_star": validated_data.pop("seller_is_star", serializers.empty),
            "seller_type": validated_data.pop("seller_type", serializers.empty),
        }
        if not seller:
            validated_data["seller_group"] = None
            return None, False
        organization = validated_data.get("organization", getattr(instance, "organization", None)) or _context_organization(self)
        normalized = " ".join(seller.casefold().split())
        group, _ = CompetitorSellerGroup.objects.get_or_create(
            organization=organization, normalized_name=normalized, defaults={"display_name": seller}
        )
        changed = False
        tracked_changed = False
        if group.display_name != seller:
            group.display_name = seller
            changed = True
        for field, value in group_values.items():
            if value is not serializers.empty and getattr(group, field) != value:
                setattr(group, field, value)
                changed = True
                tracked_changed = True
        if changed:
            group.save()
        if tracked_changed:
            signature = f"{group.rating}|{group.is_star}|{group.seller_type}"
            import hashlib
            value_hash = hashlib.sha256(signature.encode()).hexdigest()
            CompetitorSellerSnapshot.objects.get_or_create(
                seller_group=group, value_hash=value_hash,
                defaults={"rating": group.rating, "is_star": group.is_star, "seller_type": group.seller_type},
            )
        validated_data["seller_group"] = group
        return group, changed

    @transaction.atomic
    def create(self, validated_data):
        self._save_group(validated_data)
        instance = super().create(validated_data)
        if instance.shipping_type:
            self._record_shipping_snapshot(instance)
        return instance

    @transaction.atomic
    def update(self, instance, validated_data):
        previous_shipping = instance.shipping_type
        self._save_group(validated_data, instance)
        instance = super().update(instance, validated_data)
        if previous_shipping != instance.shipping_type:
            self._record_shipping_snapshot(instance)
        return instance

    @staticmethod
    def _record_shipping_snapshot(instance):
        import hashlib
        latest = instance.snapshots.order_by("-captured_at").first()
        values = {
            "price": latest.price if latest else None, "sold_count": latest.sold_count if latest else None,
            "rating": latest.rating if latest else None, "review_count": latest.review_count if latest else None,
            "availability": latest.availability if latest else "", "shipping_type": instance.shipping_type,
        }
        signature = "|".join(str(values[field] if values[field] is not None else "") for field in ("price", "sold_count", "rating", "review_count", "availability", "shipping_type"))
        value_hash = hashlib.sha256(signature.encode()).hexdigest()
        CompetitorSnapshot.objects.get_or_create(
            product=instance, value_hash=value_hash,
            defaults={"captured_at": timezone.now(), **values, "raw": {}},
        )

    def validate_image_url(self, value):
        if value and value.lower().startswith("data:"):
            raise serializers.ValidationError("Base64 图片不能直接保存，请先通过上传接口取得正式图片地址")
        parsed = urlparse(value) if value else None
        if value and (parsed.scheme not in {"https", "http"} or not parsed.netloc):
            raise serializers.ValidationError("竞品图片必须使用有效的 HTTP(S) 地址")
        return value

    class Meta(ScopedSerializer.Meta):
        model = CompetitorProduct
        fields = "__all__"
        extra_kwargs = {
            "name": {"required": False, "allow_blank": True},
            "url": {"required": False, "allow_blank": True},
        }


class OwnStoreSerializer(ScopedSerializer):
    def validate(self, attrs):
        organization = _context_organization(self)
        name = attrs.get("name", getattr(self.instance, "name", ""))
        qs = OwnStore.objects.filter(organization=organization, name=name)
        if self.instance is not None:
            qs = qs.exclude(pk=self.instance.pk)
        if qs.exists():
            raise serializers.ValidationError({"name": "同一组织内店铺名称必须唯一"})
        if attrs.get("platform_code") == "other" and not attrs.get("custom_platform_name", getattr(self.instance, "custom_platform_name", "")):
            raise serializers.ValidationError({"custom_platform_name": "Other 平台必须填写自定义名称"})
        from .market_calculator import CURRENCIES
        aliases = {"MY": "MY", "马来西亚": "MY", "Malaysia": "MY", "US": "US", "美国": "US", "USA": "US", "MX": "MX", "墨西哥": "MX", "Mexico": "MX"}
        c = attrs.get("country_code", getattr(self.instance, "country_code", "") if "market" not in attrs else "")
        if not c and "market" in attrs:
            c = aliases.get(attrs["market"].strip(), "")
        if c:
            if c not in CURRENCIES:
                raise serializers.ValidationError({"country_code": "支持MY/US/MX"})
            currency = attrs.get("currency") or CURRENCIES[c]
            if currency != CURRENCIES[c]:
                raise serializers.ValidationError({"currency": "店铺国家与币种不一致"})
            if self.instance and self.instance.store_products.exists() and self.instance.country_code not in ("", c):
                raise serializers.ValidationError("已有售价的店铺不能直接换国，请新建店铺")
            if self.instance and self.instance.store_products.filter(sale_price_myr__isnull=False).exists() and c != "MY":
                raise serializers.ValidationError("已有MYR历史售价的店铺不能改为US/MX，请新建店铺")
            attrs["country_code"], attrs["currency"] = c, currency
        elif attrs.get("currency"):
            raise serializers.ValidationError({"country_code": "先明确店铺国家再设置币种"})
        if "fulfillment_capabilities" in attrs:
            capabilities = attrs["fulfillment_capabilities"]
            if not isinstance(capabilities, list) or any(x not in ["seller_shipping", "platform_label_standard", "platform_collection", "platform_warehouse"] for x in capabilities):
                raise serializers.ValidationError({"fulfillment_capabilities": "履约能力无效"})
            if c == "MX" and "platform_warehouse" in capabilities:
                raise serializers.ValidationError("墨西哥平台仓未核验，不可确认开通")
            request = self.context.get("request")
            if not request or not request.user.is_superuser:
                raise serializers.ValidationError("只有主账号可确认店铺履约资格")
        return attrs

    class Meta(ScopedSerializer.Meta):
        model = OwnStore
        fields = "__all__"


class ReplenishmentRecommendationSerializer(ScopedSerializer):
    class Meta(ScopedSerializer.Meta):
        model = ReplenishmentRecommendation
        fields = "__all__"
        read_only_fields = ScopedSerializer.Meta.read_only_fields + ["organization", "calculated_at", "converted_purchase_quantity"]


class StoreProductSerializer(OrganizationValidationMixin, ScopedSerializer):
    sale_price_myr = serializers.DecimalField(max_digits=14, decimal_places=2, min_value=Decimal('0'), required=False, allow_null=True)
    price_amount = serializers.DecimalField(max_digits=14, decimal_places=2, min_value=Decimal('0'), required=False, allow_null=True)
    commission_override_percent = serializers.DecimalField(max_digits=6, decimal_places=2, min_value=Decimal('0'), max_value=Decimal('100'), required=False, allow_null=True)
    store_name = serializers.CharField(source="store.name", read_only=True)
    external_sku_code = serializers.CharField(required=False, allow_blank=True, default="")
    external_listing_id = serializers.CharField(required=False, allow_blank=True, default="")

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self.scope_relation("store", OwnStore)
        self.scope_relation("sku", SKU)

    def validate(self, attrs):
        self.require_same_organization(attrs.get("store", getattr(self.instance, "store", None)), "store")
        self.require_same_organization(attrs.get("sku", getattr(self.instance, "sku", None)), "sku")
        store = attrs.get("store", getattr(self.instance, "store", None))
        from .market_calculator import CURRENCIES
        c = store.country_code if store else ""
        c = c or (getattr(self.instance, "country", "") if self.instance else "") or "MY"  # Legacy MY endpoint, never inferred for US/MX.
        currency = CURRENCIES.get(c)
        if attrs.get("country", c) != c or attrs.get("currency", currency) != currency:
            raise serializers.ValidationError("售价国家／币种与店铺不一致")
        legacy = attrs.get("sale_price_myr")
        value = attrs.get("price_amount")
        if c != "MY" and legacy is not None:
            raise serializers.ValidationError({"sale_price_myr": "此字段只接受马来西亚MYR售价"})
        if c == "MY":
            if legacy is not None and value is not None and value != legacy:
                raise serializers.ValidationError("MY新旧售价字段不一致")
            value = value if value is not None else legacy
            if value is None and self.instance:
                value = self.instance.price_amount if self.instance.price_amount is not None else self.instance.sale_price_myr
            if value is not None:
                attrs["sale_price_myr"] = value
        else:
            value = value if value is not None else (self.instance.price_amount if self.instance else None)
            attrs["sale_price_myr"] = None
        if value is None:
            raise serializers.ValidationError({"price_amount": "请填写店铺售价，允许明确填0"})
        attrs["country"], attrs["currency"], attrs["price_amount"] = c, currency, value
        return attrs

    class Meta(ScopedSerializer.Meta):
        model = StoreProduct
        fields = "__all__"
        extra_kwargs = {"external_sku_code": {"required": False, "allow_blank": True}, "external_listing_id": {"required": False, "allow_blank": True}}


class CompetitorSnapshotSerializer(OrganizationValidationMixin, serializers.ModelSerializer):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self.scope_relation("product", CompetitorProduct)

    def validate(self, attrs):
        self.require_same_organization(attrs.get("product", getattr(self.instance, "product", None)), "product")
        return attrs

    def create(self, validated_data):
        import hashlib
        signature = "|".join(str(validated_data.get(field, "")) for field in ("price", "sold_count", "rating", "review_count", "availability", "shipping_type"))
        value_hash = hashlib.sha256(signature.encode()).hexdigest()
        product = validated_data["product"]
        existing = CompetitorSnapshot.objects.filter(product=product, value_hash=value_hash).first()
        if existing:
            return existing
        validated_data["value_hash"] = value_hash
        return super().create(validated_data)

    class Meta:
        model = CompetitorSnapshot
        fields = "__all__"
        read_only_fields = ["id", "created_at", "updated_at"]


class QuickSalesSnapshotInputSerializer(OrganizationValidationMixin, serializers.Serializer):
    product = serializers.PrimaryKeyRelatedField(queryset=CompetitorProduct.objects.all())
    sold_count = serializers.IntegerField(min_value=0)
    captured_at = serializers.DateTimeField(required=False)

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        organization = self.get_organization()
        if organization is not None:
            self.fields["product"].queryset = CompetitorProduct.objects.filter(
                organization=organization
            )

    def validate(self, attrs):
        self.require_same_organization(attrs.get("product"), "product")
        return attrs


class AuditLogSerializer(ScopedSerializer):
    class Meta(ScopedSerializer.Meta):
        model = AuditLog
        fields = "__all__"


class LocalImportSerializer(ScopedSerializer):
    class Meta(ScopedSerializer.Meta):
        model = LocalImport
        fields = "__all__"
        read_only_fields = [field.name for field in LocalImport._meta.fields]
