"""Explainable replenishment forecasting for a SKU in one warehouse.

The module deliberately keeps policy inputs outside the database.  Warehouses can
therefore start using the forecast before route, MOQ or pack-size fields are added
to the data model.  Query functions collect the facts; ``calculate_replenishment``
is a pure function that applies the policy.
"""

from __future__ import annotations

import math
from collections import defaultdict
from dataclasses import dataclass, field
from datetime import date, datetime, time, timedelta
from decimal import Decimal, ROUND_CEILING, ROUND_HALF_UP
from statistics import median
from typing import Callable, Iterable, Sequence
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from django.db.models import Q, Sum
from django.utils import timezone

from .models import (
    PurchaseOrder,
    PurchaseOrderLine,
    PurchaseShipmentLine,
    Receipt,
    ReceiptLine,
    StockLedger,
    StockBalance,
    StockTransfer,
    StockTransferLine,
)
from .inbound import calculate_inbound_snapshot, load_inbound_snapshots


ZERO = Decimal("0")
RATE_QUANTUM = Decimal("0.0001")
QUANTITY_QUANTUM = Decimal("0.001")
CONFIDENCE_ORDER = {"low": 0, "medium": 1, "high": 2}


def _decimal(value: object, default: Decimal = ZERO) -> Decimal:
    if value is None:
        return default
    if isinstance(value, Decimal):
        return value
    return Decimal(str(value))


def _quantity(value: Decimal) -> Decimal:
    return value.quantize(QUANTITY_QUANTUM, rounding=ROUND_HALF_UP)


def _rate(value: Decimal) -> Decimal:
    return value.quantize(RATE_QUANTUM, rounding=ROUND_HALF_UP)


def _nonnegative(name: str, value: Decimal) -> Decimal:
    if value < 0:
        raise ValueError(f"{name} cannot be negative")
    return value


def _as_aware(value: datetime | None) -> datetime:
    result = value or timezone.now()
    if timezone.is_naive(result):
        return timezone.make_aware(result, timezone.get_current_timezone())
    return result


def _as_date(value: date | datetime | None) -> date:
    if isinstance(value, datetime):
        return value.date()
    return value or timezone.localdate()


def _nearest_rank(values: Sequence[Decimal], percentile: Decimal) -> Decimal | None:
    """Return a nearest-rank percentile, a conservative and explainable P80."""

    if not values:
        return None
    ordered = sorted(values)
    rank = max(1, math.ceil(float(percentile * len(ordered))))
    return ordered[rank - 1]


@dataclass(frozen=True)
class RobustLeadSummary:
    sample_count: int
    excluded_count: int
    median_days: Decimal | None
    p80_days: Decimal | None


def summarize_lead_times(
    values: Iterable[Decimal | int | float], *, max_valid_days: Decimal | int = 365
) -> RobustLeadSummary:
    """Summarize lead times after removing invalid values and gross outliers.

    Values outside 0..``max_valid_days`` are invalid.  With four or more valid
    samples a median absolute deviation filter removes observations farther than
    three MADs (with a two-day minimum tolerance) from the median.  Median and P80
    are both returned so callers can show how the selected lead time was derived.
    """

    maximum = _nonnegative("max_valid_days", _decimal(max_valid_days))
    raw = [_decimal(value) for value in values]
    valid = [value for value in raw if ZERO <= value <= maximum]
    excluded = len(raw) - len(valid)

    filtered = valid
    if len(valid) >= 4:
        center = _decimal(median(valid))
        deviations = [abs(value - center) for value in valid]
        mad = _decimal(median(deviations))
        tolerance = max(Decimal("2"), mad * Decimal("3"))
        filtered = [value for value in valid if abs(value - center) <= tolerance]
        excluded += len(valid) - len(filtered)

    if not filtered:
        return RobustLeadSummary(0, excluded, None, None)

    return RobustLeadSummary(
        sample_count=len(filtered),
        excluded_count=excluded,
        median_days=_rate(_decimal(median(filtered))),
        p80_days=_rate(_nearest_rank(filtered, Decimal("0.80")) or ZERO),
    )


@dataclass(frozen=True)
class LeadTimeEstimate:
    selected_days: int
    source: str
    confidence: str
    first_receipt: RobustLeadSummary
    full_receipt: RobustLeadSummary
    approximate_order_dates: int
    reasons: tuple[str, ...]


