"""Authoritative inbound inventory calculation for one warehouse/SKU.

The stage columns on ``StockBalance`` are maintained transactionally for fast
writes, but historical rows can predate those columns.  Read paths therefore
derive the business truth from the purchase/transfer documents and expose the
stored values separately for reconciliation.
"""

from collections import defaultdict
from dataclasses import dataclass
from decimal import Decimal

from django.db.models import Q, Sum
from .forwarder import tracking_number

from .models import (
    PurchaseOrder,
    PurchaseOrderLine,
    PurchaseShipmentLine,
    Receipt,
    ReceiptLine,
    StockBalance,
    StockTransfer,
    StockTransferLine,
)


ZERO = Decimal("0")


def _decimal(value):
    return value if isinstance(value, Decimal) else Decimal(str(value or 0))


@dataclass(frozen=True)
class InboundSnapshot:
    purchased_pending_shipment: Decimal
    in_transit: Decimal
    inbound_total: Decimal
    pending_sources: tuple[dict, ...]
    transit_sources: tuple[dict, ...]
    stored_pending_shipment: Decimal
    stored_in_transit: Decimal

    @property
    def has_balance_difference(self):
        return (
            self.purchased_pending_shipment != self.stored_pending_shipment
            or self.in_transit != self.stored_in_transit
        )


def pending_purchase_quantity(line):
    confirmed = (
        PurchaseShipmentLine.objects.filter(
            purchase_line=line,
            purchase_shipment__confirmed_at__isnull=False,
        ).aggregate(total=Sum("quantity_shipped"))["total"]
        or ZERO
    )
    direct_received = (
        ReceiptLine.objects.filter(
            purchase_line=line,
            receipt__status=Receipt.Status.COMPLETED,
        ).filter(
            Q(receipt__purchase_shipment__isnull=True)
            | Q(receipt__purchase_shipment__confirmed_at__isnull=True)
        ).aggregate(total=Sum("quantity"))["total"]
        or ZERO
    )
    confirmed_received = (
        ReceiptLine.objects.filter(
            purchase_line=line,
            receipt__status=Receipt.Status.COMPLETED,
            receipt__purchase_shipment__confirmed_at__isnull=False,
        ).aggregate(total=Sum("quantity"))["total"]
        or ZERO
    )
    return _pending(line, confirmed, direct_received, confirmed_received)


def _pending(line, confirmed, direct_received, confirmed_received):
    # Old imports may carry only the cumulative line field without receipt
    # events. Infer only the portion not already tied to confirmed shipments.
    inferred_direct_received = max(
        ZERO, _decimal(line.quantity_received) - _decimal(confirmed_received)
    )
    direct_received = max(_decimal(direct_received), inferred_direct_received)
    return max(
        ZERO,
        _decimal(line.quantity_ordered)
        - _decimal(confirmed)
        - _decimal(line.quantity_unshipped_closed)
        - _decimal(direct_received),
    )


def calculate_inbound_snapshot(*, organization, warehouse, sku, balance=None):
    """Return source rows and totals using one shared business definition."""

    if balance is None:
        balance = StockBalance.objects.filter(
            organization=organization, warehouse=warehouse, sku=sku
        ).first()
    return load_inbound_snapshots(
        organization=organization, warehouse=warehouse, sku_ids=[sku.pk], balances={sku.pk: balance}
    )[sku.pk]


