import uuid
from decimal import Decimal

from django.conf import settings
from django.core.exceptions import ValidationError
from django.db import models
from django.db.models import F, Q


class TimeStampedModel(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        abstract = True


class AppendOnlyQuerySet(models.QuerySet):
    def update(self, **kwargs):
        raise ValidationError("追加记录不可批量修改")

    def delete(self):
        raise ValidationError("追加记录不可批量删除")

    def bulk_update(self, objs, fields, batch_size=None):
        raise ValidationError("追加记录不可批量修改")


AppendOnlyManager = models.Manager.from_queryset(AppendOnlyQuerySet)


class Organization(TimeStampedModel):
    name = models.CharField("组织名称", max_length=120)
    slug = models.SlugField("组织标识", max_length=80, unique=True)
    active = models.BooleanField("启用", default=True)

    class Meta:
        verbose_name = "组织"
        verbose_name_plural = "组织"

    def __str__(self):
        return self.name


class Membership(TimeStampedModel):
    class Role(models.TextChoices):
        ADMIN = "admin", "管理员"
        MANAGER = "manager", "经理"
        BUYER = "buyer", "采购"
        WAREHOUSE = "warehouse", "仓库"
        VIEWER = "viewer", "只读"

    organization = models.ForeignKey(Organization, on_delete=models.CASCADE, related_name="memberships", verbose_name="所属组织")
    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="erp_memberships", verbose_name="用户")
    role = models.CharField("角色", max_length=20, choices=Role.choices, default=Role.VIEWER)
    display_name = models.CharField("成员名称", max_length=80, blank=True)
    permissions = models.JSONField("权限清单", default=list, blank=True)
    authorized_warehouses = models.ManyToManyField(
        "Warehouse",
        blank=True,
        related_name="authorized_memberships",
        verbose_name="可访问仓库",
    )
    active = models.BooleanField("启用", default=True)

    class Meta:
        verbose_name = "成员关系"
        verbose_name_plural = "成员关系"
        constraints = [models.UniqueConstraint(fields=["organization", "user"], name="uniq_org_user"),
                       models.CheckConstraint(condition=Q(employment_status="employed") | Q(active=False), name="departed_membership_disabled")]

    employment_status = models.CharField(max_length=12, choices=[("employed", "在职"), ("departed", "已离职")], default="employed")
    departed_at = models.DateTimeField(null=True, blank=True)
    departure_date = models.DateField(null=True, blank=True)
    departure_reason = models.CharField(max_length=500, blank=True)
    departed_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="+")
    restored_at = models.DateTimeField(null=True, blank=True)
    restored_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="+")
    revision = models.PositiveBigIntegerField(default=1)


class AccountSecurityState(models.Model):
    user = models.OneToOneField(settings.AUTH_USER_MODEL, primary_key=True, on_delete=models.CASCADE, related_name="account_security")
    auth_version = models.PositiveBigIntegerField(default=0)
    requires_password_reset = models.BooleanField(default=False)
    updated_at = models.DateTimeField(auto_now=True)


class AccountLifecycleRequest(TimeStampedModel):
    organization = models.ForeignKey(Organization, on_delete=models.PROTECT)
    actor = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT)
    operation = models.CharField(max_length=12)
    key = models.CharField(max_length=100)
    payload_hash = models.CharField(max_length=64)
    response = models.JSONField()

    class Meta:
        constraints = [models.UniqueConstraint(fields=["organization", "actor", "operation", "key"], name="account_lifecycle_idempotency")]


class OwnerEmailChallenge(TimeStampedModel):
    class Purpose(models.TextChoices):
        LOGIN = "login", "登录验证"
        PASSWORD_CHANGE = "password_change", "修改密码"
        PASSWORD_RESET = "password_reset", "找回密码"

    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="owner_email_challenges")
    purpose = models.CharField(max_length=32, choices=Purpose.choices)
    code_hash = models.CharField(max_length=128)
    expires_at = models.DateTimeField()
    consumed_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        ordering = ["-created_at"]
        verbose_name = "主账号邮箱验证码"
        verbose_name_plural = "主账号邮箱验证码"


class OrganizationSyncState(models.Model):
    """A lightweight revision counter used by browser clients for near-real-time refresh."""

    organization = models.OneToOneField(
        Organization,
        on_delete=models.CASCADE,
        related_name="sync_state",
        verbose_name="所属组织",
    )
    revision = models.PositiveBigIntegerField("数据版本", default=1)
    updated_at = models.DateTimeField("更新时间", auto_now=True)

    class Meta:
        verbose_name = "数据同步状态"
        verbose_name_plural = "数据同步状态"


class OrganizationScopedModel(TimeStampedModel):
    organization = models.ForeignKey(Organization, on_delete=models.PROTECT)

    class Meta:
        abstract = True


class Warehouse(OrganizationScopedModel):
    default_lead_time_days = models.PositiveIntegerField(null=True, blank=True)
    default_coverage_days = models.PositiveIntegerField(null=True, blank=True)
    class Type(models.TextChoices):
        OVERSEAS = "overseas", "海外仓"
        FORWARDER = "forwarder", "货代仓"
        SCHOOL = "school", "学校仓"
        DOMESTIC = "domestic", "国内仓"
        OTHER = "other", "其他"

    code = models.CharField("仓库编码", max_length=40)
    name = models.CharField("仓库名称", max_length=120)
    warehouse_type = models.CharField("仓库类型", max_length=20, choices=Type.choices, default=Type.OTHER)
    country = models.CharField("国家/地区代码", max_length=2, default="CN")
    address = models.JSONField("地址", default=dict, blank=True)
    timezone = models.CharField("时区", max_length=64, default="Asia/Shanghai")
    contact = models.JSONField("联系方式", default=dict, blank=True)
    can_receive = models.BooleanField("允许收货", default=True)
    can_ship = models.BooleanField("允许发货", default=True)
    active = models.BooleanField("启用", default=True)

    class Meta:
        verbose_name = "仓库"
        verbose_name_plural = "仓库"
        constraints = [models.UniqueConstraint(fields=["organization", "code"], name="uniq_org_warehouse_code")]

    def __str__(self):
        return f"{self.code} · {self.name}"


class Product(OrganizationScopedModel):
    class Status(models.TextChoices):
        DRAFT = "draft", "草稿"
        ACTIVE = "active", "启用"
        INACTIVE = "inactive", "停用"

    name = models.CharField("商品名称", max_length=200)
    description = models.TextField("商品描述", blank=True)
    seller = models.CharField("店铺/卖家", max_length=160, blank=True)
    market = models.CharField("销售市场", max_length=8, blank=True)
    sales_currency = models.CharField("销售币种", max_length=3, default="CNY")
    monitoring_enabled = models.BooleanField("启用监控", default=False)
    source_url = models.URLField("来源链接", blank=True)
    purchase_url = models.URLField("采购链接", blank=True)
    default_supplier = models.ForeignKey(
        "Supplier", null=True, blank=True, on_delete=models.SET_NULL, related_name="default_products", verbose_name="默认供应商"
    )
    status = models.CharField("状态", max_length=16, choices=Status.choices, default=Status.DRAFT)

    class Meta:
        verbose_name = "商品"
        verbose_name_plural = "商品"

    def __str__(self):
        return self.name


class SKU(OrganizationScopedModel):
    product = models.ForeignKey(Product, on_delete=models.PROTECT, related_name="skus", verbose_name="商品")
    code = models.CharField("库存单位编码（SKU）", max_length=80, unique=True)
    barcode = models.CharField("条形码", max_length=80, blank=True)
    cost = models.DecimalField("成本", max_digits=14, decimal_places=4, default=Decimal("0"))
    currency = models.CharField("成本币种", max_length=3, default="CNY")
    safety_stock = models.DecimalField("安全库存", max_digits=14, decimal_places=3, default=Decimal("0"))
    attributes = models.JSONField("规格属性", default=dict, blank=True)
    active = models.BooleanField("启用", default=True)
    category_code = models.CharField(max_length=160, null=True, blank=True)
    packed_weight_g = models.DecimalField(max_digits=10, decimal_places=2, null=True, blank=True)
    purchase_cost_cny = models.DecimalField(max_digits=14, decimal_places=2, null=True, blank=True)
    default_creator_commission_percent = models.DecimalField(max_digits=6, decimal_places=2, null=True, blank=True)
    image_url = models.URLField(max_length=4096, blank=True)

    class Meta:
        verbose_name = "库存单位（SKU）"
        verbose_name_plural = "库存单位（SKU）"
        constraints = [
            models.UniqueConstraint(fields=["organization", "barcode"], condition=~Q(barcode=""), name="uniq_org_sku_barcode"),
            models.CheckConstraint(condition=Q(cost__gte=0), name="sku_cost_nonnegative"),
            models.CheckConstraint(condition=Q(safety_stock__gte=0), name="sku_safety_nonnegative"),
        ]

    def __str__(self):
        return self.code


class OwnStore(OrganizationScopedModel):
    country_code = models.CharField(max_length=2, blank=True)
    currency = models.CharField(max_length=3, blank=True)
    seller_program = models.CharField(max_length=40, blank=True)
    fulfillment_capabilities = models.JSONField(default=list, blank=True)
    name = models.CharField(max_length=160)
    platform_code = models.CharField(max_length=40, default="tiktok_shop")
    custom_platform_name = models.CharField(max_length=120, blank=True)
    platform = models.CharField(max_length=80, default="TikTok Shop")
    market = models.CharField(max_length=80, blank=True, default="")
    is_active = models.BooleanField(default=True)

    class Meta:
        ordering = ["name", "id"]
        constraints = [models.UniqueConstraint(fields=["organization", "name"], name="uniq_org_own_store_name")]