def _route_value(purchase_order: PurchaseOrder, resolver: Callable | None) -> object:
    if resolver is not None:
        return resolver(purchase_order)
    for attribute in ("route", "route_code", "shipping_route"):
        value = getattr(purchase_order, attribute, None)
        if value not in (None, ""):
            return getattr(value, "code", value)
    return None


def estimate_lead_time(
    *,
    organization,
    sku,
    warehouse=None,
    supplier=None,
    route: object | None = None,
    route_resolver: Callable[[PurchaseOrder], object] | None = None,
    manual_lead_days: Decimal | int | float = 14,
    as_of: datetime | None = None,
    lookback_days: int = 730,
    max_valid_days: Decimal | int = 365,
    manual_is_final: bool = False,
    _facts=None,
) -> LeadTimeEstimate:
    """Estimate order-to-first/full-receipt time for one SKU and destination.

    ``route_resolver`` makes route filtering usable without requiring a route field
    on ``PurchaseOrder``.  If no resolver is supplied, common optional attributes
    are read through ``getattr`` for forward compatibility.
    """

    manual = _nonnegative("manual_lead_days", _decimal(manual_lead_days))
    current_time = _as_aware(as_of)
    if lookback_days <= 0:
        raise ValueError("lookback_days must be positive")

    if _facts is None:
        lines = _purchase_history(organization, warehouse, [sku.pk], current_time, lookback_days)
    else:
        lines = _facts.purchases
    if supplier is not None:
        supplier_id = getattr(supplier, "pk", supplier)
        lines = [line for line in lines if line.purchase_order.supplier_id == supplier_id]

    selected_lines = []
    route_attribute_missing = False
    for line in lines:
        purchase_order = line.purchase_order
        if route is not None:
            found_route = _route_value(purchase_order, route_resolver)
            if found_route is None:
                route_attribute_missing = True
                continue
            if str(getattr(found_route, "pk", found_route)) != str(
                getattr(route, "pk", route)
            ):
                continue
        selected_lines.append(line)

    line_by_purchase = {line.purchase_order_id: line for line in selected_lines}
    receipt_events: dict[object, list[tuple[datetime, Decimal]]] = defaultdict(list)
    if line_by_purchase:
        receipt_lines = (_facts.receipts if _facts is not None else
                         _receipt_history(organization, warehouse, [sku.pk], line_by_purchase, current_time))
        for receipt_line in receipt_lines:
            receipt_events[receipt_line.receipt.purchase_order_id].append(
                (receipt_line.receipt.received_at, _decimal(receipt_line.quantity))
            )

    first_durations: list[Decimal] = []
    full_durations: list[Decimal] = []
    approximate_order_dates = 0
    for purchase_id, line in line_by_purchase.items():
        events = sorted(receipt_events.get(purchase_id, ()), key=lambda item: item[0])
        if not events:
            continue
        ordered_at = line.purchase_order.ordered_at
        if ordered_at is None:
            ordered_at = line.purchase_order.created_at
            approximate_order_dates += 1
        ordered_at = _as_aware(ordered_at)

        first_at = events[0][0]
        first_durations.append(
            Decimal(str((first_at - ordered_at).total_seconds())) / Decimal("86400")
        )
        cumulative = ZERO
        for received_at, quantity in events:
            cumulative += quantity
            if cumulative >= _decimal(line.quantity_ordered):
                full_durations.append(
                    Decimal(str((received_at - ordered_at).total_seconds()))
                    / Decimal("86400")
                )
                break

    first = summarize_lead_times(first_durations, max_valid_days=max_valid_days)
    full = summarize_lead_times(full_durations, max_valid_days=max_valid_days)
    reasons: list[str] = []

    if manual_is_final and manual > 0:
        chosen = manual
        source = "manual_override"
        confidence = "medium"
        reasons.append(f"使用人工总备货时效 {manual} 天；历史 P80 仅作参考")
    elif full.sample_count:
        chosen = full.p80_days or full.median_days or manual
        source = "historical_full_receipt_p80"
        if full.sample_count >= 8:
            confidence = "high"
        elif full.sample_count >= 3:
            confidence = "medium"
        else:
            confidence = "low"
            reasons.append("完整收货样本少于 3 个，预测可信度较低")
        reasons.append(
            f"采用 {full.sample_count} 个完整收货样本的 P80；中位数为 {full.median_days} 天"
        )
    elif first.sample_count:
        chosen = first.p80_days or first.median_days or manual
        source = "historical_first_receipt_p80"
        confidence = "low"
        reasons.append("没有完整收货样本，暂用首次收货 P80，可能低估全量到货周期")
    else:
        chosen = manual
        source = "manual_fallback"
        confidence = "low"
        reasons.append(f"没有可用历史收货样本，使用人工默认周期 {manual} 天")

    excluded = first.excluded_count + full.excluded_count
    if excluded:
        reasons.append(f"已排除 {excluded} 个无效或异常周期样本")
    if approximate_order_dates:
        reasons.append(
            f"{approximate_order_dates} 个采购单缺少下单时间，使用创建时间近似"
        )
    if route is not None and route_attribute_missing:
        reasons.append("部分采购单没有路线信息，未纳入本路线统计")

    return LeadTimeEstimate(
        selected_days=max(0, math.ceil(float(chosen))),
        source=source,
        confidence=confidence,
        first_receipt=first,
        full_receipt=full,
        approximate_order_dates=approximate_order_dates,
        reasons=tuple(reasons),
    )


