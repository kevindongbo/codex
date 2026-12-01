from collections import Counter, defaultdict
from datetime import timedelta

from django.db.models import Q, Sum
from django.utils import timezone

from .models import SalesOrder, SalesOrderLine, StockReservation
from .wms_client import ORDERS, WmsError

ORDER_DAYS = 30
ORDER_PAGE_SIZE = 300
ORDER_MAX_PAGES = 30
PENDING_WMS_STATUSES = {1, 2, 3, 4, 5, 6}
TERMINAL_WMS_STATUSES = {7: SalesOrder.Status.SHIPPED, 9: SalesOrder.Status.CANCELLED}
ERP_TERMINAL_STATUSES = set(TERMINAL_WMS_STATUSES.values())


def _string(value, max_length=160):
    if value is None:
        return ""
    if type(value) in (str, int) and len(str(value)) <= max_length:
        return str(value)
    raise WmsError("invalid_order_data")


def _number(value, lower, upper):
    if isinstance(value, str) and len(value) <= 10 and value.isascii() and value.isdecimal():
        value = int(value)
    if type(value) is not int or not lower <= value <= upper:
        raise WmsError("invalid_order_data")
    return value


def _order(item):
    items = item.get("skuList")
    if items is not None and not isinstance(items, list):
        raise WmsError("invalid_order_data")
    quantities = Counter()
    for line in items or []:
        if not isinstance(line, dict) or not (sku := _string(line.get("sku"))) or not sku.strip():
            raise WmsError("invalid_order_data")
        quantities[sku] += _number(line.get("num"), 1, 2**31 - 1)
    return {
        "wms_number": _string(item.get("orderNo")),
        "erp_reference": _string(item.get("erpNo")),
        "platform_number": _string(item.get("platformOrderNo")),
        "status": _number(item.get("status"), 0, 32767),
        "intercept": _number(item.get("interceptStatus") or 0, 0, 32767),
        "quantities": dict(quantities),
    }