class StoreProduct(OrganizationScopedModel):
    external_sku_code = models.CharField(max_length=160, blank=True)
    external_listing_id = models.CharField(max_length=200, blank=True)
    store = models.ForeignKey(OwnStore, on_delete=models.PROTECT, related_name="store_products")
    sku = models.ForeignKey(SKU, on_delete=models.PROTECT, related_name="store_products")
    sale_price_myr = models.DecimalField(max_digits=14, decimal_places=2, null=True, blank=True)
    price_amount = models.DecimalField(max_digits=14, decimal_places=2, null=True, blank=True)
    currency = models.CharField(max_length=3, blank=True)
    country = models.CharField(max_length=2, blank=True)
    product_url = models.URLField(max_length=2000, blank=True)
    commission_override_percent = models.DecimalField(max_digits=6, decimal_places=2, null=True, blank=True)
    include_in_list_calculation = models.BooleanField(default=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["store", "sku"], name="uniq_store_sku_product"),
            models.UniqueConstraint(fields=["store", "external_sku_code"], condition=~Q(external_sku_code=""), name="uniq_store_external_sku"),
            models.CheckConstraint(condition=Q(sale_price_myr__gte=0), name="store_product_price_nonnegative"),
        ]


class ProductImage(TimeStampedModel):
    product = models.ForeignKey(Product, on_delete=models.CASCADE, related_name="images")
    # Besides externally hosted HTTPS URLs, team members can upload a compressed
    # image from their computer.  The client stores that image as a data URL so it
    # is available to every logged-in member without depending on a browser cache.
    url = models.TextField(max_length=560000)
    alt = models.CharField(max_length=200, blank=True)
    position = models.PositiveSmallIntegerField(default=0)

    class Meta:
        ordering = ["position", "created_at"]
        constraints = [models.UniqueConstraint(fields=["product", "position"], name="uniq_product_image_position")]


class UploadedMediaAsset(OrganizationScopedModel):
    """Image stored by the configured Django storage backend (local media or OSS)."""

    file = models.FileField(upload_to="organization-images/%Y/%m/%d")
    original_name = models.CharField(max_length=255, blank=True)
    content_type = models.CharField(max_length=100, blank=True)
    size = models.PositiveIntegerField(default=0)
    sha256 = models.CharField(max_length=64, blank=True, db_index=True)

    class Meta:
        indexes = [models.Index(fields=["organization", "created_at"])]

    def __str__(self):
        return self.original_name or self.file.name


class Supplier(OrganizationScopedModel):
    code = models.CharField("供应商编码", max_length=40)
    name = models.CharField("供应商名称", max_length=160)
    contact = models.JSONField("联系方式", default=dict, blank=True)
    active = models.BooleanField("启用", default=True)

    class Meta:
        verbose_name = "供应商"
        verbose_name_plural = "供应商"
        constraints = [models.UniqueConstraint(fields=["organization", "code"], name="uniq_org_supplier_code")]


class PurchaseOrder(OrganizationScopedModel):
    class Status(models.TextChoices):
        DRAFT = "draft", "草稿"
        SUBMITTED = "submitted", "已下单"
        PARTIAL = "partial", "部分收货"
        RECEIVED = "received", "已收货"
        CANCELLED = "cancelled", "已取消"

    number = models.CharField(max_length=60)
    supplier = models.ForeignKey(Supplier, on_delete=models.PROTECT, related_name="purchase_orders")
    warehouse = models.ForeignKey(Warehouse, on_delete=models.PROTECT, related_name="purchase_orders")
    purchaser = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="erp_purchase_orders",
        verbose_name="采购人",
    )
    status = models.CharField(max_length=16, choices=Status.choices, default=Status.DRAFT)
    currency = models.CharField(max_length=3, default="CNY")
    extra_cost = models.DecimalField(max_digits=14, decimal_places=4, default=Decimal("0"))
    ordered_at = models.DateTimeField(null=True, blank=True)
    expected_at = models.DateTimeField(null=True, blank=True)
    notes = models.TextField(blank=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["organization", "number"], name="uniq_org_po_number"),
            models.CheckConstraint(condition=Q(extra_cost__gte=0), name="po_extra_cost_nonnegative"),
        ]


class PurchaseOrderLine(TimeStampedModel):
    purchase_order = models.ForeignKey(PurchaseOrder, on_delete=models.CASCADE, related_name="lines")
    sku = models.ForeignKey(SKU, on_delete=models.PROTECT, related_name="purchase_lines")
    quantity_ordered = models.DecimalField(max_digits=14, decimal_places=3)
    quantity_received = models.DecimalField(max_digits=14, decimal_places=3, default=Decimal("0"))
    quantity_unshipped_closed = models.DecimalField(max_digits=14, decimal_places=3, default=Decimal("0"))
    unit_cost = models.DecimalField(max_digits=14, decimal_places=4)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["purchase_order", "sku"], name="uniq_po_sku"),
            models.CheckConstraint(condition=Q(quantity_ordered__gt=0), name="po_line_qty_positive"),
            models.CheckConstraint(condition=Q(quantity_received__gte=0), name="po_received_nonnegative"),
            models.CheckConstraint(
                condition=Q(quantity_received__lte=F("quantity_ordered")),
                name="po_received_lte_ordered",
            ),
            models.CheckConstraint(condition=Q(unit_cost__gte=0), name="po_cost_nonnegative"),
        ]


class PurchaseShipment(TimeStampedModel):
    """A manually entered tracking package for a purchase order.

    Logistics providers and tracking status are deliberately not inferred: the
    operator only records the tracking number, which is free and reliable for
    split-shipment receiving.
    """

    purchase_order = models.ForeignKey(PurchaseOrder, on_delete=models.CASCADE, related_name="shipments")
    tracking_number = models.CharField(max_length=120, blank=True)
    domestic_tracking_number = models.CharField(max_length=120, blank=True, default="", db_default="")
    international_tracking_number = models.CharField(max_length=120, blank=True, default="", db_default="", db_index=True)
    confirmed_at = models.DateTimeField(null=True, blank=True)
    confirmed_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="confirmed_purchase_shipments")
    closed_at = models.DateTimeField(null=True, blank=True)
    closed_reason = models.CharField(max_length=240, blank=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(
                fields=["purchase_order", "tracking_number"],
                name="uniq_purchase_tracking_number",
                condition=~models.Q(tracking_number=""),
            )
        ]
        ordering = ["created_at", "id"]


class PurchaseShipmentLine(TimeStampedModel):
    purchase_shipment = models.ForeignKey(PurchaseShipment, on_delete=models.CASCADE, related_name="lines")
    purchase_line = models.ForeignKey(PurchaseOrderLine, on_delete=models.PROTECT, related_name="shipment_lines")
    quantity_shipped = models.DecimalField(max_digits=14, decimal_places=3)
    quantity_exception_closed = models.DecimalField(max_digits=14, decimal_places=3, default=Decimal("0"))

    class Meta:
        constraints = [
            models.UniqueConstraint(
                fields=["purchase_shipment", "purchase_line"],
                name="uniq_purchase_shipment_line",
            ),
            models.CheckConstraint(condition=Q(quantity_shipped__gt=0), name="purchase_shipment_qty_positive"),
        ]


class Receipt(OrganizationScopedModel):
    class Status(models.TextChoices):
        DRAFT = "draft", "待收货"
        COMPLETED = "completed", "已收货"

    number = models.CharField(max_length=60)
    purchase_order = models.ForeignKey(PurchaseOrder, on_delete=models.PROTECT, related_name="receipts")
    purchase_shipment = models.ForeignKey(
        PurchaseShipment,
        null=True,
        blank=True,
        on_delete=models.PROTECT,
        related_name="receipts",
    )
    warehouse = models.ForeignKey(Warehouse, on_delete=models.PROTECT, related_name="receipts")
    status = models.CharField(max_length=16, choices=Status.choices, default=Status.DRAFT)
    idempotency_key = models.CharField(max_length=120)
    received_at = models.DateTimeField(null=True, blank=True)
    received_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["organization", "number"], name="uniq_org_receipt_number"),
            models.UniqueConstraint(fields=["organization", "idempotency_key"], name="uniq_org_receipt_idem"),
        ]


class ReceiptLine(TimeStampedModel):
    receipt = models.ForeignKey(Receipt, on_delete=models.PROTECT, related_name="lines")
    purchase_line = models.ForeignKey(PurchaseOrderLine, null=True, blank=True, on_delete=models.PROTECT)
    sku = models.ForeignKey(SKU, on_delete=models.PROTECT, related_name="receipt_lines")
    quantity = models.DecimalField(max_digits=14, decimal_places=3)
    unit_cost = models.DecimalField(max_digits=14, decimal_places=4)

    class Meta:
        constraints = [
            models.CheckConstraint(condition=Q(quantity__gt=0), name="receipt_qty_positive"),
            models.CheckConstraint(condition=Q(unit_cost__gte=0), name="receipt_cost_nonnegative"),
        ]


class StockBalance(OrganizationScopedModel):
    warehouse = models.ForeignKey(Warehouse, on_delete=models.PROTECT, related_name="stock_balances")
    sku = models.ForeignKey(SKU, on_delete=models.PROTECT, related_name="stock_balances")
    on_hand = models.DecimalField(max_digits=14, decimal_places=3, default=Decimal("0"))
    reserved = models.DecimalField(max_digits=14, decimal_places=3, default=Decimal("0"))
    purchased_pending_shipment = models.DecimalField(max_digits=14, decimal_places=3, default=Decimal("0"))
    in_transit = models.DecimalField(max_digits=14, decimal_places=3, default=Decimal("0"))
    listed = models.BooleanField(default=True, db_default=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["organization", "warehouse", "sku"], name="uniq_stock_balance"),
            models.CheckConstraint(condition=Q(on_hand__gte=0), name="stock_on_hand_nonnegative"),
            models.CheckConstraint(condition=Q(reserved__gte=0), name="stock_reserved_nonnegative"),
            models.CheckConstraint(condition=Q(reserved__lte=F("on_hand")), name="stock_reserved_lte_on_hand"),
        ]

    @property
    def available(self):
        return self.on_hand - self.reserved