@dataclass(frozen=True)
class DemandVelocity:
    daily_velocity: Decimal
    daily_7: Decimal
    daily_15: Decimal
    daily_30: Decimal
    quantity_7: Decimal
    quantity_15: Decimal
    quantity_30: Decimal
    shipment_count: int
    active_days: int
    confidence: str
    reasons: tuple[str, ...]
    daily_stddev: Decimal = ZERO
    daily_3: Decimal = ZERO
    quantity_3: Decimal = ZERO
    breakdown: dict[str, dict[str, Decimal]] = field(default_factory=dict)


def estimate_demand_velocity(
    *,
    organization,
    sku,
    warehouse,
    as_of: datetime | None = None,
    weights: Sequence[Decimal | int | float] = (
        Decimal("0.40"), Decimal("0.30"), Decimal("0.20"), Decimal("0.10"),
    ),
    _facts=None,
) -> DemandVelocity:
    """Calculate all-warehouse weighted demand from final outbound ledgers.

    ``shipment`` and ``manual_outbound`` are intentionally the only demand facts.
    Reservations are not deliveries; returns/inbound/adjustments do not represent sales.
    Reversed source rows are excluded, so a cancelled outbound is never counted twice.
    """

    if len(weights) not in (3, 4):
        raise ValueError("weights must contain values for 3/7/15/30 days")
    windows = (7, 15, 30) if len(weights) == 3 else (3, 7, 15, 30)
    normalized_weights = tuple(
        _nonnegative("weight", _decimal(value)) for value in weights
    )
    weight_total = sum(normalized_weights, ZERO)
    if weight_total <= 0:
        raise ValueError("weights must have a positive sum")
    normalized_weights = tuple(value / weight_total for value in normalized_weights)

    current_time = _as_aware(as_of)
    oldest = current_time - timedelta(days=max(windows))
    lines = (_facts.outbound if _facts is not None else
             list(_outbound(organization, warehouse, [sku.pk], oldest, current_time)))

    order_quantities: dict[int, Decimal] = {}
    manual_quantities: dict[int, Decimal] = {}
    return_quantities: dict[int, Decimal] = {}
    quantities: dict[int, Decimal] = {}
    for days in windows:
        threshold = current_time - timedelta(days=days)
        order_quantities[days] = sum(
            (
                -_decimal(line.on_hand_delta)
                for line in lines
                if line.event_type == StockLedger.Type.SHIPMENT
                and line.occurred_at >= threshold
            ),
            ZERO,
        )
        manual_quantities[days] = sum(
            (
                -_decimal(line.on_hand_delta)
                for line in lines
                if line.event_type == StockLedger.Type.MANUAL_OUTBOUND
                if line.occurred_at >= threshold
            ),
            ZERO,
        )
        return_quantities[days] = ZERO
        quantities[days] = order_quantities[days] + manual_quantities[days]
    daily = {days: quantities[days] / Decimal(days) for days in windows}
    weighted_numerator = sum((quantities[days] * normalized_weights[index] for index, days in enumerate(windows)), ZERO)
    weighted_denominator = sum((Decimal(days) * normalized_weights[index] for index, days in enumerate(windows)), ZERO)
    velocity = weighted_numerator / weighted_denominator if weighted_denominator else ZERO
    daily_3 = daily.get(3, ZERO)
    daily_7 = daily[7]
    daily_15 = daily[15]
    daily_30 = daily[30]

    outbound_ids = {line.pk for line in lines}
    active_dates = {
        timezone.localtime(line.occurred_at).date() for line in lines
    }
    daily_quantities = {current_time.date() - timedelta(days=offset): ZERO for offset in range(30)}
    for line in lines:
        day = timezone.localtime(line.occurred_at).date()
        if day in daily_quantities:
            daily_quantities[day] += -_decimal(line.on_hand_delta)
    daily_values = list(daily_quantities.values())
    daily_average = sum(daily_values, ZERO) / Decimal(len(daily_values))
    variance = sum(((value - daily_average) ** 2 for value in daily_values), ZERO) / Decimal(len(daily_values))
    daily_stddev = _rate(Decimal(str(math.sqrt(float(variance)))))
    reasons: list[str] = [
        "日速度按全仓近 3/7/15/30 日订单出库与手动销售出库的加权总量÷加权天数计算；退货、锁库、调拨、调整或已撤回流水均不计入需求"
    ]
    if not lines:
        confidence = "low"
        reasons.append("近 30 天没有订单出库或手动销售出库，无法从历史判断需求")
    else:
        history_days = (current_time - lines[0].occurred_at).days
        if history_days >= 28 and len(active_dates) >= 10:
            confidence = "high"
        elif history_days >= 13 and len(active_dates) >= 3:
            confidence = "medium"
        else:
            confidence = "low"
            reasons.append("出库覆盖天数或活跃销售天数较少，速度预测可信度较低")

    return DemandVelocity(
        daily_velocity=_rate(velocity),
        daily_7=_rate(daily_7),
        daily_15=_rate(daily_15),
        daily_30=_rate(daily_30),
        quantity_7=_quantity(quantities[7]),
        quantity_15=_quantity(quantities[15]),
        quantity_30=_quantity(quantities[30]),
        shipment_count=len(outbound_ids),
        active_days=len(active_dates),
        daily_stddev=daily_stddev,
        confidence=confidence,
        reasons=tuple(reasons),
        daily_3=_rate(daily_3),
        quantity_3=_quantity(quantities.get(3, ZERO)),
        breakdown={
            str(days): {
                "order_outbound": _quantity(order_quantities[days]),
                "manual_outbound": _quantity(manual_quantities[days]),
                "returns_at_original_sale_date": _quantity(return_quantities[days]),
                "net_sales": _quantity(quantities[days]),
                "true_outbound": _quantity(quantities[days]),
                "daily_average": _rate(daily[days]),
                "weight": _rate(normalized_weights[windows.index(days)]),
            }
            for days in windows
        },
    )


