"""Authorization, immutable inventory snapshots, and read-only ERP reconciliation."""
import logging
import time
from collections import Counter
from datetime import datetime, timedelta, timezone as utc_timezone

from django.core.exceptions import ImproperlyConfigured, ValidationError
from django.db import transaction
from django.utils import timezone

from .models import Organization, SKU, StockBalance
from .secure_config import decrypt_secret, encrypt_secret
from .services import write_audit
from .wms_client import INVENTORY, WAREHOUSES, WmsClient, WmsError
from .wms_models import WmsInventoryBatch, WmsInventoryConnection, WmsInventoryRow, WmsSkuMapping, WmsWarehouseBinding
from .wms_orders import pull_orders

logger = logging.getLogger(__name__)
PAGE_SIZE = 50
MAX_PAGES = 200
LEASE = timedelta(minutes=15)
REFRESH_MARGIN = timedelta(minutes=5)
TRANSIENT_CODES = {"network", "-1", "1", "10017", "10018", "http_429", "http_500", "http_502", "http_503", "http_504"}
QUANTITIES = {
    "total": "totalNum", "available": "availableNum", "locked": "lockedNum", "non_good": "nonGoodNum",
    "in_transit": "onTheWayNum", "pending_listing": "pendingListingNum",
}


def _unsigned(value, maximum=2**63 - 1):
    if type(value) is int and 0 <= value <= maximum:
        return value
    if isinstance(value, str) and value.isascii() and value.isdecimal() and len(value) <= 19:
        number = int(value)
        if number <= maximum:
            return number
    raise WmsError("invalid_response")


def _expiry(value, *, now, max_duration):
    # WMS documents the fields as expiration times without a wire unit.
    # Accept plausible Unix seconds/milliseconds or TTL seconds/milliseconds.
    number = _unsigned(value)
    timestamp = now.timestamp()
    for candidate in (number, number / 1000):
        if timestamp < candidate <= timestamp + max_duration:
            return datetime.fromtimestamp(candidate, tz=utc_timezone.utc)
    if 946684800 <= number < 4102444800 or 946684800000 <= number < 4102444800000:
        raise WmsError("invalid_expiry")
    for candidate in (number, number / 1000):
        if 0 < candidate <= max_duration:
            return now + timedelta(seconds=candidate)
    raise WmsError("invalid_expiry")


def _credential(function, value):
    try:
        return function(value)
    except (ImproperlyConfigured, ValidationError):
        raise WmsError("credential_config") from None


def _authorization_fields(data):
    if not isinstance(data, dict):
        raise WmsError("invalid_response")
    user_id = data.get("userId")
    if type(user_id) not in (str, int) or not str(user_id).isascii() or not str(user_id).isdecimal() or len(str(user_id)) > 80:
        raise WmsError("invalid_response")
    access, refresh = data.get("accessToken"), data.get("refreshToken")
    if not all(isinstance(x, str) and x.strip() and len(x) <= 4096 for x in (access, refresh)):
        raise WmsError("invalid_response")
    now = timezone.now()
    return {
        "user_id": str(user_id),
        "access_token_encrypted": _credential(encrypt_secret, access),
        "refresh_token_encrypted": _credential(encrypt_secret, refresh),
        "access_expires_at": _expiry(data.get("expireIn"), now=now, max_duration=2 * 86400),
        "refresh_expires_at": _expiry(data.get("refreshExpireIn"), now=now, max_duration=10 * 366 * 86400),
        "needs_authorization": False,
    }


def connect(*, organization, email, token, actor):
    _credential(encrypt_secret, "configuration check")
    client = WmsClient()
    with transaction.atomic():
        Organization.objects.select_for_update(no_key=True).get(pk=organization.pk)
        current = WmsInventoryConnection.objects.select_for_update().filter(organization=organization).first()
        fields = _authorization_fields(client.authorize(email, token))
        if current and current.user_id != fields["user_id"]:
            raise WmsError("different_oms_account")
        connection, _ = WmsInventoryConnection.objects.update_or_create(organization=organization, defaults=fields)
        write_audit(organization=organization, actor=actor, action="wms.authorize", instance=connection)
    return connection