def load_inbound_snapshots(*, organization, warehouse, sku_ids, balances):
    """Read only active documents for a bounded group of SKUs in one warehouse."""
    pending = defaultdict(list)
    transit = defaultdict(list)
    purchase_lines = PurchaseOrderLine.objects.filter(
        purchase_order__organization=organization,
        purchase_order__warehouse=warehouse,
        purchase_order__status__in=(PurchaseOrder.Status.SUBMITTED, PurchaseOrder.Status.PARTIAL),
        sku_id__in=sku_ids,
    ).select_related("purchase_order")
    shipment_lines = PurchaseShipmentLine.objects.filter(
        purchase_shipment__purchase_order__organization=organization,
        purchase_shipment__purchase_order__warehouse=warehouse,
        purchase_shipment__purchase_order__status__in=(
            PurchaseOrder.Status.SUBMITTED,
            PurchaseOrder.Status.PARTIAL,
        ),
        purchase_shipment__confirmed_at__isnull=False,
        purchase_line__sku_id__in=sku_ids,
    ).select_related("purchase_shipment__purchase_order", "purchase_line")
    # Aggregate once per line and package. Direct receipts and confirmed packages
    # must stay distinct even when a PO is partially received.
    shipped = defaultdict(Decimal)
    for line in shipment_lines:
        shipped[line.purchase_line_id] += line.quantity_shipped
    direct = defaultdict(Decimal)
    received_by_line = defaultdict(Decimal)
    received_by_package = defaultdict(Decimal)
    receipts = ReceiptLine.objects.filter(
        receipt__status=Receipt.Status.COMPLETED, purchase_line__in=purchase_lines,
    ).order_by().values(
        "purchase_line_id", "receipt__purchase_shipment_id", "receipt__purchase_shipment__confirmed_at"
    ).annotate(total=Sum("quantity"))
    for row in receipts:
        line_id = row["purchase_line_id"]
        if row["receipt__purchase_shipment__confirmed_at"] is None:
            direct[line_id] += row["total"]
        else:
            received_by_line[line_id] += row["total"]
            received_by_package[line_id, row["receipt__purchase_shipment_id"]] += row["total"]
    for line in purchase_lines:
        remaining = _pending(line, shipped[line.pk], direct[line.pk], received_by_line[line.pk])
        if remaining:
            pending[line.sku_id].append({
                "source_type": "purchase",
                "source_stage": "pending_shipment",
                "source_number": line.purchase_order.number,
                "tracking_number": "",
                "purchase_id": str(line.purchase_order_id),
                "purchase_line_id": str(line.pk),
                "planned_quantity": line.quantity_ordered,
                "received_quantity": line.quantity_received,
                "exception_closed_quantity": line.quantity_unshipped_closed,
                "remaining_quantity": remaining,
                "started_at": line.purchase_order.ordered_at,
                "expected_at": line.purchase_order.expected_at,
            })

    for line in shipment_lines:
        received = received_by_package[line.purchase_line_id, line.purchase_shipment_id]
        remaining = max(
            ZERO,
            _decimal(line.quantity_shipped)
            - _decimal(received)
            - _decimal(line.quantity_exception_closed),
        )
        if remaining:
            transit[line.purchase_line.sku_id].append({
                "source_type": "purchase",
                "source_stage": "in_transit",
                "source_number": line.purchase_shipment.purchase_order.number,
                "tracking_number": tracking_number(line.purchase_shipment),
                "purchase_id": str(line.purchase_shipment.purchase_order_id),
                "shipment_id": str(line.purchase_shipment_id),
                "purchase_line_id": str(line.purchase_line_id),
                "planned_quantity": line.quantity_shipped,
                "received_quantity": received,
                "exception_closed_quantity": line.quantity_exception_closed,
                "remaining_quantity": remaining,
                "started_at": line.purchase_shipment.confirmed_at,
                "expected_at": line.purchase_shipment.purchase_order.expected_at,
            })

    transfer_lines = StockTransferLine.objects.filter(
        transfer__organization=organization,
        transfer__destination_warehouse=warehouse,
        transfer__status__in=(
            StockTransfer.Status.IN_TRANSIT,
            StockTransfer.Status.PARTIALLY_RECEIVED,
        ),
        sku_id__in=sku_ids,
    ).select_related("transfer").prefetch_related("transfer__packages")
    for line in transfer_lines:
        remaining = max(
            ZERO,
            _decimal(line.quantity)
            - _decimal(line.received_quantity)
            - _decimal(line.exception_closed_quantity),
        )
        if remaining:
            tracking = "、".join(
                package.tracking_number for package in line.transfer.packages.all() if package.tracking_number
            )
            transit[line.sku_id].append({
                "source_type": "transfer",
                "source_stage": "in_transit",
                "source_number": line.transfer.number,
                "tracking_number": tracking,
                "planned_quantity": line.quantity,
                "received_quantity": line.received_quantity,
                "exception_closed_quantity": line.exception_closed_quantity,
                "remaining_quantity": remaining,
                "started_at": line.transfer.dispatched_at,
                "expected_at": None,
            })

    return {
        key: _snapshot(balances.get(key), pending[key], transit[key]) for key in sku_ids
    }


def _snapshot(balance, pending_sources, transit_sources):
    stored_pending = _decimal(getattr(balance, "purchased_pending_shipment", ZERO))
    stored_transit = _decimal(getattr(balance, "in_transit", ZERO))

    pending_total = sum((_decimal(item["remaining_quantity"]) for item in pending_sources), ZERO)
    transit_total = sum((_decimal(item["remaining_quantity"]) for item in transit_sources), ZERO)
    return InboundSnapshot(
        purchased_pending_shipment=pending_total,
        in_transit=transit_total,
        inbound_total=pending_total + transit_total,
        pending_sources=tuple(pending_sources),
        transit_sources=tuple(transit_sources),
        stored_pending_shipment=stored_pending,
        stored_in_transit=stored_transit,
    )