@dataclass(frozen=True)
class InventoryPosition:
    on_hand: Decimal
    reserved: Decimal
    available: Decimal
    in_transit: Decimal
    inventory_position: Decimal
    open_purchase_count: int
    next_expected_at: datetime | None
    purchased_pending_shipment: Decimal = ZERO
    inbound_total: Decimal = ZERO


def get_inventory_position(*, organization, sku, warehouse) -> InventoryPosition:
    """Read inventory and confirmed open inbound for exactly one warehouse."""

    balance = StockBalance.objects.filter(
        organization=organization, warehouse=warehouse, sku=sku
    ).first()
    inbound = calculate_inbound_snapshot(
        organization=organization, warehouse=warehouse, sku=sku, balance=balance
    )
    return _position(balance, inbound)


def _position(balance, inbound):
    on_hand = _decimal(getattr(balance, "on_hand", ZERO))
    reserved = _decimal(getattr(balance, "reserved", ZERO))
    available = max(ZERO, on_hand - reserved)

    purchase_pending = inbound.purchased_pending_shipment
    in_transit = inbound.in_transit
    expected_dates = [
        item["expected_at"]
        for item in inbound.pending_sources + inbound.transit_sources
        if item["expected_at"] is not None
    ]
    open_purchase_count = len({
        item["source_number"]
        for item in inbound.pending_sources + inbound.transit_sources
        if item["source_type"] == "purchase"
    })

    return InventoryPosition(
        on_hand=_quantity(on_hand),
        reserved=_quantity(reserved),
        available=_quantity(available),
        in_transit=_quantity(in_transit),
        inventory_position=_quantity(available + purchase_pending + in_transit),
        open_purchase_count=open_purchase_count,
        next_expected_at=min(expected_dates) if expected_dates else None,
        purchased_pending_shipment=_quantity(purchase_pending),
        inbound_total=_quantity(purchase_pending + in_transit),
    )