def _access(connection_id, client, rejected_token=None):
    with transaction.atomic():
        connection = WmsInventoryConnection.objects.select_for_update().get(pk=connection_id)
        now = timezone.now()
        if connection.needs_authorization:
            raise WmsError("reauthorization_required")
        access = _credential(decrypt_secret, connection.access_token_encrypted)
        if connection.access_expires_at > now + REFRESH_MARGIN and access != rejected_token:
            return connection.user_id, access
        if connection.refresh_expires_at <= now:
            raise WmsError("reauthorization_required")
        refresh = _credential(decrypt_secret, connection.refresh_token_encrypted)
        fields = _authorization_fields(client.refresh(connection.user_id, refresh))
        if fields["user_id"] != connection.user_id:
            raise WmsError("different_oms_account")
        for name, value in fields.items():
            setattr(connection, name, value)
        connection.save(update_fields=[*fields, "updated_at"])
        return connection.user_id, _credential(decrypt_secret, connection.access_token_encrypted)


def query(connection, client, path, body):
    rejected = None
    try:
        for attempt in range(4):
            try:
                user_id, token = _access(connection.pk, client, rejected)
                try:
                    return client.query(path, user_id=user_id, access_token=token, body=body)
                except WmsError as exc:
                    if exc.code == "10002" and rejected is None:
                        rejected = token
                        continue
                    raise
            except WmsError as exc:
                if exc.code not in TRANSIENT_CODES or attempt == 3:
                    raise
                time.sleep(0.5 * (2**attempt))
        raise WmsError("10002")
    except WmsError as exc:
        if exc.code in {"10003", "10009", "reauthorization_required"}:
            WmsInventoryConnection.objects.filter(pk=connection.pk, updated_at=connection.updated_at).update(
                needs_authorization=True,
            )
        raise


def authorized_warehouses(connection, client, codes=None):
    data, request_id = query(connection, client, WAREHOUSES, {"codeList": codes} if codes else {})
    if not isinstance(data, list):
        raise WmsError("invalid_response", request_id)
    warehouses = {}
    for row in data:
        if not isinstance(row, dict):
            raise WmsError("invalid_response", request_id)
        code, name = row.get("code"), row.get("name")
        if not isinstance(code, str) or not code.strip() or len(code) > 80 or code in warehouses:
            raise WmsError("invalid_response", request_id)
        if row.get("isAuth") is False:
            continue
        warehouses[code] = name[:160] if isinstance(name, str) else code
    return warehouses


def _row(batch, item, request_id):
    if not isinstance(item, dict):
        raise WmsError("invalid_response", request_id)
    sku = item.get("sku")
    sku_no = item.get("skuNo") or ""
    if not isinstance(sku, str) or not sku.strip() or len(sku) > 160:
        raise WmsError("invalid_response", request_id)
    if not isinstance(sku_no, str) or len(sku_no) > 160:
        raise WmsError("invalid_response", request_id)
    error = bool(item.get("errorMsg"))
    values = {}
    for key, wire_name in QUANTITIES.items():
        value = item.get(wire_name)
        if error or (value is None and key in {"in_transit", "pending_listing"}):
            values[key] = None
        else:
            try:
                values[key] = _unsigned(value)
            except WmsError:
                raise WmsError("invalid_quantity", request_id) from None
    return WmsInventoryRow(batch=batch, external_sku=sku, external_sku_no=sku_no, error=error, **values)


