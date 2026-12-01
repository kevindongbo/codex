from django.db import models

from .models import OrganizationScopedModel


class WmsInventoryConnection(OrganizationScopedModel):
    # The first release supports one provider configuration per organization.
    user_id = models.CharField(max_length=80)
    access_token_encrypted = models.TextField()
    refresh_token_encrypted = models.TextField()
    access_expires_at = models.DateTimeField()
    refresh_expires_at = models.DateTimeField()
    needs_authorization = models.BooleanField(default=False)

    class Meta:
        constraints = [models.UniqueConstraint(fields=["organization"], name="wms_one_connection_per_org")]


class WmsWarehouseBinding(OrganizationScopedModel):
    connection = models.ForeignKey(WmsInventoryConnection, on_delete=models.PROTECT, related_name="bindings")
    warehouse = models.ForeignKey("erp.Warehouse", on_delete=models.PROTECT)
    external_code = models.CharField(max_length=80)
    enabled = models.BooleanField(default=True)
    order_snapshot = models.JSONField(default=dict, blank=True)
    current_batch = models.ForeignKey(
        "erp.WmsInventoryBatch", null=True, blank=True, on_delete=models.SET_NULL, related_name="+",
    )

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["connection", "external_code"], name="wms_unique_external_warehouse"),
            models.UniqueConstraint(fields=["warehouse"], condition=models.Q(enabled=True), name="wms_unique_enabled_warehouse"),
        ]


class WmsSkuMapping(OrganizationScopedModel):
    connection = models.ForeignKey(WmsInventoryConnection, on_delete=models.PROTECT)
    external_sku = models.CharField(max_length=160)
    sku = models.ForeignKey("erp.SKU", on_delete=models.PROTECT)

    class Meta:
        constraints = [models.UniqueConstraint(fields=["connection", "external_sku"], name="wms_unique_external_sku")]


class WmsInventoryBatch(OrganizationScopedModel):
    class Status(models.TextChoices):
        QUEUED = "queued", "待同步"
        RUNNING = "running", "进行中"
        COMPLETE = "complete", "完成"
        FAILED = "failed", "失败"

    binding = models.ForeignKey(WmsWarehouseBinding, on_delete=models.PROTECT, related_name="batches")
    status = models.CharField(max_length=10, choices=Status.choices, default=Status.QUEUED)
    source = models.CharField(max_length=12)
    started_at = models.DateTimeField(null=True)
    finished_at = models.DateTimeField(null=True)
    page_count = models.PositiveIntegerField(default=0)
    row_count = models.PositiveIntegerField(default=0)
    error_code = models.CharField(max_length=40, blank=True)
    request_id = models.CharField(max_length=80, blank=True)

    class Meta:
        indexes = [models.Index(fields=["binding", "-created_at"], name="wms_binding_latest_idx")]
        constraints = [
            models.UniqueConstraint(
                fields=["binding"], condition=models.Q(status__in=["queued", "running"]), name="wms_one_running_batch",
            ),
        ]


class WmsInventoryRow(models.Model):
    batch = models.ForeignKey(WmsInventoryBatch, on_delete=models.CASCADE, related_name="rows")
    external_sku = models.CharField(max_length=160)
    external_sku_no = models.CharField(max_length=160, blank=True)
    total = models.PositiveBigIntegerField(null=True)
    available = models.PositiveBigIntegerField(null=True)
    locked = models.PositiveBigIntegerField(null=True)
    non_good = models.PositiveBigIntegerField(null=True)
    in_transit = models.PositiveBigIntegerField(null=True)
    pending_listing = models.PositiveBigIntegerField(null=True)
    error = models.BooleanField(default=False)

    class Meta:
        constraints = [models.UniqueConstraint(fields=["batch", "external_sku"], name="wms_one_sku_in_batch")]