class ForwarderParcelStock(TimeStampedModel):
    balance = models.ForeignKey(StockBalance, on_delete=models.CASCADE, related_name="forwarder_parcels")
    shipment = models.ForeignKey(PurchaseShipment, on_delete=models.PROTECT, related_name="forwarder_stock")
    received = models.DecimalField(max_digits=14, decimal_places=3)
    remaining = models.DecimalField(max_digits=14, decimal_places=3)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["balance", "shipment"], name="uniq_forwarder_parcel_balance"),
            models.CheckConstraint(condition=Q(remaining__gte=0, received__gte=F("remaining")), name="forwarder_parcel_stock_valid"),
        ]


class ForwarderManualStock(TimeStampedModel):
    balance = models.ForeignKey(StockBalance, on_delete=models.CASCADE, related_name="manual_forwarder_parcels")
    tracking = models.CharField(max_length=120)
    received = models.DecimalField(max_digits=14, decimal_places=3)
    remaining = models.DecimalField(max_digits=14, decimal_places=3)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["balance", "tracking"], name="uniq_forwarder_manual_tracking"),
            models.CheckConstraint(condition=Q(remaining__gte=0, received__gte=F("remaining")), name="forwarder_manual_stock_valid"),
        ]


class ReplenishmentPolicy(OrganizationScopedModel):
    warehouse = models.ForeignKey(
        Warehouse, on_delete=models.PROTECT, related_name="replenishment_policies", verbose_name="仓库"
    )
    sku = models.ForeignKey(
        SKU, on_delete=models.PROTECT, related_name="replenishment_policies", verbose_name="库存单位（SKU）"
    )
    lead_time_override = models.PositiveIntegerField("补货提前期（天）", null=True, blank=True)
    replenishment_enabled = models.BooleanField(default=True)
    coverage_days = models.PositiveIntegerField(null=True, blank=True)
    review_cycle_days = models.PositiveIntegerField("复核周期（天）", default=7)
    target_days = models.PositiveIntegerField("目标覆盖天数", default=30)
    min_order_qty = models.DecimalField(
        "最小订购量", max_digits=14, decimal_places=3, default=Decimal("1")
    )
    pack_size = models.DecimalField("整箱数量", max_digits=14, decimal_places=3, default=Decimal("1"))
    safety_stock_override = models.DecimalField(
        "安全库存覆盖值", max_digits=14, decimal_places=3, null=True, blank=True
    )

    class Meta:
        verbose_name = "补货策略"
        verbose_name_plural = "补货策略"
        constraints = [
            models.UniqueConstraint(
                fields=["organization", "warehouse", "sku"],
                name="uniq_replenishment_policy",
            ),
            models.CheckConstraint(
                condition=Q(review_cycle_days__gt=0), name="replenishment_review_positive"
            ),
            models.CheckConstraint(
                condition=Q(target_days__gt=0), name="replenishment_target_positive"
            ),
            models.CheckConstraint(
                condition=Q(min_order_qty__gt=0), name="replenishment_moq_positive"
            ),
            models.CheckConstraint(
                condition=Q(pack_size__gt=0), name="replenishment_pack_positive"
            ),
            models.CheckConstraint(
                condition=Q(safety_stock_override__isnull=True)
                | Q(safety_stock_override__gte=0),
                name="replenishment_safety_nonnegative",
            ),
        ]


class SKUReplenishmentProfile(OrganizationScopedModel):
    """One V3 replenishment policy per SKU; legacy warehouse policies remain historical."""
    sku = models.OneToOneField(SKU, on_delete=models.PROTECT, related_name="replenishment_profile")
    primary_warehouse = models.ForeignKey(
        Warehouse, null=True, blank=True, on_delete=models.SET_NULL, related_name="primary_replenishment_skus"
    )
    velocity_weight_3 = models.DecimalField(max_digits=5, decimal_places=3, null=True, blank=True)
    velocity_weight_7 = models.DecimalField(max_digits=5, decimal_places=3, null=True, blank=True)
    velocity_weight_15 = models.DecimalField(max_digits=5, decimal_places=3, null=True, blank=True)
    velocity_weight_30 = models.DecimalField(max_digits=5, decimal_places=3, null=True, blank=True)
    target_coverage_days = models.PositiveIntegerField(null=True, blank=True, default=30)
    manual_lead_time_days = models.PositiveIntegerField(null=True, blank=True)
    min_order_qty = models.DecimalField(max_digits=14, decimal_places=3, null=True, blank=True)
    pack_size = models.DecimalField(max_digits=14, decimal_places=3, null=True, blank=True)

    class Meta:
        constraints = [
            models.CheckConstraint(condition=Q(target_coverage_days__isnull=True) | Q(target_coverage_days__gt=0), name="sku_replenishment_coverage_positive"),
            models.CheckConstraint(condition=Q(min_order_qty__isnull=True) | Q(min_order_qty__gt=0), name="sku_replenishment_moq_positive"),
            models.CheckConstraint(condition=Q(pack_size__isnull=True) | Q(pack_size__gt=0), name="sku_replenishment_pack_positive"),
        ]


class ReplenishmentSettings(OrganizationScopedModel):
    """Organization-wide defaults for explainable automatic replenishment."""

    safety_days = models.DecimalField("安全库存覆盖天数", max_digits=6, decimal_places=2, default=Decimal("7"))
    default_lead_time_days = models.PositiveIntegerField("默认采购备货周期（天）", default=14)
    review_cycle_days = models.PositiveIntegerField("默认复核周期（天）", default=7)
    target_days = models.PositiveIntegerField("默认目标覆盖天数", default=30)
    service_level_factor = models.DecimalField("销售波动服务系数", max_digits=5, decimal_places=2, default=Decimal("1.65"))
    initial_reference_shipment_count = models.PositiveIntegerField("使用初始安全库存参考的最少出库单数", default=3)
    safety_margin_ratio = models.DecimalField(
        "建议补货安全余量比例", max_digits=5, decimal_places=3, default=Decimal("0.200")
    )
    velocity_weight_3 = models.DecimalField("近 3 天权重", max_digits=5, decimal_places=3, default=Decimal("0.400"))
    velocity_weight_7 = models.DecimalField("近 7 天权重", max_digits=5, decimal_places=3, default=Decimal("0.300"))
    velocity_weight_15 = models.DecimalField("近 15 天权重", max_digits=5, decimal_places=3, default=Decimal("0.200"))
    velocity_weight_30 = models.DecimalField("近 30 天权重", max_digits=5, decimal_places=3, default=Decimal("0.100"))
    ai_provider = models.ForeignKey(
        "AIProviderConfig", null=True, blank=True, on_delete=models.SET_NULL,
        related_name="replenishment_settings", verbose_name="补货分析模型"
    )
    ai_enabled = models.BooleanField("自动 AI 分析", default=False)
    ai_debounce_minutes = models.PositiveSmallIntegerField("AI 合并分析等待分钟", default=5)

    class Meta:
        verbose_name = "智能补货全局参数"
        verbose_name_plural = "智能补货全局参数"
        constraints = [
            models.UniqueConstraint(fields=["organization"], name="uniq_replenishment_settings_org"),
            models.CheckConstraint(condition=Q(safety_days__gte=0), name="replenishment_settings_safety_nonnegative"),
            models.CheckConstraint(condition=Q(default_lead_time_days__gt=0), name="replenishment_settings_lead_positive"),
            models.CheckConstraint(condition=Q(review_cycle_days__gt=0), name="replenishment_settings_review_positive"),
            models.CheckConstraint(condition=Q(target_days__gt=0), name="replenishment_settings_target_positive"),
            models.CheckConstraint(condition=Q(service_level_factor__gte=0), name="replenishment_settings_service_nonnegative"),
            models.CheckConstraint(
                condition=Q(safety_margin_ratio__gte=0) & Q(safety_margin_ratio__lte=1),
                name="replenishment_settings_margin_between_zero_and_one",
            ),
            models.CheckConstraint(
                condition=Q(ai_debounce_minutes__gte=1) & Q(ai_debounce_minutes__lte=60),
                name="replenishment_settings_ai_debounce_range",
            ),
        ]


class ReplenishmentAIJob(OrganizationScopedModel):
    """One debounced, warehouse-scoped background AI analysis request."""

    class Status(models.TextChoices):
        QUEUED = "queued", "等待执行"
        RUNNING = "running", "执行中"
        COMPLETED = "completed", "已完成"
        FAILED = "failed", "失败"

    warehouse = models.ForeignKey(Warehouse, on_delete=models.CASCADE, related_name="replenishment_ai_jobs")
    sku_ids = models.JSONField(default=list, blank=True)
    reasons = models.JSONField(default=list, blank=True)
    due_at = models.DateTimeField()
    status = models.CharField(max_length=16, choices=Status.choices, default=Status.QUEUED)
    last_run_at = models.DateTimeField(null=True, blank=True)
    last_error = models.CharField(max_length=500, blank=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["organization", "warehouse"], name="uniq_replenishment_ai_job_warehouse"),
        ]


class ReplenishmentRecommendation(OrganizationScopedModel):
    class Status(models.TextChoices):
        SUGGESTED = "suggested", "系统建议"
        CONFIRMED = "confirmed", "已确认"
        PARTIALLY_CONVERTED = "partially_converted", "部分转采购"
        CONVERTED = "converted", "已转采购"
        CLOSED = "closed", "已关闭"

    warehouse = models.ForeignKey(Warehouse, on_delete=models.PROTECT, related_name="replenishment_recommendations")
    sku = models.ForeignKey(SKU, on_delete=models.PROTECT, related_name="replenishment_recommendations")
    calculated_at = models.DateTimeField()
    calculation_version = models.CharField(max_length=40, default="v1")
    system_suggested_quantity = models.DecimalField(max_digits=14, decimal_places=3)
    user_confirmed_quantity = models.DecimalField(max_digits=14, decimal_places=3, null=True, blank=True)
    converted_purchase_quantity = models.DecimalField(max_digits=14, decimal_places=3, default=Decimal("0"))
    adjusted_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="adjusted_replenishment_recommendations")
    adjusted_at = models.DateTimeField(null=True, blank=True)
    status = models.CharField(max_length=24, choices=Status.choices, default=Status.SUGGESTED)
    reasons = models.JSONField(default=list, blank=True)
    snapshot = models.JSONField(default=dict, blank=True)
    conversion_idempotency_key = models.CharField(max_length=160, blank=True)

    class Meta:
        constraints = [
            models.CheckConstraint(condition=Q(system_suggested_quantity__gte=0), name="recommendation_system_nonnegative"),
            models.CheckConstraint(condition=Q(converted_purchase_quantity__gte=0), name="recommendation_converted_nonnegative"),
            models.UniqueConstraint(fields=["organization", "conversion_idempotency_key"], condition=~Q(conversion_idempotency_key=""), name="uniq_recommendation_conversion_idem"),
        ]