def pull_orders(external_code, fetch, *, deadline):
    end = timezone.localtime()
    start = end - timedelta(days=ORDER_DAYS)
    window = {
        "beginTime": start.strftime("%Y-%m-%d %H:%M:%S"),
        "endTime": end.strftime("%Y-%m-%d %H:%M:%S"),
    }
    orders, seen = [], set()
    expected = None
    processed = 0
    for number in range(1, ORDER_MAX_PAGES + 1):
        if timezone.now() >= deadline:
            raise WmsError("order_sync_timeout")
        page, request_id = fetch(ORDERS, dict(window, pageNo=number, pageSize=ORDER_PAGE_SIZE))
        if not isinstance(page, dict) or not isinstance(page.get("rows"), list):
            raise WmsError("invalid_order_page", request_id)
        rows = page["rows"]
        size = _number(page.get("pageSize"), 1, 300)
        pages = _number(page.get("totalPage"), 0, 2**31 - 1)
        total = _number(page.get("totalSize"), 0, 2**31 - 1)
        if pages > ORDER_MAX_PAGES:
            raise WmsError("order_page_limit", request_id)
        if (
            _number(page.get("pageNo"), 1, ORDER_MAX_PAGES) != number
            or (pages != (total + size - 1) // size and (total or pages != 1))
            or (expected is not None and expected != (size, pages, total))
            or len(rows) != min(size, total - processed)
        ):
            raise WmsError("inconsistent_order_pages", request_id)
        expected = (size, pages, total)
        processed += len(rows)
        for item in rows:
            if not isinstance(item, dict) or not (warehouse := _string(item.get("warehouse"), 80)):
                raise WmsError("invalid_order_data", request_id)
            if warehouse != external_code:
                continue
            order = _order(item)
            if not order["wms_number"] or order["wms_number"] in seen:
                raise WmsError("duplicate_or_missing_order", request_id)
            seen.add(order["wms_number"])
            orders.append(order)
        if number >= pages:
            return {"from": start.isoformat(), "to": end.isoformat(), "orders": orders}
    raise WmsError("order_page_limit")


def _line_result(order, erp_order, conflict, line, sku, quantity, reserved):
    if conflict:
        return "order_conflict"
    if erp_order is None:
        return "missing_erp_order"
    if sku is None:
        return "missing_sku"
    if line is None:
        return "missing_erp_line"
    if quantity != line.quantity:
        return "quantity_difference"
    expected = TERMINAL_WMS_STATUSES.get(order["status"])
    if expected:
        if erp_order.status != expected or reserved or (expected == "shipped" and line.quantity_shipped != quantity):
            return "status_difference"
        return "terminal_match"
    if order["status"] not in PENDING_WMS_STATUSES or order["intercept"]:
        return "review_status"
    if erp_order.status in ERP_TERMINAL_STATUSES:
        return "status_difference"
    return "reservation_candidate" if reserved == quantity else "reservation_difference"


def reconcile_orders(binding, inventory):
    external_orders = binding.order_snapshot.get("orders", [])
    sku_codes = {
        row["external_sku"]: row["erp_sku"] for row in inventory
        if row["status"] in {"matched", "difference", "missing_balance"}
    }
    scope = {"organization_id": binding.organization_id, "warehouse_id": binding.warehouse_id}
    reservations = StockReservation.objects.filter(
        **scope, status=StockReservation.Status.ACTIVE, order_line__order__warehouse_id=binding.warehouse_id,
        order_line__order__organization_id=binding.organization_id,
    ).values("order_line__order_id", "sku__code").annotate(total=Sum("quantity")).order_by()
    reserved_by_order = defaultdict(dict)
    for row in reservations:
        reserved_by_order[row["order_line__order_id"]][row["sku__code"]] = row["total"]
    erp_orders = list(SalesOrder.objects.filter(**scope).filter(
        Q(number__in={item["erp_reference"] for item in external_orders if item["erp_reference"]})
        | Q(external_ref__in={item["platform_number"] for item in external_orders if item["platform_number"]})
        | Q(pk__in=reserved_by_order),
    ))
    by_number = {order.number: order for order in erp_orders}
    by_platform = {order.external_ref: order for order in erp_orders if order.external_ref}
    lines = {
        (line.order_id, line.sku.code): line for line in SalesOrderLine.objects.filter(
            order_id__in=[order.pk for order in erp_orders], sku__isnull=False,
        ).select_related("sku")
    }
    matches = [
        {match for match in (by_number.get(order["erp_reference"]), by_platform.get(order["platform_number"])) if match}
        for order in external_orders
    ]
    match_counts = Counter(match.pk for candidates in matches for match in candidates)
    results = []
    for order, candidates in zip(external_orders, matches):
        conflict = len(candidates) > 1 or any(match_counts[match.pk] > 1 for match in candidates)
        erp_order = next(iter(candidates)) if candidates and not conflict else None
        erp_reservations = reserved_by_order.get(erp_order.pk, {}) if erp_order else {}
        covered = set()
        if not order["quantities"]:
            results.append({
                "wms_number": order["wms_number"], "platform_number": order["platform_number"],
                "erp_number": erp_order.number if erp_order else "",
                "wms_status": order["status"], "erp_status": erp_order.status if erp_order else "",
                "wms_sku": None, "erp_sku": None, "wms_ordered": None, "erp_reserved": None,
                "result": "order_conflict" if conflict else "missing_wms_items",
            })
        for external_sku, quantity in order["quantities"].items():
            sku = sku_codes.get(external_sku)
            covered.add(sku)
            line = lines.get((erp_order.pk, sku)) if erp_order else None
            reserved = erp_reservations.get(sku, 0)
            results.append({
                "wms_number": order["wms_number"], "platform_number": order["platform_number"],
                "erp_number": erp_order.number if erp_order else "",
                "wms_status": order["status"], "erp_status": erp_order.status if erp_order else "",
                "wms_sku": external_sku, "erp_sku": sku, "wms_ordered": quantity,
                "erp_reserved": str(reserved) if erp_order and sku else None,
                "result": _line_result(order, erp_order, conflict, line, sku, quantity, reserved),
            })
        for sku, reserved in erp_reservations.items():
            if sku not in covered:
                results.append(_erp_reservation_row(erp_order, sku, reserved, order))
    for erp_order in erp_orders:
        if erp_order.pk in match_counts:
            continue
        for sku, reserved in reserved_by_order.get(erp_order.pk, {}).items():
            results.append(_erp_reservation_row(erp_order, sku, reserved))
    return results


def _erp_reservation_row(erp_order, sku, reserved, order=None):
    return {
        "wms_number": order["wms_number"] if order else "",
        "platform_number": erp_order.external_ref, "erp_number": erp_order.number,
        "wms_status": order["status"] if order else None, "erp_status": erp_order.status,
        "wms_sku": None, "erp_sku": sku, "wms_ordered": None, "erp_reserved": str(reserved),
        "result": "missing_wms_line" if order else "missing_wms_order",
    }
