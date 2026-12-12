"""Shared store matching and event-time scopes for ERP reports."""
from collections import defaultdict
from unicodedata import normalize

from django.db.models import Count, DecimalField, ExpressionWrapper, F, Q, Sum

from .models import OwnStore, SalesOrder, SalesOrderLine, Shipment, ShipmentLine, ReturnReceipt, ReturnReceiptLine


def name_key(value):
    # Preserve Chinese/Cyrillic letters. Do not infer an identity from an ambiguous key.
    return "".join(c for c in normalize("NFKC", value or "").casefold() if c.isalnum())


def store_index(stores):
    groups = defaultdict(list)
    for store in stores:
        groups[name_key(store.name)].append(store.pk)
    return {key: ids[0] for key, ids in groups.items() if key and len(ids) == 1}


def order_scope(organization, store_id):
    orders = SalesOrder.objects.filter(organization=organization)
    if not store_id:
        return orders
    stores = list(OwnStore.objects.filter(organization=organization).only("id", "name"))
    selected = next((store for store in stores if str(store.pk) == str(store_id)), None)
    if selected is None:
        raise ValueError("店铺不存在或不属于当前组织")
    index = store_index(stores)
    # Match distinct names, not every historical order ID.
    names = [name for name in orders.order_by().values_list("store", flat=True).distinct()
             if index.get(name_key(name)) == selected.pk]
    return orders.filter(store__in=names)


def period_events(organization, warehouse_ids, window, store_id=None):
    """Each fact has its own date and warehouse. A shipment may follow a prior-period order."""
    start, end = window["start_at"], window["end_at"]
    orders = order_scope(organization, store_id)
    shipments = Shipment.objects.filter(organization=organization, shipped_at__gte=start, shipped_at__lt=end)
    returns = ReturnReceipt.objects.filter(organization=organization, received_at__gte=start, received_at__lt=end)
    if store_id:
        shipments = shipments.filter(order__in=orders)
        returns = returns.filter(return_order__original_order__in=orders)
    if warehouse_ids is not None:
        orders = orders.filter(warehouse_id__in=warehouse_ids)
        shipments = shipments.filter(warehouse_id__in=warehouse_ids)
        returns = returns.filter(warehouse_id__in=warehouse_ids)
    return (orders.filter(ordered_at__gte=start, ordered_at__lt=end), shipments, returns,
            orders.filter(erp_cancelled_at__gte=start, erp_cancelled_at__lt=end))


def priced_sum(price):
    total = ExpressionWrapper(F("quantity") * F(price), output_field=DecimalField(max_digits=24, decimal_places=4))
    return Sum(total, filter=Q(**{price + "__gt": 0}))


def store_totals(organization, warehouse_ids, window, store_id):
    stores = list(OwnStore.objects.filter(organization=organization).only("id", "name").order_by("name", "id"))
    index = store_index(stores)
    selected = [s for s in stores if not store_id or str(s.pk) == str(store_id)]
    if store_id and not selected:
        raise ValueError("店铺不存在或不属于当前组织")
    orders, shipments, receipts, cancelled = period_events(organization, warehouse_ids, window, store_id)
    totals = defaultdict(dict)

    def add(rows, name):
        for row in rows:
            key = index.get(name_key(row.pop(name)))
            if store_id and key != selected[0].pk:
                continue
            values = totals[key]
            for field, value in row.items():
                if value is not None:
                    values[field] = values.get(field, 0) + value

    # Isolate each one-to-many relationship so split shipments cannot multiply sales.
    add(orders.order_by().values("store").annotate(
        orders=Count("pk"),
        shortage=Count("pk", filter=Q(status__in=(SalesOrder.Status.DRAFT, SalesOrder.Status.READY))),
    ), "store")
    add(cancelled.order_by().values("store").annotate(cancelled=Count("pk")), "store")
    add(SalesOrderLine.objects.filter(order__in=orders).order_by().values("order__store").annotate(
        units=Sum("quantity"), gmv=priced_sum("unit_price"),
    ), "order__store")
    add(ShipmentLine.objects.filter(shipment__in=shipments).order_by().values("shipment__order__store").annotate(
        shipped=Sum("quantity"),
    ), "shipment__order__store")
    name = "receipt__return_order__original_order__store"
    add(ReturnReceiptLine.objects.filter(receipt__in=receipts).order_by().values(name).annotate(
        returned=Sum("quantity"), refund=priced_sum("return_line__unit_refund"),
    ), name)
    for store in selected:
        yield store, totals.get(store.pk, {})
    if not store_id and None in totals:
        yield None, totals[None]