def warehouse_demand_detail(*, organization, sku, warehouse, days=30, as_of=None):
    """Return exact warehouse-local sales demand for a half-open calendar window."""

    if days not in {3, 7, 15, 30}:
        raise ValueError("当前周期明细只支持近 3/7/15/30 天")
    try:
        warehouse_zone = ZoneInfo(str(warehouse.timezone or ""))
    except (ValueError, ZoneInfoNotFoundError) as exc:
        raise ValueError(f"仓库 {warehouse.code} 的时区配置无效：{warehouse.timezone}") from exc

    current = _as_aware(as_of)
    local_now = current.astimezone(warehouse_zone)
    local_start_date = local_now.date() - timedelta(days=days - 1)
    local_end_date = local_now.date() + timedelta(days=1)
    start_at = datetime.combine(local_start_date, time.min, tzinfo=warehouse_zone)
    end_at = datetime.combine(local_end_date, time.min, tzinfo=warehouse_zone)

    outbound = StockLedger.objects.filter(
        organization=organization,
        warehouse=warehouse,
        sku=sku,
        occurred_at__gte=start_at,
        occurred_at__lt=end_at,
        on_hand_delta__lt=0,
        reversal__isnull=True,
        event_type__in=(StockLedger.Type.SHIPMENT, StockLedger.Type.MANUAL_OUTBOUND),
    )
    order_outbound = -_decimal(
        outbound.filter(event_type=StockLedger.Type.SHIPMENT).aggregate(total=Sum("on_hand_delta"))["total"]
    )
    manual_outbound = -_decimal(
        outbound.filter(event_type=StockLedger.Type.MANUAL_OUTBOUND).aggregate(total=Sum("on_hand_delta"))["total"]
    )

    true_outbound = order_outbound + manual_outbound
    return {
        "warehouse": str(warehouse.pk),
        "warehouse_code": warehouse.code,
        "warehouse_name": warehouse.name,
        "timezone": str(warehouse_zone),
        "window_start": start_at.isoformat(),
        "window_end": end_at.isoformat(),
        "days": days,
        "order_outbound": str(_quantity(order_outbound)),
        "manual_outbound": str(_quantity(manual_outbound)),
        "true_outbound": str(_quantity(true_outbound)),
        "daily_average": str(_rate(true_outbound / Decimal(days))),
    }


def multi_warehouse_demand_detail(*, organization, sku, warehouses, days=30, as_of=None, weights=None):
    rows = [
        warehouse_demand_detail(
            organization=organization,
            sku=sku,
            warehouse=warehouse,
            days=days,
            as_of=as_of,
        )
        for warehouse in warehouses
    ]
    total = {
        key: sum((_decimal(row[key]) for row in rows), ZERO)
        for key in ("order_outbound", "manual_outbound", "true_outbound")
    }
    demand = estimate_demand_velocity(
        organization=organization, sku=sku, warehouse=None, as_of=as_of,
        weights=weights or (Decimal("0.40"), Decimal("0.30"), Decimal("0.20"), Decimal("0.10")),
    )
    periods = [
        {
            "days": window_days,
            "quantity": str(_quantity(demand.breakdown[str(window_days)]["true_outbound"])),
            "weight": str(demand.breakdown[str(window_days)]["weight"]),
        }
        for window_days in (3, 7, 15, 30)
    ]
    weighted_denominator = sum(
        (Decimal(period["days"]) * _decimal(period["weight"]) for period in periods), ZERO
    )
    return {
        "sku": str(sku.pk),
        "sku_code": sku.code,
        "days": days,
        "warehouses": rows,
        "total": {
            **{key: str(_quantity(value)) for key, value in total.items()},
            "daily_average": str(_rate(total["true_outbound"] / Decimal(days))),
        },
        "periods": periods,
        "weighted_denominator": str(_rate(weighted_denominator)),
        "weighted_daily_outbound": str(demand.daily_velocity),
    }