class ReplenishmentConversionEvent(OrganizationScopedModel):
    """Immutable, repeatable conversion of part of one replenishment suggestion."""

    recommendation = models.ForeignKey(
        ReplenishmentRecommendation, on_delete=models.PROTECT, related_name="conversion_events"
    )
    purchase_order = models.ForeignKey(
        PurchaseOrder, on_delete=models.PROTECT, related_name="replenishment_conversion_events"
    )
    quantity = models.DecimalField(max_digits=14, decimal_places=3)
    idempotency_key = models.CharField(max_length=120)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["organization", "idempotency_key"], name="uniq_replenishment_conversion_event_idem"),
            models.CheckConstraint(condition=Q(quantity__gt=0), name="replenishment_conversion_event_positive"),
        ]


class StockLedger(OrganizationScopedModel):
    parcel_allocations = models.JSONField(default=dict, db_default={})
    class Type(models.TextChoices):
        RECEIPT = "receipt", "采购收货"
        ADJUSTMENT = "adjustment", "库存调整"
        RESERVE = "reserve", "锁定"
        RELEASE = "release", "释放"
        SHIPMENT = "shipment", "出库"
        RETURN = "return", "退货入库"
        TRANSFER_OUT = "transfer_out", "调拨发出"
        TRANSFER_IN = "transfer_in", "调拨收货"
        PURCHASE_PENDING = "purchase_pending", "采购待发货"
        PURCHASE_TRANSIT = "purchase_transit", "采购在途"
        TRANSFER_TRANSIT = "transfer_transit", "调拨在途"
        TRANSFER_CANCEL = "transfer_cancel", "调拨撤回"
        MANUAL_INBOUND = "manual_inbound", "手动入库"
        MANUAL_OUTBOUND = "manual_outbound", "手动出库"
        REVERSAL = "reversal", "库存流水撤回"

    warehouse = models.ForeignKey(Warehouse, on_delete=models.PROTECT, related_name="stock_ledger")
    sku = models.ForeignKey(SKU, on_delete=models.PROTECT, related_name="stock_ledger")
    event_type = models.CharField(max_length=20, choices=Type.choices)
    on_hand_delta = models.DecimalField(max_digits=14, decimal_places=3, default=Decimal("0"))
    reserved_delta = models.DecimalField(max_digits=14, decimal_places=3, default=Decimal("0"))
    on_hand_after = models.DecimalField(max_digits=14, decimal_places=3)
    reserved_after = models.DecimalField(max_digits=14, decimal_places=3)
    reference_type = models.CharField(max_length=40)
    reference_id = models.CharField(max_length=64)
    idempotency_key = models.CharField(max_length=160)
    reason = models.CharField(max_length=240, blank=True)
    actor = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL)
    occurred_at = models.DateTimeField(auto_now_add=True)

    objects = AppendOnlyManager()

    class Meta:
        ordering = ["-occurred_at", "-created_at"]
        constraints = [
            models.UniqueConstraint(fields=["organization", "idempotency_key"], name="uniq_org_ledger_idem"),
            models.CheckConstraint(condition=Q(on_hand_after__gte=0), name="ledger_on_hand_after_nonnegative"),
            models.CheckConstraint(condition=Q(reserved_after__gte=0), name="ledger_reserved_after_nonnegative"),
            models.CheckConstraint(
                condition=Q(reserved_after__lte=F("on_hand_after")),
                name="ledger_reserved_after_lte_on_hand",
            ),
        ]

    def save(self, *args, **kwargs):
        if not self._state.adding:
            raise ValidationError("库存流水不可修改")
        return super().save(*args, **kwargs)

    def delete(self, *args, **kwargs):
        raise ValidationError("库存流水不可删除")


class StockLedgerReversal(TimeStampedModel):
    """Keeps the original append-only ledger immutable while recording a reversal."""

    original_ledger = models.OneToOneField(
        StockLedger, on_delete=models.PROTECT, related_name="reversal", verbose_name="原库存流水"
    )
    reversal_ledger = models.OneToOneField(
        StockLedger, on_delete=models.PROTECT, related_name="reverses", verbose_name="撤回库存流水"
    )
    reason = models.CharField("撤回原因", max_length=240, blank=True)
    reversed_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="stock_ledger_reversals"
    )
    reversed_at = models.DateTimeField("撤回时间", auto_now_add=True)

    class Meta:
        verbose_name = "库存流水撤回"
        verbose_name_plural = "库存流水撤回"


class StockTransferQuerySet(models.QuerySet):
    def delete(self):
        if self.exclude(status="draft").exists():
            raise ValidationError("已过账的调拨单不可删除")
        return super().delete()


class StockTransfer(OrganizationScopedModel):
    class Status(models.TextChoices):
        DRAFT = "draft", "草稿"
        IN_TRANSIT = "in_transit", "调拨在途"
        PARTIALLY_RECEIVED = "partially_received", "部分收货"
        RECEIVED = "received", "已收货"
        CANCELLED = "cancelled", "已取消"
        COMPLETED_WITH_EXCEPTION = "completed_with_exception", "已完成（有异常）"

    number = models.CharField("调拨单号", max_length=60)
    source_warehouse = models.ForeignKey(
        Warehouse, on_delete=models.PROTECT, related_name="outbound_transfers", verbose_name="调出仓库"
    )
    destination_warehouse = models.ForeignKey(
        Warehouse, on_delete=models.PROTECT, related_name="inbound_transfers", verbose_name="调入仓库"
    )
    status = models.CharField("状态", max_length=32, choices=Status.choices, default=Status.DRAFT)
    notes = models.TextField("备注", blank=True)
    dispatch_idempotency_key = models.CharField("发出幂等键", max_length=120, blank=True)
    exception_reason = models.CharField(max_length=240, blank=True)
    receive_idempotency_key = models.CharField("收货幂等键", max_length=120, blank=True)
    dispatched_at = models.DateTimeField("发出时间", null=True, blank=True)
    dispatched_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="dispatched_stock_transfers",
        verbose_name="发出人",
    )
    received_at = models.DateTimeField("收货时间", null=True, blank=True)
    received_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="received_stock_transfers", verbose_name="收货人")
    closed_at = models.DateTimeField("异常结束时间", null=True, blank=True)
    closed_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="closed_stock_transfers",
        verbose_name="异常结束人",
    )

    objects = StockTransferQuerySet.as_manager()

    class Meta:
        verbose_name = "库存调拨单"
        verbose_name_plural = "库存调拨"
        constraints = [
            models.UniqueConstraint(
                fields=["organization", "number"], name="uniq_org_transfer_number"
            ),
            models.UniqueConstraint(
                fields=["organization", "dispatch_idempotency_key"],
                condition=~Q(dispatch_idempotency_key=""),
                name="uniq_org_transfer_dispatch_idem",
            ),
            models.UniqueConstraint(
                fields=["organization", "receive_idempotency_key"],
                condition=~Q(receive_idempotency_key=""),
                name="uniq_org_transfer_receive_idem",
            ),
            models.CheckConstraint(
                condition=~Q(source_warehouse=F("destination_warehouse")),
                name="transfer_warehouses_differ",
            ),
        ]

    def delete(self, *args, **kwargs):
        persisted_status = (
            type(self).objects.filter(pk=self.pk).values_list("status", flat=True).first()
        )
        if persisted_status != self.Status.DRAFT:
            raise ValidationError("已过账的调拨单不可删除")
        return super().delete(*args, **kwargs)


class StockTransferLineQuerySet(models.QuerySet):
    def _assert_draft(self):
        if self.exclude(transfer__status=StockTransfer.Status.DRAFT).exists():
            raise ValidationError("已过账调拨单的明细不可修改或删除")

    def update(self, **kwargs):
        if set(kwargs).issubset({"received_quantity", "exception_closed_quantity", "updated_at"}) and not self.exclude(
            transfer__status__in={StockTransfer.Status.IN_TRANSIT, StockTransfer.Status.PARTIALLY_RECEIVED}
        ).exists():
            return super().update(**kwargs)
        self._assert_draft()
        return super().update(**kwargs)

    def delete(self):
        self._assert_draft()
        return super().delete()


