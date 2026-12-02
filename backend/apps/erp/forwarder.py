from decimal import Decimal

from django.core.exceptions import ValidationError
from django.db.models import Sum

from .models import ForwarderManualStock, ForwarderParcelStock, Receipt, ReceiptLine, Warehouse

ZERO = Decimal("0")


def tracking_number(shipment):
    return next((value.strip() for value in (shipment.domestic_tracking_number, shipment.tracking_number, shipment.international_tracking_number) if value.strip()), "")


def credit_parcel(balance, shipment, quantity):
    parcel, created = ForwarderParcelStock.objects.get_or_create(
        balance=balance, shipment=shipment, defaults={"received": quantity, "remaining": quantity},
    )
    if not created:
        parcel.received += quantity
        parcel.remaining += quantity
        parcel.save(update_fields=["received", "remaining", "updated_at"])


def assign_receipt_stock(balance, shipment, quantity):
    if balance.warehouse.warehouse_type != Warehouse.Type.FORWARDER or not tracking_number(shipment):
        raise ValidationError("仅货代仓可归属到有快递单号的采购包裹")
    scope = ForwarderParcelStock.objects.filter(balance=balance)
    tracked = tracked_quantity(balance)
    already = scope.filter(shipment=shipment).values_list("received", flat=True).first() or ZERO
    received = ReceiptLine.objects.filter(
        receipt__warehouse_id=balance.warehouse_id, receipt__organization_id=balance.organization_id,
        receipt__status=Receipt.Status.COMPLETED, receipt__purchase_shipment=shipment, sku_id=balance.sku_id,
    ).aggregate(total=Sum("quantity"))["total"] or ZERO
    additional = quantity - already
    if additional < 0 or additional > balance.on_hand - tracked or quantity > received:
        raise ValidationError("数量超过未归属在库数量或该包裹可补登的收货数量")
    if additional:
        credit_parcel(balance, shipment, additional)
    return additional


def tracked_quantity(balance):
    return sum(
        (relation.aggregate(total=Sum("remaining"))["total"] or ZERO
         for relation in (balance.forwarder_parcels, balance.manual_forwarder_parcels)),
        ZERO,
    )


def assign_manual_stock(balance, tracking, quantity):
    if balance.warehouse.warehouse_type != Warehouse.Type.FORWARDER:
        raise ValidationError("仅货代仓可创建历史包裹归属")
    tracking = tracking.strip().upper()
    row = balance.manual_forwarder_parcels.filter(tracking=tracking).first()
    previous = row.received if row else ZERO
    if quantity == previous:
        return ZERO
    existing_tracking = any(
        tracking_number(item.shipment).upper() == tracking
        for item in balance.forwarder_parcels.select_related("shipment")
    )
    if existing_tracking:
        raise ValidationError("该快递单号已关联采购包裹，请选择原采购包裹补登")
    additional = quantity - previous
    if additional <= ZERO or additional > balance.on_hand - tracked_quantity(balance):
        raise ValidationError("补登增量必须大于 0，且不能超过未归属在库数量")
    if row:
        row.received = quantity
        row.remaining += additional
        row.save(update_fields=["received", "remaining", "updated_at"])
    else:
        ForwarderManualStock.objects.create(balance=balance, tracking=tracking, received=quantity, remaining=quantity)
    return additional


def change_parcels(balance, delta, allocations, *, restoring=False):
    if not allocations and delta >= 0:
        return
    rows = {str(row.shipment_id): row for row in ForwarderParcelStock.objects.filter(balance=balance)}
    rows.update({str(row.pk): row for row in balance.manual_forwarder_parcels.all()})
    if allocations and not restoring and balance.warehouse.warehouse_type != Warehouse.Type.FORWARDER:
        raise ValidationError("仅货代仓可按采购快递单发货")
    if delta >= 0 and not restoring:
        raise ValidationError("采购包裹来源只用于出库")
    if not rows and not allocations:
        return
    totals = sum(Decimal(str(qty)) for qty in allocations.values())
    if totals > abs(delta) or any(qty <= 0 for qty in allocations.values()):
        raise ValidationError("采购包裹分配数量无效")
    tracked = sum(row.remaining for row in rows.values())
    if delta < 0 and -delta - totals > balance.on_hand - tracked:
        raise ValidationError("请选择实际发出的采购快递单号并填写数量")
    for shipment_id, qty in allocations.items():
        row = rows.get(shipment_id)
        if row is None:
            raise ValidationError("采购快递单号不属于该仓库及 SKU")
        remaining = row.remaining + (qty if restoring else -qty)
        if not ZERO <= remaining <= row.received:
            raise ValidationError("采购包裹剩余数量不足或无法回补")
        row.remaining = remaining
        row.save(update_fields=["remaining", "updated_at"])
