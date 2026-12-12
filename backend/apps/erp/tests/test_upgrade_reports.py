"""Regression and query ceilings for the first ERP structure upgrade."""
from datetime import timedelta
from decimal import Decimal

from django.contrib.auth import get_user_model
from django.db import connection
from django.test import TestCase
from django.test.utils import CaptureQueriesContext
from django.utils import timezone

from apps.erp.analytics import overview_payload, skus_payload, stores_payload
from apps.erp.inbound import calculate_inbound_snapshot, pending_purchase_quantity
from apps.erp.models import (
    Organization, OwnStore, Product, ProfitCalculationBatch, ProfitPlan, ProfitPlanVersion,
    PurchaseOrder, PurchaseOrderLine, PurchaseShipment, PurchaseShipmentLine, Receipt, ReceiptLine,
    ReturnLine, ReturnOrder, ReturnReceipt, ReturnReceiptLine, SalesOrder, SalesOrderLine, Shipment,
    ShipmentLine, SKU, SKUReplenishmentProfile, StockLedger, Supplier, Warehouse,
)
from apps.erp.replenishment import build_replenishment_forecast, forecast_batches
from apps.erp.serializers import ProfitPlanSerializer
from apps.erp.services import post_stock



class ReportUpgradeTests(TestCase):
    def setUp(self):
        self.org = Organization.objects.create(name="Test", slug="upgrade")
        self.wh = Warehouse.objects.create(organization=self.org, name="A", code="A", country="MY")
        self.other = Warehouse.objects.create(organization=self.org, name="B", code="B", country="MY")
        self.product = Product.objects.create(organization=self.org, name="Demo", status="active")
        self.sku = SKU.objects.create(organization=self.org, code="DEMO", product=self.product, cost=Decimal(1))
        self.now = timezone.now()
        self.scope = dict(organization=self.org, warehouse_ids=[self.wh.pk], days=7, now=self.now)

    def order(self, name, number, warehouse=None, age=0):
        return SalesOrder.objects.create(organization=self.org, warehouse=warehouse or self.wh, store=name,
                                         number=str(number), ordered_at=self.now - timedelta(days=age))

    def test_unicode_and_ambiguous_store_keys_and_budget(self):
        names = ["广州店", "马来-TK1店", "美国-TK1店", "a-b", "a b"] + [f"shop{i}" for i in range(45)]
        for i, name in enumerate(names):
            OwnStore.objects.create(organization=self.org, name=name)
            self.order(name, i)
        with CaptureQueriesContext(connection) as queries:
            rows = stores_payload(**self.scope)["stores"]
        self.assertLessEqual(len(queries), 10)
        stores = {row["store_name"]: row for row in rows}
        for name in names[:3]:
            self.assertEqual(stores[name]["order_count"], 1)
        self.assertEqual(stores["未关联店铺"]["order_count"], 2)
        selected = stores_payload(**self.scope, store_id=stores["广州店"]["store"])["stores"]
        self.assertEqual(selected, [stores["广州店"]])
        self.assertIsNone(selected[0]["gmv"])

    def test_event_time_for_previous_period_orders_and_warehouse_filters(self):
        store = OwnStore.objects.create(organization=self.org, name="商店")
        scope = dict(self.scope, store_id=store.pk)
        order = self.order(store.name, "old", age=40)
        line = SalesOrderLine.objects.create(order=order, sku=self.sku, quantity=3, quantity_shipped=3)
        ship = Shipment.objects.create(organization=self.org, order=order, warehouse=self.wh,
                                       number="out", idempotency_key="out", shipped_at=self.now)
        ShipmentLine.objects.create(shipment=ship, order_line=line, sku=self.sku, quantity=3)
        ret = ReturnOrder.objects.create(organization=self.org, warehouse=self.wh, original_order=order, number="ret")
        returned = ReturnLine.objects.create(return_order=ret, sku=self.sku, quantity_expected=1, unit_refund=5)
        receipt = ReturnReceipt.objects.create(organization=self.org, warehouse=self.wh, return_order=ret,
                                               idempotency_key="r", received_at=self.now)
        ReturnReceiptLine.objects.create(receipt=receipt, return_line=returned, sku=self.sku,
                                         quantity=1, condition="restock")
        for name, wh in [(store.name, self.other), ("different", self.wh)]:
            cancelled = self.order(name, wh.code, wh)
            SalesOrder.objects.filter(pk=cancelled.pk).update(erp_cancelled_at=self.now)
        report = overview_payload(**scope)
        self.assertEqual(report["recent_exceptions"], [])
        self.assertEqual(report["metrics"]["order_count"], 0)
        self.assertEqual(report["metrics"]["return_units"], "1.000")
        self.assertEqual(report["metrics"]["shipped_units"], "3.000")
        self.assertEqual(report["top_skus"][0]["shipped_units"], "3.000")
        self.assertEqual(report["sales_trend"][-1]["shipped_units"], "3.000")
        self.assertEqual(skus_payload(**scope)["results"][0]["order_outbound"], "3.000")
        row = stores_payload(**scope)["stores"][0]
        self.assertEqual((row["shipped_units"], row["refund_amount"]), ("3.000", "5.00"))
        self.assertEqual(overview_payload(**dict(scope, warehouse_ids=[]))["metrics"]["shipped_units"], "0.000")

    def test_store_money_totals_do_not_multiply_rows(self):
        OwnStore.objects.create(organization=self.org, name="A Store")
        for i, name in enumerate(("a-store", "A STORE")):
            order = self.order(name, i)
            line = SalesOrderLine.objects.create(order=order, sku=self.sku, quantity=2, unit_price="10.50")
            for j in range(2):
                ship = Shipment.objects.create(organization=self.org, order=order, warehouse=self.wh,
                                               number=f"{i}{j}", idempotency_key=f"{i}{j}", shipped_at=self.now)
                ShipmentLine.objects.create(shipment=ship, order_line=line, sku=self.sku, quantity=1)
        row, = stores_payload(**self.scope)["stores"]
        self.assertEqual((row["gmv"], row["shipped_units"], row["order_count"]), ("42.00", "4.000", 2))

    def test_latest_profit_version_with_creator_in_constant_queries(self):
        from apps.erp.views import ProfitPlanViewSet
        author = get_user_model().objects.create_user(username="demo")
        batch = ProfitCalculationBatch.objects.create(organization=self.org, idempotency_key="batch")
        for i in range(50):
            plan = ProfitPlan.objects.create(organization=self.org, source_batch=batch, name=str(i))
            if i:
                for number in [2, 1]:
                    ProfitPlanVersion.objects.create(organization=self.org, plan=plan, batch=batch,
                                                     version_number=number, created_by=author)
        with CaptureQueriesContext(connection) as queries:
            data = ProfitPlanSerializer(ProfitPlanViewSet.queryset.filter(organization=self.org), many=True).data
        self.assertLessEqual(len(queries), 3)
        self.assertEqual(len(data), 50)
        for row in data:
            version = row["latest_version"]
            if row["name"] == "0":
                self.assertIsNone(version)
            else:
                self.assertEqual((version["version_number"], version["created_by_name"]), (2, "demo"))

    def test_batch_forecast_and_inbound_match_line_facts(self):
        vendor = Supplier.objects.create(organization=self.org, name="s", code="s")
        for i in range(50):
            po = PurchaseOrder.objects.create(organization=self.org, supplier=vendor, warehouse=self.wh,
                                             number=str(i), status=PurchaseOrder.Status.PARTIAL,
                                             ordered_at=self.now - timedelta(days=4))
            line = PurchaseOrderLine.objects.create(purchase_order=po, sku=self.sku, quantity_ordered=10,
                                                    quantity_received=3, unit_cost=1)
            parcel = PurchaseShipment.objects.create(purchase_order=po, tracking_number=str(i), confirmed_at=self.now)
            PurchaseShipmentLine.objects.create(purchase_shipment=parcel, purchase_line=line, quantity_shipped=4)
            for key, package, quantity in [("d", None, 1), ("p", parcel, 2)]:
                receipt = Receipt.objects.create(organization=self.org, purchase_order=po, purchase_shipment=package,
                                                 warehouse=self.wh, number=f"{key}{i}", idempotency_key=f"{key}{i}",
                                                 received_at=self.now, status=Receipt.Status.COMPLETED)
                ReceiptLine.objects.create(receipt=receipt, purchase_line=line, sku=self.sku, quantity=quantity, unit_cost=1)
        self.assertEqual(pending_purchase_quantity(line), 5)
        with CaptureQueriesContext(connection) as queries:
            inbound = calculate_inbound_snapshot(organization=self.org, warehouse=self.wh, sku=self.sku)
        self.assertLessEqual(len(queries), 10)
        self.assertEqual((inbound.purchased_pending_shipment, inbound.in_transit), (250, 100))
        for event, amount in [(StockLedger.Type.MANUAL_INBOUND, 10), (StockLedger.Type.MANUAL_OUTBOUND, -3)]:
            post_stock(organization=self.org, warehouse=self.other, sku=self.sku, event_type=event,
                       on_hand_delta=Decimal(amount), reserved_delta=Decimal(0), reference_type="fixture",
                       reference_id=self.sku.pk, idempotency_key=str(event))
        at = timezone.now()
        skus = [self.sku] + [SKU.objects.create(organization=self.org, code=str(i), product=self.product, cost=1)
                             for i in range(49)]
        profiles = {sku.pk: SKUReplenishmentProfile(sku=sku, primary_warehouse=self.wh) for sku in skus}
        opts = dict(organization=self.org, warehouse=self.wh, as_of=at, supplier=vendor)
        expected = build_replenishment_forecast(sku=self.sku, **opts)
        with CaptureQueriesContext(connection) as queries:
            forecasts = [build_replenishment_forecast(sku=sku, _facts=facts, **opts)
                         for sku, facts in forecast_batches(self.org, self.wh, skus, profiles, at)]
        self.assertLessEqual(len(queries), 15)
        self.assertEqual(len(forecasts), 50)
        self.assertEqual(forecasts[0], expected)
        self.assertEqual(forecasts[0].demand.quantity_7, 3)
        self.assertEqual(forecasts[1].demand.quantity_7, 0)
        self.assertEqual(forecasts[1].inventory.inbound_total, 0)