class StockTransferLine(TimeStampedModel):
    transfer = models.ForeignKey(StockTransfer, on_delete=models.CASCADE, related_name="lines", verbose_name="调拨单")
    sku = models.ForeignKey(SKU, on_delete=models.PROTECT, related_name="transfer_lines", verbose_name="库存单位（SKU）")
    quantity = models.DecimalField("数量", max_digits=14, decimal_places=3)
    received_quantity = models.DecimalField("累计收货数量", max_digits=14, decimal_places=3, default=Decimal("0"))
    # Receipt and loss are distinct business facts.  A transit exception must
    # never be presented as stock that arrived in the destination warehouse.
    exception_closed_quantity = models.DecimalField(
        "在途异常关闭数量", max_digits=14, decimal_places=3, default=Decimal("0")
    )

    objects = StockTransferLineQuerySet.as_manager()

    class Meta:
        verbose_name = "调拨明细"
        verbose_name_plural = "调拨明细"
        constraints = [
            models.UniqueConstraint(fields=["transfer", "sku"], name="uniq_transfer_sku"),
            models.CheckConstraint(condition=Q(quantity__gt=0), name="transfer_qty_positive"),
            models.CheckConstraint(condition=Q(received_quantity__gte=0), name="transfer_received_nonnegative"),
            models.CheckConstraint(condition=Q(exception_closed_quantity__gte=0), name="transfer_exception_nonnegative"),
            models.CheckConstraint(
                condition=Q(received_quantity__lte=F("quantity") - F("exception_closed_quantity")),
                name="transfer_received_exception_lte_qty",
            ),
        ]

    def delete(self, *args, **kwargs):
        persisted_status = StockTransfer.objects.filter(pk=self.transfer_id).values_list(
            "status", flat=True
        ).first()
        if persisted_status != StockTransfer.Status.DRAFT:
            raise ValidationError("已过账调拨单的明细不可删除")
        return super().delete(*args, **kwargs)

    def save(self, *args, **kwargs):
        if not self._state.adding:
            persisted_status = StockTransfer.objects.filter(pk=self.transfer_id).values_list(
                "status", flat=True
            ).first()
            allowed_receipt_update = (
                bool(kwargs.get("update_fields"))
                and set(kwargs["update_fields"]) <= {"received_quantity", "exception_closed_quantity", "updated_at"}
                and persisted_status in {StockTransfer.Status.IN_TRANSIT, StockTransfer.Status.PARTIALLY_RECEIVED}
            )
            if persisted_status != StockTransfer.Status.DRAFT and not allowed_receipt_update:
                raise ValidationError("已过账调拨单的明细不可修改")
        return super().save(*args, **kwargs)


class StockTransferPackage(OrganizationScopedModel):
    transfer = models.ForeignKey(StockTransfer, on_delete=models.CASCADE, related_name="packages")
    tracking_number = models.CharField(max_length=120, blank=True)
    confirmed_at = models.DateTimeField(null=True, blank=True)


class StockTransferPackageLine(TimeStampedModel):
    package = models.ForeignKey(StockTransferPackage, on_delete=models.CASCADE, related_name="lines")
    sku = models.ForeignKey(SKU, on_delete=models.PROTECT)
    quantity = models.DecimalField(max_digits=14, decimal_places=3)

    class Meta:
        constraints = [models.UniqueConstraint(fields=["package", "sku"], name="uniq_transfer_package_sku")]


class StockTransferReceipt(OrganizationScopedModel):
    """Immutable receipt event for partial stock-transfer receiving."""

    transfer = models.ForeignKey(StockTransfer, on_delete=models.PROTECT, related_name="receipt_events")
    idempotency_key = models.CharField(max_length=120)
    quantities = models.JSONField(default=dict)
    received_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["organization", "idempotency_key"], name="uniq_org_transfer_receipt_idem"),
        ]


class StockTransferExceptionCloseEvent(OrganizationScopedModel):
    """Durable idempotency and audit fact for a partial transit exception close."""

    transfer = models.ForeignKey(
        StockTransfer,
        on_delete=models.PROTECT,
        related_name="exception_close_events",
    )
    idempotency_key = models.CharField(max_length=120)
    request_hash = models.CharField(max_length=64)
    reason = models.CharField(max_length=240, blank=True)
    quantities = models.JSONField(default=dict)
    result = models.JSONField(default=dict)
    closed_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="stock_transfer_exception_close_events",
    )

    class Meta:
        constraints = [
            models.UniqueConstraint(
                fields=["organization", "idempotency_key"],
                name="uniq_org_transfer_exception_close_idem",
            ),
        ]


class StockTransferCompletionEvent(OrganizationScopedModel):
    """Durable idempotency and audit fact for the final exception close."""

    transfer = models.OneToOneField(
        StockTransfer,
        on_delete=models.PROTECT,
        related_name="completion_event",
    )
    idempotency_key = models.CharField(max_length=120)
    request_hash = models.CharField(max_length=64)
    reason = models.CharField(max_length=240, blank=True)
    quantities = models.JSONField(default=dict)
    result = models.JSONField(default=dict)
    completed_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="stock_transfer_completion_events",
    )

    class Meta:
        constraints = [
            models.UniqueConstraint(
                fields=["organization", "idempotency_key"],
                name="uniq_org_transfer_completion_idem",
            ),
        ]


class PurchaseShipmentPackage(TimeStampedModel):
    shipment = models.ForeignKey(PurchaseShipment, on_delete=models.CASCADE, related_name="packages")
    tracking_number = models.CharField(max_length=120, blank=True)


class PurchaseShipmentPackageLine(TimeStampedModel):
    package = models.ForeignKey(PurchaseShipmentPackage, on_delete=models.CASCADE, related_name="lines")
    purchase_line = models.ForeignKey(PurchaseOrderLine, on_delete=models.PROTECT, related_name="package_lines")
    quantity = models.DecimalField(max_digits=14, decimal_places=3)

    class Meta:
        constraints = [models.UniqueConstraint(fields=["package", "purchase_line"], name="uniq_purchase_package_line")]


class SalesOrder(OrganizationScopedModel):
    class Status(models.TextChoices):
        DRAFT = "draft", "草稿"
        READY = "ready", "待锁库"
        ALLOCATED = "allocated", "已锁库"
        PICKING = "picking", "拣货中"
        VERIFIED = "verified", "已复核"
        SHIPPED = "shipped", "已出库"
        CANCELLED = "cancelled", "已取消"

    number = models.CharField(max_length=60)
    warehouse = models.ForeignKey(Warehouse, null=True, blank=True, on_delete=models.PROTECT, related_name="sales_orders")
    status = models.CharField(max_length=16, choices=Status.choices, default=Status.DRAFT)
    platform = models.CharField(max_length=40, blank=True)
    store = models.CharField(max_length=120, blank=True)
    ordered_at = models.DateTimeField(null=True, blank=True)
    external_ref = models.CharField(max_length=100, blank=True)
    customer = models.JSONField(default=dict, blank=True)
    notes = models.TextField(blank=True)
    # Platform synchronization may update its snapshot, but can never silently
    # resume an ERP fulfilment that an operator has stopped.
    fulfillment_override = models.CharField(max_length=24, default="normal")
    erp_cancelled_at = models.DateTimeField(null=True, blank=True)
    erp_cancelled_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL,
        related_name="erp_cancelled_sales_orders",
    )

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["organization", "number"], name="uniq_org_order_number"),
            models.UniqueConstraint(fields=["organization", "external_ref"], condition=~Q(external_ref=""), name="uniq_org_order_ext"),
        ]


class SalesOrderLine(TimeStampedModel):
    order = models.ForeignKey(SalesOrder, on_delete=models.CASCADE, related_name="lines")
    sku = models.ForeignKey(SKU, null=True, blank=True, on_delete=models.PROTECT, related_name="order_lines")
    external_sku_code = models.CharField(max_length=160, blank=True)
    external_listing_id = models.CharField(max_length=200, blank=True)
    quantity = models.DecimalField(max_digits=14, decimal_places=3)
    quantity_reserved = models.DecimalField(max_digits=14, decimal_places=3, default=Decimal("0"))
    quantity_shipped = models.DecimalField(max_digits=14, decimal_places=3, default=Decimal("0"))
    unit_price = models.DecimalField(max_digits=14, decimal_places=4, default=Decimal("0"))

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["order", "sku"], name="uniq_order_sku"),
            models.CheckConstraint(condition=Q(quantity__gt=0), name="order_qty_positive"),
            models.CheckConstraint(condition=Q(quantity_reserved__gte=0), name="order_reserved_nonnegative"),
            models.CheckConstraint(condition=Q(quantity_shipped__gte=0), name="order_shipped_nonnegative"),
            models.CheckConstraint(
                condition=Q(quantity_reserved__lte=F("quantity") - F("quantity_shipped")),
                name="order_reserved_plus_shipped_lte_qty",
            ),
            models.CheckConstraint(condition=Q(unit_price__gte=0), name="order_price_nonnegative"),
        ]


class StockReservation(OrganizationScopedModel):
    class Status(models.TextChoices):
        ACTIVE = "active", "有效"
        RELEASED = "released", "已释放"
        CONSUMED = "consumed", "已出库"

    order_line = models.ForeignKey(SalesOrderLine, on_delete=models.PROTECT, related_name="reservations")
    warehouse = models.ForeignKey(Warehouse, on_delete=models.PROTECT)
    sku = models.ForeignKey(SKU, on_delete=models.PROTECT)
    quantity = models.DecimalField(max_digits=14, decimal_places=3)
    status = models.CharField(max_length=16, choices=Status.choices, default=Status.ACTIVE)
    idempotency_key = models.CharField(max_length=160)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["organization", "idempotency_key"], name="uniq_org_reservation_idem"),
            models.CheckConstraint(condition=Q(quantity__gt=0), name="reservation_qty_positive"),
        ]


class Shipment(OrganizationScopedModel):
    class Status(models.TextChoices):
        COMPLETED = "completed", "已出库"

    number = models.CharField(max_length=60)
    order = models.ForeignKey(SalesOrder, on_delete=models.PROTECT, related_name="shipments")
    warehouse = models.ForeignKey(Warehouse, on_delete=models.PROTECT)
    status = models.CharField(max_length=16, choices=Status.choices, default=Status.COMPLETED)
    idempotency_key = models.CharField(max_length=160)
    tracking_number = models.CharField(max_length=100, blank=True)
    shipped_at = models.DateTimeField()
    shipped_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["organization", "number"], name="uniq_org_shipment_number"),
            models.UniqueConstraint(fields=["organization", "idempotency_key"], name="uniq_org_shipment_idem"),
        ]


class ShipmentLine(TimeStampedModel):
    shipment = models.ForeignKey(Shipment, on_delete=models.PROTECT, related_name="lines")
    order_line = models.ForeignKey(SalesOrderLine, on_delete=models.PROTECT)
    sku = models.ForeignKey(SKU, on_delete=models.PROTECT)
    quantity = models.DecimalField(max_digits=14, decimal_places=3)

    class Meta:
        constraints = [models.CheckConstraint(condition=Q(quantity__gt=0), name="shipment_qty_positive")]