def _pull(binding, batch):
    client = WmsClient()
    connection = binding.connection
    if binding.external_code not in authorized_warehouses(connection, client, [binding.external_code]):
        raise WmsError("warehouse_not_authorized")
    all_rows = {}
    expected = None
    for number in range(1, MAX_PAGES + 1):
        if timezone.now() >= batch.started_at + LEASE - timedelta(minutes=1):
            raise WmsError("sync_timeout")
        data, request_id = query(connection, client, INVENTORY, {
            "warehouse": binding.external_code, "pageNo": number, "pageSize": PAGE_SIZE,
        })
        page = data.get("page") if isinstance(data, dict) else None
        if not isinstance(page, dict) or not isinstance(page.get("rows"), list):
            raise WmsError("invalid_page", request_id)
        size = _unsigned(page.get("pageSize"), 300)
        pages = _unsigned(page.get("totalPage"), MAX_PAGES)
        total = _unsigned(page.get("totalSize"), MAX_PAGES * 300)
        rows = page["rows"]
        if not size or _unsigned(page.get("pageNo")) != number or len(rows) > size:
            raise WmsError("invalid_page", request_id)
        if (total and pages != (total + size - 1) // size) or (not total and pages not in (0, 1)):
            raise WmsError("invalid_page", request_id)
        if expected is None:
            expected = (size, pages, total)
        if expected != (size, pages, total) or len(rows) != min(size, total - len(all_rows)):
            raise WmsError("inconsistent_pages", request_id)
        for item in rows:
            row = _row(batch, item, request_id)
            if row.external_sku in all_rows:
                raise WmsError("duplicate_sku", request_id)
            all_rows[row.external_sku] = row
        if number >= pages:
            return list(all_rows.values()), number, request_id
    raise WmsError("too_many_pages")


def _active_batch(binding):
    return binding.batches.filter(status__in=[
        WmsInventoryBatch.Status.QUEUED, WmsInventoryBatch.Status.RUNNING,
    ]).first()


@transaction.atomic
def queue_inventory(binding_id):
    binding = WmsWarehouseBinding.objects.select_for_update().get(pk=binding_id)
    if not binding.enabled or not binding.warehouse.active:
        raise WmsError("binding_disabled")
    return _active_batch(binding) or WmsInventoryBatch.objects.create(
        organization=binding.organization, binding=binding, source="manual",
    )


@transaction.atomic
def _claim(binding_id, source):
    binding = WmsWarehouseBinding.objects.select_for_update(of=("self",)).select_related("connection", "warehouse").get(
        pk=binding_id,
    )
    if not binding.enabled or not binding.warehouse.active:
        raise WmsError("binding_disabled")
    now = timezone.now()
    batch = _active_batch(binding)
    if batch and batch.status == WmsInventoryBatch.Status.RUNNING:
        if now < batch.started_at + LEASE:
            raise WmsError("sync_running")
        batch.status = WmsInventoryBatch.Status.FAILED
        batch.error_code = "sync_timeout"
        batch.finished_at = now
        batch.save(update_fields=["status", "error_code", "finished_at", "updated_at"])
        batch = None
    if batch is None:
        batch = WmsInventoryBatch.objects.create(organization=binding.organization, binding=binding, source=source)
    batch.status = WmsInventoryBatch.Status.RUNNING
    batch.started_at = now
    batch.save(update_fields=["status", "started_at", "updated_at"])
    return binding, batch


@transaction.atomic
def _publish(binding_id, batch, rows, pages, request_id, order_snapshot):
    binding = WmsWarehouseBinding.objects.select_for_update().get(pk=binding_id)
    batch.refresh_from_db()
    if (
        batch.status != WmsInventoryBatch.Status.RUNNING or not binding.enabled or not binding.warehouse.active
        or timezone.now() >= batch.started_at + LEASE
    ):
        raise WmsError("sync_superseded")
    WmsInventoryRow.objects.bulk_create(rows, batch_size=500)
    batch.status = WmsInventoryBatch.Status.COMPLETE
    batch.finished_at = timezone.now()
    batch.page_count = pages
    batch.row_count = len(rows)
    batch.request_id = request_id
    batch.save(update_fields=["status", "finished_at", "page_count", "row_count", "request_id", "updated_at"])
    binding.current_batch = batch
    binding.order_snapshot = order_snapshot
    binding.save(update_fields=["current_batch", "order_snapshot", "updated_at"])


def _pull_order_snapshot(binding, batch):
    client = WmsClient()
    try:
        return pull_orders(
            binding.external_code,
            lambda path, body: query(binding.connection, client, path, body),
            deadline=min(timezone.now() + timedelta(minutes=2), batch.started_at + LEASE - timedelta(minutes=2)),
        )
    except WmsError as exc:
        return {"error": exc.code, "request_id": exc.request_id}


def pull_inventory(binding_id, *, source):
    binding, batch = _claim(binding_id, source)
    try:
        rows, pages, request_id = _pull(binding, batch)
        order_snapshot = _pull_order_snapshot(binding, batch)
        _publish(binding.pk, batch, rows, pages, request_id, order_snapshot)
    except Exception as exc:
        error = exc if isinstance(exc, WmsError) else WmsError("internal_error")
        WmsInventoryBatch.objects.filter(pk=batch.pk, status=WmsInventoryBatch.Status.RUNNING).update(
            status=WmsInventoryBatch.Status.FAILED, finished_at=timezone.now(),
            error_code=error.code, request_id=error.request_id,
        )
        if not isinstance(exc, WmsError):
            logger.error("WMS sync failed for batch %s (%s)", batch.pk, type(exc).__name__)
        raise error from None
    return batch


def reconciliation(binding):
    if not binding.current_batch_id:
        return []
    organization = binding.organization
    sku_by_code = {sku.code: sku for sku in SKU.objects.filter(organization=organization).select_related("product")}
    sku_by_id = {sku.pk: sku for sku in sku_by_code.values()}
    overrides = dict(WmsSkuMapping.objects.filter(organization=organization, connection=binding.connection).values_list(
        "external_sku", "sku_id",
    ))
    balances = {balance.sku_id: balance for balance in StockBalance.objects.filter(
        organization=organization, warehouse=binding.warehouse,
    )}
    pairs = []
    for row in binding.current_batch.rows.order_by("external_sku"):
        sku = sku_by_id.get(overrides[row.external_sku]) if row.external_sku in overrides else sku_by_code.get(row.external_sku)
        pairs.append((row, sku))
    counts = Counter(sku.pk for _, sku in pairs if sku is not None)
    seen = set()

    def format_row(row, sku, status, balance):
        return {
            "external_sku": row.external_sku if row else None,
            "external_sku_no": row.external_sku_no if row else "",
            "erp_sku": sku.code if sku else None,
            "status": status,
            "wms": {field: getattr(row, field) for field in QUANTITIES} if row else None,
            "erp": {
                "on_hand": str(balance.on_hand), "reserved": str(balance.reserved), "available": str(balance.available),
            } if balance else None,
        }

    result = []
    for row, sku in pairs:
        balance = balances.get(sku.pk) if sku else None
        if sku:
            seen.add(sku.pk)
        if row.error:
            status = "upstream_error"
        elif sku is None:
            status = "unmatched"
        elif not sku.active or sku.product.status != "active":
            status = "inactive_sku"
        elif counts[sku.pk] > 1:
            status = "mapping_conflict"
        elif balance is None:
            status = "missing_balance"
        elif balance.on_hand != row.total or balance.available != row.available or balance.reserved != row.locked:
            status = "difference"
        else:
            status = "matched"
        result.append(format_row(row, sku, status, balance))
    for sku_id in sorted(balances.keys() - seen, key=lambda pk: str(pk)):
        result.append(format_row(None, sku_by_id.get(sku_id), "missing_wms", balances[sku_id]))
    return result