@dataclass(frozen=True)
class ReplenishmentPolicy:
    safety_days: Decimal = Decimal("7")
    review_cycle_days: Decimal = Decimal("7")
    target_days: Decimal = Decimal("30")
    moq: Decimal | None = None
    pack_size: Decimal | None = None
    manual_lead_days: Decimal = Decimal("14")
    coverage_days: Decimal | None = None
    replenishment_enabled: bool = True
    safety_stock_units: Decimal | None = None
    service_level_factor: Decimal = Decimal("1.65")
    safety_margin_ratio: Decimal = ZERO
    initial_safety_reference: Decimal = ZERO
    initial_reference_shipment_count: int = 3


@dataclass(frozen=True)
class ReplenishmentForecast:
    as_of: date
    lead_time: LeadTimeEstimate
    demand: DemandVelocity
    inventory: InventoryPosition
    safety_stock_units: Decimal
    safety_margin_ratio: Decimal
    safety_margin_units: Decimal
    reorder_point: Decimal
    target_inventory_position: Decimal
    raw_order_quantity: Decimal
    suggested_order_quantity: Decimal
    needs_reorder: bool
    alert_level: str
    available_days_of_cover: Decimal | None
    projected_days_of_cover: Decimal | None
    available_stockout_date: date | None
    projected_stockout_date: date | None
    latest_order_date: date | None
    confidence: str
    reasons: tuple[str, ...]


def _days_of_cover(quantity: Decimal, daily_velocity: Decimal) -> Decimal | None:
    if daily_velocity <= 0:
        return None
    return (quantity / daily_velocity).quantize(Decimal("0.1"), rounding=ROUND_HALF_UP)


def _stockout_date(
    quantity: Decimal, daily_velocity: Decimal, forecast_date: date
) -> date | None:
    if daily_velocity <= 0:
        return None
    days = max(0, math.ceil(float(quantity / daily_velocity)))
    return forecast_date + timedelta(days=days)


def _round_order_quantity(
    quantity: Decimal, moq: Decimal | None, pack_size: Decimal | None
) -> Decimal:
    if quantity <= 0:
        return ZERO
    required = max(quantity, _decimal(moq, ZERO))
    size = _decimal(pack_size, ZERO)
    if size <= ZERO:
        return _quantity(required)
    packs = (required / size).to_integral_value(rounding=ROUND_CEILING)
    return _quantity(packs * size)


def _combined_confidence(*values: str) -> str:
    return min(values, key=lambda value: CONFIDENCE_ORDER.get(value, 0))