class ReturnOrder(OrganizationScopedModel):
    class Status(models.TextChoices):
        REQUESTED = "requested", "待收货"
        PARTIAL = "partial", "部分收货"
        RECEIVED = "received", "已收货"
        REJECTED = "rejected", "已拒绝"

    number = models.CharField(max_length=60)
    original_order = models.ForeignKey(SalesOrder, null=True, blank=True, on_delete=models.PROTECT, related_name="returns")
    warehouse = models.ForeignKey(Warehouse, on_delete=models.PROTECT)
    status = models.CharField(max_length=16, choices=Status.choices, default=Status.REQUESTED)
    reason = models.CharField(max_length=240, blank=True)
    received_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        constraints = [models.UniqueConstraint(fields=["organization", "number"], name="uniq_org_return_number")]


class ReturnLine(TimeStampedModel):
    class Condition(models.TextChoices):
        RESTOCK = "restock", "可重新入库"
        DAMAGED = "damaged", "残损"

    return_order = models.ForeignKey(ReturnOrder, on_delete=models.PROTECT, related_name="lines")
    sku = models.ForeignKey(SKU, on_delete=models.PROTECT)
    quantity_expected = models.DecimalField(max_digits=14, decimal_places=3)
    quantity_received = models.DecimalField(max_digits=14, decimal_places=3, default=Decimal("0"))
    condition = models.CharField(max_length=16, choices=Condition.choices, default=Condition.RESTOCK)
    unit_refund = models.DecimalField(max_digits=14, decimal_places=4, default=Decimal("0"))

    class Meta:
        constraints = [
            models.CheckConstraint(condition=Q(quantity_expected__gt=0), name="return_expected_positive"),
            models.CheckConstraint(condition=Q(quantity_received__gte=0), name="return_received_nonnegative"),
            models.CheckConstraint(condition=Q(quantity_received__lte=F("quantity_expected")), name="return_received_lte_expected"),
            models.CheckConstraint(condition=Q(unit_refund__gte=0), name="return_refund_nonnegative"),
        ]


class ReturnReceipt(OrganizationScopedModel):
    return_order = models.ForeignKey(ReturnOrder, on_delete=models.PROTECT, related_name="receipts")
    warehouse = models.ForeignKey(Warehouse, on_delete=models.PROTECT, related_name="return_receipts")
    idempotency_key = models.CharField(max_length=160)
    received_at = models.DateTimeField()
    received_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL)

    class Meta:
        constraints = [
            models.UniqueConstraint(
                fields=["organization", "idempotency_key"], name="uniq_org_return_receipt_idem"
            )
        ]


class ReturnReceiptLine(TimeStampedModel):
    receipt = models.ForeignKey(ReturnReceipt, on_delete=models.PROTECT, related_name="lines")
    return_line = models.ForeignKey(ReturnLine, on_delete=models.PROTECT, related_name="receipt_lines")
    sku = models.ForeignKey(SKU, on_delete=models.PROTECT)
    quantity = models.DecimalField(max_digits=14, decimal_places=3)
    condition = models.CharField(max_length=16, choices=ReturnLine.Condition.choices)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["receipt", "return_line"], name="uniq_return_receipt_line"),
            models.CheckConstraint(condition=Q(quantity__gt=0), name="return_receipt_qty_positive"),
        ]


class CompetitorSellerGroup(OrganizationScopedModel):
    normalized_name = models.CharField(max_length=160)
    display_name = models.CharField(max_length=160)
    rating = models.DecimalField(max_digits=4, decimal_places=2, null=True, blank=True)
    is_star = models.BooleanField(default=False)
    seller_type = models.CharField(max_length=20, choices=(("brand", "品牌卖家"), ("normal", "普通卖家")), default="normal")

    class Meta:
        constraints = [models.UniqueConstraint(fields=["organization", "normalized_name"], name="uniq_org_competitor_seller_name")]


class CompetitorSellerSnapshot(TimeStampedModel):
    seller_group = models.ForeignKey(CompetitorSellerGroup, on_delete=models.CASCADE, related_name="snapshots")
    rating = models.DecimalField(max_digits=4, decimal_places=2, null=True, blank=True)
    is_star = models.BooleanField(default=False)
    seller_type = models.CharField(max_length=20)
    value_hash = models.CharField(max_length=64)

    class Meta:
        constraints = [models.UniqueConstraint(fields=["seller_group", "value_hash"], name="uniq_competitor_seller_snapshot_hash")]


class CompetitorProduct(OrganizationScopedModel):
    class Kind(models.TextChoices):
        DIRECT = "direct", "直接竞品"
        INDIRECT = "indirect", "间接竞品"

    name = models.CharField(max_length=200, blank=True)
    linked_product = models.OneToOneField(
        Product,
        null=True,
        blank=True,
        on_delete=models.CASCADE,
        related_name="monitoring_profile",
    )
    kind = models.CharField(max_length=16, choices=Kind.choices, default=Kind.DIRECT)
    platform = models.CharField(max_length=40, default="other")
    market = models.CharField(max_length=8, blank=True)
    url = models.URLField(max_length=2000, blank=True)
    image_url = models.URLField(max_length=4096, blank=True)
    seller = models.CharField(max_length=160, blank=True)
    seller_group = models.ForeignKey(CompetitorSellerGroup, null=True, blank=True, on_delete=models.SET_NULL, related_name="products")
    currency = models.CharField(max_length=3, default="CNY")
    active = models.BooleanField(default=True)
    shipping_type = models.CharField(max_length=20, choices=(("local", "本土发货"), ("cross_border", "跨境发货")), blank=True)
    notes = models.TextField(blank=True)


class CompetitorSnapshot(TimeStampedModel):
    product = models.ForeignKey(CompetitorProduct, on_delete=models.CASCADE, related_name="snapshots")
    captured_at = models.DateTimeField()
    price = models.DecimalField(max_digits=14, decimal_places=4, null=True, blank=True)
    sold_count = models.BigIntegerField(null=True, blank=True)
    rating = models.DecimalField(max_digits=4, decimal_places=2, null=True, blank=True)
    review_count = models.BigIntegerField(null=True, blank=True)
    availability = models.CharField(max_length=40, blank=True)
    shipping_type = models.CharField(max_length=20, blank=True)
    value_hash = models.CharField(max_length=64, blank=True)
    raw = models.JSONField(default=dict, blank=True)

    class Meta:
        ordering = ["-captured_at"]
        constraints = [
            models.UniqueConstraint(fields=["product", "captured_at"], name="uniq_competitor_capture"),
            models.CheckConstraint(
                condition=Q(price__isnull=True) | Q(price__gte=0), name="competitor_price_nonnegative"
            ),
            models.CheckConstraint(
                condition=Q(sold_count__isnull=True) | Q(sold_count__gte=0), name="competitor_sold_nonnegative"
            ),
            models.CheckConstraint(
                condition=Q(rating__isnull=True) | (Q(rating__gte=0) & Q(rating__lte=5)),
                name="competitor_rating_range",
            ),
            models.CheckConstraint(
                condition=Q(review_count__isnull=True) | Q(review_count__gte=0),
                name="competitor_reviews_nonnegative",
            ),
        ]


class ExchangeRateSnapshot(OrganizationScopedModel):
    effective_date = models.DateField()
    fetched_at = models.DateTimeField()
    myr_cny = models.DecimalField(max_digits=14, decimal_places=6)
    myr_usd = models.DecimalField(max_digits=14, decimal_places=6)
    source = models.CharField(max_length=80)
    source_url = models.URLField(max_length=1000, blank=True)
    used_history_fallback = models.BooleanField(default=False)
    validation_status = models.CharField(max_length=32, default="valid")
    response_summary = models.CharField(max_length=500, blank=True)
    is_current = models.BooleanField(default=False)

    class Meta:
        ordering = ["-fetched_at", "-created_at"]
        constraints = [
            models.UniqueConstraint(fields=["organization"], condition=Q(is_current=True), name="uniq_org_current_exchange_snapshot"),
            models.CheckConstraint(condition=Q(myr_cny__gt=0) & Q(myr_usd__gt=0), name="exchange_rates_positive"),
        ]


class ProfitCalculationStrategy(OrganizationScopedModel):
    """A named, shared starting point for a profit calculation trial."""

    name = models.CharField(max_length=120)
    config = models.JSONField(default=dict)
    is_default = models.BooleanField(default=False)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL,
        related_name="created_profit_calculation_strategies",
    )
    updated_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL,
        related_name="updated_profit_calculation_strategies",
    )

    class Meta:
        ordering = ["-is_default", "name", "id"]
        constraints = [
            models.UniqueConstraint(fields=["organization", "name"], name="uniq_org_profit_strategy_name"),
            models.UniqueConstraint(fields=["organization"], condition=Q(is_default=True), name="uniq_org_default_profit_strategy"),
        ]


class ProfitCalculationWorkingConfig(OrganizationScopedModel):
    """The single shared, unnamed calculation workspace for an organization."""

    config = models.JSONField(default=dict)
    rate_mode = models.CharField(max_length=12, default="auto")
    manual_cny_per_myr = models.DecimalField(max_digits=14, decimal_places=6, null=True, blank=True)
    manual_usd_per_myr = models.DecimalField(max_digits=14, decimal_places=6, null=True, blank=True)
    revision = models.PositiveBigIntegerField(default=1)
    updated_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL,
        related_name="updated_profit_calculation_working_configs",
    )

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["organization"], name="uniq_org_profit_working_config"),
            models.CheckConstraint(condition=Q(rate_mode__in=["auto", "manual"]), name="profit_working_rate_mode_valid"),
        ]


class CreatorProfile(OrganizationScopedModel):
    class CooperationStatus(models.TextChoices):
        PENDING = "pending", "待联系"
        CONTACTED = "contacted", "已联系"
        NEGOTIATING = "negotiating", "洽谈中"
        SAMPLING = "sampling", "寄样中"
        PUBLISHING = "publishing", "待发布"
        PUBLISHED = "published", "已发布"
        COMPLETED = "completed", "已完成"
        PAUSED = "paused", "暂停"

    display_name = models.CharField(max_length=160)
    platform = models.CharField(max_length=40, blank=True)
    account_name = models.CharField(max_length=160, blank=True)
    profile_url = models.URLField(max_length=2000, blank=True)
    country = models.CharField(max_length=80, blank=True)
    language = models.CharField(max_length=80, blank=True)
    contact = models.JSONField(default=dict, blank=True)
    follower_count = models.PositiveBigIntegerField(null=True, blank=True)
    tags = models.JSONField(default=list, blank=True)
    category = models.CharField(max_length=160, blank=True)
    responsible_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL,
        related_name="responsible_creator_profiles",
    )
    cooperation_status = models.CharField(
        max_length=24, choices=CooperationStatus.choices, default=CooperationStatus.PENDING
    )
    notes = models.TextField(blank=True)
    is_archived = models.BooleanField(default=False)
    archived_at = models.DateTimeField(null=True, blank=True)
    archived_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL,
        related_name="archived_creator_profiles",
    )
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL,
        related_name="created_creator_profiles",
    )
    updated_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL,
        related_name="updated_creator_profiles",
    )

    class Meta:
        ordering = ["is_archived", "display_name", "id"]


class CreatorCollaboration(OrganizationScopedModel):
    class Stage(models.TextChoices):
        PENDING = "pending", "待联系"
        CONTACTED = "contacted", "已联系"
        NEGOTIATING = "negotiating", "洽谈中"
        SAMPLING = "sampling", "寄样中"
        PUBLISHING = "publishing", "待发布"
        PUBLISHED = "published", "已发布"
        COMPLETED = "completed", "已完成"
        PAUSED = "paused", "暂停"

    creator = models.ForeignKey(CreatorProfile, on_delete=models.PROTECT, related_name="collaborations")
    store = models.ForeignKey(OwnStore, null=True, blank=True, on_delete=models.PROTECT, related_name="creator_collaborations")
    sku = models.ForeignKey(SKU, null=True, blank=True, on_delete=models.PROTECT, related_name="creator_collaborations")
    stage = models.CharField(max_length=24, choices=Stage.choices, default=Stage.PENDING)
    commission_percent = models.DecimalField(max_digits=6, decimal_places=2, null=True, blank=True)
    fixed_fee = models.DecimalField(max_digits=14, decimal_places=2, null=True, blank=True)
    currency = models.CharField(max_length=3, default="MYR")
    responsible_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL,
        related_name="responsible_creator_collaborations",
    )
    notes = models.TextField(blank=True)
    is_archived = models.BooleanField(default=False)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL,
        related_name="created_creator_collaborations",
    )
    updated_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL,
        related_name="updated_creator_collaborations",
    )

    class Meta:
        constraints = [
            models.CheckConstraint(
                condition=Q(commission_percent__isnull=True) | (Q(commission_percent__gte=0) & Q(commission_percent__lte=100)),
                name="creator_collaboration_commission_range",
            ),
            models.CheckConstraint(condition=Q(fixed_fee__isnull=True) | Q(fixed_fee__gte=0), name="creator_collaboration_fee_nonnegative"),
        ]


class CreatorSample(OrganizationScopedModel):
    class Status(models.TextChoices):
        PENDING = "pending", "待寄出"
        SHIPPED = "shipped", "已寄出"
        RECEIVED = "received", "已签收"
        EXCEPTION = "exception", "物流异常"

    collaboration = models.ForeignKey(CreatorCollaboration, on_delete=models.PROTECT, related_name="samples")
    sku = models.ForeignKey(SKU, null=True, blank=True, on_delete=models.PROTECT, related_name="creator_samples")
    quantity = models.DecimalField(max_digits=14, decimal_places=3, default=Decimal("1"))
    tracking_number = models.CharField(max_length=160, blank=True)
    status = models.CharField(max_length=16, choices=Status.choices, default=Status.PENDING)
    shipped_at = models.DateTimeField(null=True, blank=True)
    signed_at = models.DateTimeField(null=True, blank=True)
    notes = models.TextField(blank=True)

    class Meta:
        constraints = [models.CheckConstraint(condition=Q(quantity__gt=0), name="creator_sample_quantity_positive")]


class CreatorContent(OrganizationScopedModel):
    collaboration = models.ForeignKey(CreatorCollaboration, on_delete=models.PROTECT, related_name="contents")
    content_type = models.CharField(max_length=40, blank=True)
    url = models.URLField(max_length=2000, blank=True)
    planned_at = models.DateTimeField(null=True, blank=True)
    published_at = models.DateTimeField(null=True, blank=True)
    notes = models.TextField(blank=True)


class CreatorFollowUp(OrganizationScopedModel):
    creator = models.ForeignKey(CreatorProfile, on_delete=models.PROTECT, related_name="follow_ups")
    collaboration = models.ForeignKey(
        CreatorCollaboration, null=True, blank=True, on_delete=models.PROTECT, related_name="follow_ups"
    )
    note = models.TextField(blank=True)
    next_reminder_at = models.DateTimeField(null=True, blank=True)
    responsible_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL,
        related_name="responsible_creator_follow_ups",
    )
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL,
        related_name="created_creator_follow_ups",
    )


class CreatorAttribution(OrganizationScopedModel):
    class Source(models.TextChoices):
        UNATTRIBUTED = "unattributed", "未归因"
        MANUAL = "manual", "手工录入"
        AUTHORIZED = "authorized", "平台正式授权"

    creator = models.ForeignKey(CreatorProfile, on_delete=models.PROTECT, related_name="attributions")
    collaboration = models.ForeignKey(
        CreatorCollaboration, null=True, blank=True, on_delete=models.PROTECT, related_name="attributions"
    )
    store = models.ForeignKey(OwnStore, null=True, blank=True, on_delete=models.PROTECT, related_name="creator_attributions")
    source = models.CharField(max_length=16, choices=Source.choices)
    order_count = models.PositiveIntegerField(default=0)
    units = models.DecimalField(max_digits=14, decimal_places=3, default=Decimal("0"))
    gmv = models.DecimalField(max_digits=14, decimal_places=2, null=True, blank=True)
    currency = models.CharField(max_length=3, default="MYR")
    attributed_on = models.DateField(null=True, blank=True)
    source_reference = models.CharField(max_length=240, blank=True)
    recorded_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL,
        related_name="recorded_creator_attributions",
    )

    class Meta:
        constraints = [
            models.CheckConstraint(condition=Q(units__gte=0), name="creator_attribution_units_nonnegative"),
            models.CheckConstraint(condition=Q(gmv__isnull=True) | Q(gmv__gte=0), name="creator_attribution_gmv_nonnegative"),
        ]


class ProfitCalculationBatch(OrganizationScopedModel):
    idempotency_key = models.CharField(max_length=120)
    request_hash = models.CharField(max_length=64)
    request_snapshot = models.JSONField(default=dict)
    result = models.JSONField(default=dict)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL,
        related_name="profit_calculation_batches",
    )

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["organization", "idempotency_key"], name="uniq_org_profit_batch_idem"),
        ]


class ProfitPlan(OrganizationScopedModel):
    class Status(models.TextChoices):
        ACTIVE = "active", "有效"
        ARCHIVED = "archived", "已归档"

    source_batch = models.ForeignKey(ProfitCalculationBatch, on_delete=models.PROTECT, related_name="plans")
    sku = models.ForeignKey(SKU, null=True, blank=True, on_delete=models.PROTECT, related_name="profit_plans")
    store = models.ForeignKey(OwnStore, null=True, blank=True, on_delete=models.PROTECT, related_name="profit_plans")
    name = models.CharField(max_length=160)
    status = models.CharField(max_length=16, choices=Status.choices, default=Status.ACTIVE)
    sku_code_snapshot = models.CharField(max_length=160)
    sku_name_snapshot = models.CharField(max_length=200, blank=True)
    image_url_snapshot = models.TextField(blank=True)
    notes = models.TextField(blank=True)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL,
        related_name="created_profit_plans",
    )
    updated_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL,
        related_name="updated_profit_plans",
    )
    archived_at = models.DateTimeField(null=True, blank=True)
    archived_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL,
        related_name="archived_profit_plans",
    )

    class Meta:
        ordering = ["-updated_at", "id"]
        indexes = [models.Index(fields=["organization", "sku_code_snapshot", "status"])]


class ProfitPlanVersion(OrganizationScopedModel):
    plan = models.ForeignKey(ProfitPlan, on_delete=models.CASCADE, related_name="versions")
    batch = models.ForeignKey(ProfitCalculationBatch, on_delete=models.PROTECT, related_name="versions")
    version_number = models.PositiveIntegerField()
    input_snapshot = models.JSONField(default=dict)
    result_snapshot = models.JSONField(default=dict)
    exchange_rate_snapshot = models.JSONField(default=dict)
    rule_version = models.CharField(max_length=80)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL,
        related_name="created_profit_plan_versions",
    )

    objects = AppendOnlyManager()

    class Meta:
        ordering = ["-version_number"]
        constraints = [
            models.UniqueConstraint(fields=["plan", "version_number"], name="uniq_profit_plan_version_number"),
        ]

    def save(self, *args, **kwargs):
        if not self._state.adding:
            raise ValidationError("利润方案历史版本不可修改")
        return super().save(*args, **kwargs)

    def delete(self, *args, **kwargs):
        raise ValidationError("利润方案历史版本不可单独删除")