def calculate_replenishment(
    *,
    lead_time: LeadTimeEstimate,
    demand: DemandVelocity,
    inventory: InventoryPosition,
    policy: ReplenishmentPolicy | None = None,
    as_of: date | datetime | None = None,
) -> ReplenishmentForecast:
    """Apply an inventory policy without performing database access."""

    policy = policy or ReplenishmentPolicy()
    target_days = _nonnegative("target_days", _decimal(policy.target_days))
    coverage_days = None if policy.coverage_days is None else _nonnegative("coverage_days", _decimal(policy.coverage_days))
    moq = None if policy.moq is None else _nonnegative("moq", _decimal(policy.moq))
    pack_size = None if policy.pack_size is None else _nonnegative("pack_size", _decimal(policy.pack_size))

    forecast_date = _as_date(as_of)
    velocity = max(ZERO, _decimal(demand.daily_velocity))
    lead_days = Decimal(lead_time.selected_days)
    manual_safety = _nonnegative(
        "safety_stock_units", _decimal(policy.safety_stock_units, ZERO)
    )
    if coverage_days is not None:
        effective_target_days = max(lead_days, coverage_days)
        safety_units = ZERO
        reorder_point = velocity * lead_days
        target_position = velocity * effective_target_days
        mode = "target_coverage"
    else:
        effective_target_days = lead_days
        safety_units = manual_safety
        reorder_point = velocity * lead_days + safety_units
        target_position = reorder_point
        mode = "safety_stock"
    safety_margin_units = ZERO
    position = max(ZERO, _decimal(inventory.inventory_position))
    needs_reorder = position <= reorder_point and target_position > position
    raw_quantity = max(ZERO, target_position - position) if needs_reorder else ZERO
    suggested = _round_order_quantity(raw_quantity, moq, pack_size)

    if needs_reorder:
        alert_level = "red"
    elif velocity > 0:
        alert_level = "yellow"
    else:
        alert_level = "green"

    available_cover = _days_of_cover(inventory.available, velocity)
    projected_cover = _days_of_cover(inventory.inventory_position, velocity)
    available_stockout = _stockout_date(inventory.available, velocity, forecast_date)
    projected_stockout = _stockout_date(
        inventory.inventory_position, velocity, forecast_date
    )
    latest_order_date = None
    if projected_stockout is not None:
        latest_order_date = projected_stockout - timedelta(days=int(lead_days))

    reasons = list(lead_time.reasons) + list(demand.reasons)
    reasons.append(
        f"{mode}：库存位置 = 主力仓可用库存 + 已确认在途；触发点 = {_quantity(reorder_point)}，目标库存 = {_quantity(target_position)}"
    )
    reasons.append(
        "目标覆盖模式不叠加安全天数、波动安全量、服务系数或安全余量。"
    )
    reasons.append(
        "可售天数只使用可用库存；补货库存位才计入已确认在途。"
    )
    if inventory.in_transit > 0:
        reasons.append(f"库存位置已计入 {inventory.in_transit} 件已确认在途")
    if needs_reorder:
        reasons.append(
            f"库存位置 {inventory.inventory_position} 已达到补货点 {_quantity(reorder_point)}"
        )
    elif velocity <= 0:
        reasons.append("当前预测日速度为 0；除非设置了人工安全库存，否则不建议自动采购")
    if suggested > raw_quantity and raw_quantity > 0:
        reasons.append("建议量已按起订量和整箱数向上取整")

    return ReplenishmentForecast(
        as_of=forecast_date,
        lead_time=lead_time,
        demand=demand,
        inventory=inventory,
        safety_stock_units=_quantity(safety_units),
        safety_margin_ratio=ZERO,
        safety_margin_units=_quantity(safety_margin_units),
        reorder_point=_quantity(reorder_point),
        target_inventory_position=_quantity(target_position),
        raw_order_quantity=_quantity(raw_quantity),
        suggested_order_quantity=suggested,
        needs_reorder=needs_reorder,
        alert_level=alert_level,
        available_days_of_cover=available_cover,
        projected_days_of_cover=projected_cover,
        available_stockout_date=available_stockout,
        projected_stockout_date=projected_stockout,
        latest_order_date=latest_order_date,
        confidence=_combined_confidence(lead_time.confidence, demand.confidence),
        reasons=tuple(reasons),
    )


def _purchase_history(organization, warehouse, sku_ids, current_time, lookback_days):
    lines = PurchaseOrderLine.objects.filter(
        purchase_order__organization=organization,
        purchase_order__warehouse=warehouse,
        sku_id__in=sku_ids,
    ).select_related("purchase_order")
    lines = lines.filter(
        Q(purchase_order__ordered_at__gte=current_time - timedelta(days=lookback_days))
        | Q(
            purchase_order__ordered_at__isnull=True,
            purchase_order__created_at__gte=current_time
            - timedelta(days=lookback_days),
        )
    )
    return lines


def _receipt_history(organization, warehouse, sku_ids, line_by_purchase, current_time):
    return ReceiptLine.objects.filter(
        receipt__purchase_order_id__in=line_by_purchase,
        receipt__organization=organization,
        receipt__warehouse=warehouse,
        receipt__status=Receipt.Status.COMPLETED,
        receipt__received_at__isnull=False,
        receipt__received_at__lte=current_time,
        sku_id__in=sku_ids,
    ).select_related("receipt")