class TikTokShopOAuthState(TimeStampedModel):
    """Stores a single-use hash only; the raw OAuth state never reaches the database."""

    organization = models.ForeignKey(Organization, on_delete=models.CASCADE, related_name="tiktok_oauth_states")
    state_hash = models.CharField(max_length=128, unique=True)
    redirect_uri = models.URLField(max_length=1000)
    region = models.CharField(max_length=8, default="MY")
    expires_at = models.DateTimeField()
    used_at = models.DateTimeField(null=True, blank=True)
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL)


class TikTokShopConnection(OrganizationScopedModel):
    class Status(models.TextChoices):
        CONNECTED = "connected", "已授权"
        EXPIRED = "expired", "已过期"
        DISCONNECTED = "disconnected", "已解绑"
        ERROR = "error", "授权异常"

    label = models.CharField("店铺备注名称", max_length=120, blank=True)
    region = models.CharField("市场", max_length=8, default="MY")
    open_id = models.CharField("TikTok 授权主体", max_length=200)
    shop_id = models.CharField("店铺 ID", max_length=200, blank=True)
    shop_name = models.CharField("店铺名称", max_length=200, blank=True)
    shop_cipher = models.CharField("店铺加密标识", max_length=260, blank=True)
    seller_type = models.CharField("授权主体类型", max_length=40, blank=True)
    access_token_encrypted = models.TextField("Access Token 密文", blank=True)
    refresh_token_encrypted = models.TextField("Refresh Token 密文", blank=True)
    access_token_expires_at = models.DateTimeField(null=True, blank=True)
    refresh_token_expires_at = models.DateTimeField(null=True, blank=True)
    granted_scopes = models.JSONField("授权范围", default=list, blank=True)
    status = models.CharField(max_length=16, choices=Status.choices, default=Status.CONNECTED)
    last_error = models.CharField(max_length=500, blank=True)
    authorized_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL)
    authorized_at = models.DateTimeField(null=True, blank=True)
    disconnected_at = models.DateTimeField(null=True, blank=True)
    store = models.ForeignKey(OwnStore, null=True, blank=True, on_delete=models.PROTECT, related_name="tiktok_connections")

    class Meta:
        verbose_name = "TikTok Shop 授权店铺"
        verbose_name_plural = "TikTok Shop 授权店铺"
        constraints = [models.UniqueConstraint(fields=["organization", "open_id", "shop_id"], name="uniq_tiktok_connection_shop")]


class TikTokShopSyncRun(OrganizationScopedModel):
    class Resource(models.TextChoices):
        PRODUCTS = "products", "商品"
        ORDERS = "orders", "订单"
        INVENTORY = "inventory", "库存"
        SHOP = "shop", "店铺信息"

    class Status(models.TextChoices):
        QUEUED = "queued", "已排队"
        RUNNING = "running", "同步中"
        COMPLETED = "completed", "已完成"
        FAILED = "failed", "失败"

    connection = models.ForeignKey(TikTokShopConnection, on_delete=models.PROTECT, related_name="sync_runs")
    resource = models.CharField(max_length=20, choices=Resource.choices)
    status = models.CharField(max_length=16, choices=Status.choices, default=Status.QUEUED)
    summary = models.JSONField(default=dict, blank=True)
    error_message = models.CharField(max_length=500, blank=True)
    requested_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL)
    started_at = models.DateTimeField(null=True, blank=True)
    finished_at = models.DateTimeField(null=True, blank=True)


class AlphaShopConfig(OrganizationScopedModel):
    """Per-organization AlphaShop credentials, encrypted at rest.

    The key material is deliberately kept in write-only API fields and is
    never included in audit data or serialized back to the browser.
    """

    access_key_encrypted = models.TextField(blank=True)
    secret_key_encrypted = models.TextField(blank=True)
    api_base_url = models.URLField(max_length=1000, default="https://api.alphashop.cn")
    enabled = models.BooleanField(default=True)
    analysis_provider = models.ForeignKey(
        "AIProviderConfig", null=True, blank=True, on_delete=models.SET_NULL,
        related_name="alphashop_selection_configs", verbose_name="选品分析模型",
    )
    analysis_enabled = models.BooleanField("启用选品大模型分析", default=False)
    configured_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL,
        related_name="configured_alphashop_connections",
    )
    last_configured_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        verbose_name = "AlphaShop 选品接口配置"
        verbose_name_plural = "AlphaShop 选品接口配置"
        constraints = [models.UniqueConstraint(fields=["organization"], name="uniq_alphashop_config_org")]


class AIProviderConfig(OrganizationScopedModel):
    name = models.CharField(max_length=120)
    api_base_url = models.URLField(max_length=1000)
    model_name = models.CharField(max_length=160)
    api_key_encrypted = models.TextField()
    default_parameters = models.JSONField(default=dict, blank=True)
    timeout_seconds = models.PositiveIntegerField(default=45)
    max_retries = models.PositiveSmallIntegerField(default=2)
    enabled = models.BooleanField(default=True)

    class Meta:
        verbose_name = "大模型服务配置"
        verbose_name_plural = "大模型服务配置"
        constraints = [models.UniqueConstraint(fields=["organization", "name"], name="uniq_ai_provider_name")]


class AIInvocationLog(OrganizationScopedModel):
    provider = models.ForeignKey(AIProviderConfig, null=True, blank=True, on_delete=models.SET_NULL, related_name="invocations")
    feature = models.CharField(max_length=60)
    model_name = models.CharField(max_length=160, blank=True)
    status = models.CharField(max_length=20)
    attempts = models.PositiveSmallIntegerField(default=0)
    latency_ms = models.PositiveIntegerField(default=0)
    input_tokens = models.PositiveIntegerField(null=True, blank=True)
    output_tokens = models.PositiveIntegerField(null=True, blank=True)
    error_code = models.CharField(max_length=80, blank=True)
    error_message = models.CharField(max_length=500, blank=True)
    requested_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL)

    class Meta:
        ordering = ["-created_at"]


class AIRecommendation(OrganizationScopedModel):
    class Kind(models.TextChoices):
        INVENTORY_FORECAST = "inventory_forecast", "库存预测"
        REPLENISHMENT = "replenishment", "补货建议"
        PRODUCT_ANALYSIS = "product_analysis", "商品分析"
        COPYWRITING = "copywriting", "文案生成"

    class Status(models.TextChoices):
        PROPOSED = "proposed", "待确认"
        CONFIRMED = "confirmed", "已确认"
        REJECTED = "rejected", "已拒绝"

    provider = models.ForeignKey(AIProviderConfig, null=True, blank=True, on_delete=models.SET_NULL)
    kind = models.CharField(max_length=40, choices=Kind.choices)
    input_data = models.JSONField(default=dict, blank=True)
    proposal = models.JSONField(default=dict, blank=True)
    status = models.CharField(max_length=16, choices=Status.choices, default=Status.PROPOSED)
    confirmed_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="confirmed_ai_recommendations")
    confirmed_at = models.DateTimeField(null=True, blank=True)
    rejection_reason = models.CharField(max_length=240, blank=True)


class AuditLog(OrganizationScopedModel):
    actor = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL)
    action = models.CharField(max_length=80)
    object_type = models.CharField(max_length=80)
    object_id = models.CharField(max_length=64)
    before = models.JSONField(default=dict, blank=True)
    after = models.JSONField(default=dict, blank=True)
    request_id = models.CharField(max_length=80, blank=True)
    ip_address = models.GenericIPAddressField(null=True, blank=True)
    occurred_at = models.DateTimeField(auto_now_add=True)

    objects = AppendOnlyManager()

    class Meta:
        ordering = ["-occurred_at"]

    def save(self, *args, **kwargs):
        if not self._state.adding:
            raise ValidationError("审计日志不可修改")
        return super().save(*args, **kwargs)

    def delete(self, *args, **kwargs):
        raise ValidationError("审计日志不可删除")


class LocalImport(OrganizationScopedModel):
    class Status(models.TextChoices):
        COMPLETED = "completed", "已完成"

    warehouse = models.ForeignKey(Warehouse, on_delete=models.PROTECT, related_name="local_imports", verbose_name="仓库")
    idempotency_key = models.CharField("幂等键", max_length=160)
    source_version = models.PositiveIntegerField("来源版本", default=0)
    source_hash = models.CharField("来源校验值", max_length=64)
    status = models.CharField("状态", max_length=16, choices=Status.choices, default=Status.COMPLETED)
    summary = models.JSONField("导入摘要", default=dict)
    mapping = models.JSONField("字段映射", default=dict)
    warnings = models.JSONField("警告信息", default=list)
    imported_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="erp_local_imports",
        verbose_name="导入人",
    )
    imported_at = models.DateTimeField("导入时间", auto_now_add=True)

    objects = AppendOnlyManager()

    class Meta:
        verbose_name = "本地导入记录"
        verbose_name_plural = "本地导入记录"
        ordering = ["-imported_at", "-created_at"]
        constraints = [
            models.UniqueConstraint(
                fields=["organization"],
                name="uniq_org_local_import",
            ),
            models.UniqueConstraint(
                fields=["organization", "idempotency_key"],
                name="uniq_org_local_import_idem",
            ),
            models.UniqueConstraint(
                fields=["organization", "source_hash"],
                name="uniq_org_local_import_hash",
            ),
        ]

    def save(self, *args, **kwargs):
        if not self._state.adding:
            raise ValidationError("本机迁移报告不可修改")
        return super().save(*args, **kwargs)

    def delete(self, *args, **kwargs):
        raise ValidationError("本机迁移报告不可删除")


# Registered here so the existing erp app owns the isolated scheduling tables.
from .scheduling_models import (ScheduleTerm, ScheduleParticipant, TimetableEvidence,
    TimetableImport, TimetableRecognitionJob, MemberWeekPlan, MemberWeekPlanVersion,
    WorkScheduleCell, ScheduleOverride, ScheduleMutation)
from .market_models import MarketWorkspace, MarketStrategy, MarketSnapshot, SKUMarketProfile

from .wms_models import (  # noqa: F401,E402
    WmsInventoryBatch, WmsInventoryConnection, WmsInventoryRow, WmsSkuMapping, WmsWarehouseBinding,
)