def _outbound(organization, warehouse, sku_ids, oldest, current_time):
    return (
        StockLedger.objects.filter(
            organization=organization,
            **({"warehouse": warehouse} if warehouse is not None else {}),
            sku_id__in=sku_ids,
            event_type__in=(
                StockLedger.Type.SHIPMENT,
                StockLedger.Type.MANUAL_OUTBOUND,
            ),
            on_hand_delta__lt=0,
            occurred_at__gte=oldest,
            occurred_at__lte=current_time,
            reversal__isnull=True,
        ).only("sku_id", "event_type", "on_hand_delta", "occurred_at").order_by("occurred_at")
    )


@dataclass
class _ForecastFacts:
    inventory: InventoryPosition
    purchases: list = field(default_factory=list)
    receipts: list = field(default_factory=list)
    outbound: list = field(default_factory=list)


def forecast_batches(organization, warehouse, skus, profiles, as_of):
    """Bound memory per batch and keep the same reference time across the report."""
    for offset in range(0, len(skus), 200):
        chunk = skus[offset:offset + 200]
        ids = [sku.pk for sku in chunk if sku.pk in profiles and
               profiles[sku.pk].primary_warehouse_id == warehouse.pk]
        facts = {}
        if ids:
            balances = {b.sku_id: b for b in StockBalance.objects.filter(
                organization=organization, warehouse=warehouse, sku_id__in=ids
            )}
            snapshots = load_inbound_snapshots(organization=organization, warehouse=warehouse,
                                               sku_ids=ids, balances=balances)
            facts = {key: _ForecastFacts(_position(balances.get(key), snapshots[key])) for key in ids}
            purchases = _purchase_history(organization, warehouse, ids, as_of, 730)
            for line in purchases:
                facts[line.sku_id].purchases.append(line)
            if purchases:
                for line in _receipt_history(organization, warehouse, ids,
                                             purchases.values("purchase_order_id"), as_of):
                    facts[line.sku_id].receipts.append(line)
            for line in _outbound(organization, None, ids, as_of - timedelta(days=30), as_of):
                facts[line.sku_id].outbound.append(line)
        for sku in chunk:
            yield sku, facts.get(sku.pk)


def build_replenishment_forecast(
    *,
    organization,
    sku,
    warehouse,
    supplier=None,
    route: object | None = None,
    route_resolver: Callable[[PurchaseOrder], object] | None = None,
    policy: ReplenishmentPolicy | None = None,
    _facts: _ForecastFacts | None = None,
    as_of: datetime | None = None,
    weights: Sequence[Decimal | int | float] = (Decimal("0.40"), Decimal("0.30"), Decimal("0.20"), Decimal("0.10")),
) -> ReplenishmentForecast:
    """Build a complete, explainable forecast from current ERP records."""

    policy = policy or ReplenishmentPolicy()
    current_time = _as_aware(as_of)
    lead_time = estimate_lead_time(
        _facts=_facts,
        organization=organization,
        sku=sku,
        warehouse=warehouse,
        supplier=supplier,
        route=route,
        route_resolver=route_resolver,
        manual_lead_days=policy.manual_lead_days,
        manual_is_final=False,
        as_of=current_time,
    )
    demand = estimate_demand_velocity(
        _facts=_facts,
        organization=organization,
        sku=sku,
        # Demand is an SKU-level all-warehouse fact. ``warehouse`` below is
        # used only for the primary-warehouse inventory position.
        warehouse=None,
        as_of=current_time,
        weights=weights,
    )
    inventory = _facts.inventory if _facts is not None else get_inventory_position(
        organization=organization,
        sku=sku,
        warehouse=warehouse,
    )
    policy = ReplenishmentPolicy(
        safety_days=policy.safety_days,
        review_cycle_days=policy.review_cycle_days,
        target_days=policy.target_days,
        coverage_days=policy.coverage_days,
        replenishment_enabled=policy.replenishment_enabled,
        moq=policy.moq,
        pack_size=policy.pack_size,
        manual_lead_days=policy.manual_lead_days,
        safety_stock_units=policy.safety_stock_units,
        service_level_factor=policy.service_level_factor,
        safety_margin_ratio=policy.safety_margin_ratio,
        initial_safety_reference=policy.initial_safety_reference or _decimal(getattr(sku, "safety_stock", ZERO)),
        initial_reference_shipment_count=policy.initial_reference_shipment_count,
    )
    return calculate_replenishment(
        lead_time=lead_time,
        demand=demand,
        inventory=inventory,
        policy=policy,
        as_of=current_time,
    )
