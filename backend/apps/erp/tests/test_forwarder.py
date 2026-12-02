from decimal import Decimal

from django.core.exceptions import ValidationError
from django.test import TestCase

from apps.erp.forwarder import assign_manual_stock, assign_receipt_stock, review_manual_stock
from apps.erp.models import Organization, Product, PurchaseOrder, PurchaseOrderLine, PurchaseShipment, PurchaseShipmentLine, SKU, StockBalance, StockTransfer, StockTransferLine, Supplier, Warehouse
from apps.erp.serializers import StockBalanceSerializer
from apps.erp.services import confirm_purchase_shipment, dispatch_stock_transfer, manual_stock_movement, receive_purchase, reserve_stock_transfer_draft, reverse_stock_ledger, submit_purchase


class ForwarderTests(TestCase):
    def setUp(self):
        self.org = Organization.objects.create(name="ERP", slug="forwarder-test")
        self.source = Warehouse.objects.create(organization=self.org, name="New forwarder", code="NEW-FWD", warehouse_type="forwarder")
        self.destination = Warehouse.objects.create(organization=self.org, name="Malaysia", code="MY", warehouse_type="overseas")
        self.supplier = Supplier.objects.create(organization=self.org, name="Supplier", code="SUP")
        product = Product.objects.create(organization=self.org, name="Bags", status="active")
        self.a = SKU.objects.create(organization=self.org, product=product, code="SKU-A")
        self.b = SKU.objects.create(organization=self.org, product=product, code="SKU-B")

    def receive(self, number, quantities, warehouse=None, track=True):
        warehouse = warehouse or self.source
        order = PurchaseOrder.objects.create(
            organization=self.org, number=number, warehouse=warehouse, supplier=self.supplier, status="submitted",
        )
        package = PurchaseShipment.objects.create(
            purchase_order=order, domestic_tracking_number=number if track else "",
        )
        lines = [{
            "purchase_line": PurchaseOrderLine.objects.create(purchase_order=order, sku=sku, quantity_ordered=qty, unit_cost=2),
            "quantity": qty,
        } for sku, qty in quantities]
        for _ in range(2):
            receive_purchase(organization=self.org, purchase_order=order, purchase_shipment=package,
                             number="GRN-" + number, lines=lines, idempotency_key=number)
        return package

    def stock(self, sku, warehouse=None):
        return StockBalance.objects.get(warehouse=warehouse or self.source, sku=sku)

    def outbound(self, sku, quantity, key, sources=None):
        return manual_stock_movement(organization=self.org, warehouse=self.source, sku=sku, quantity=quantity,
                                     direction="outbound", idempotency_key=key, parcel_allocations=sources)

    def test_new_forwarder_tracks_two_parcels_and_keeps_mixed_sku_until_empty(self):
        first = self.receive("A", [(self.a, 10), (self.b, 2)])
        second = self.receive("B", [(self.a, 8)])
        self.receive("C", [(self.a, 3)], self.destination)
        self.assertFalse(self.stock(self.a, self.destination).forwarder_parcels.exists())
        source = {str(first.pk): Decimal("5")}
        with self.assertRaisesMessage(ValidationError, "请选择实际发出"):
            self.outbound(self.a, 5, "missing")
        ledger = self.outbound(self.a, 5, "partial", source)
        self.assertEqual(self.outbound(self.a, 5, "partial", source).pk, ledger.pk)
        with self.assertRaisesMessage(ValidationError, "来源不一致"):
            self.outbound(self.a, 5, "partial", {str(second.pk): Decimal("5")})
        self.assertEqual(self.stock(self.a).forwarder_parcels.get(shipment=first).remaining, 5)
        self.assertEqual(self.stock(self.a).forwarder_parcels.get(shipment=second).remaining, 8)
        self.outbound(self.a, 5, "finish-a", source)
        self.assertIn(first.pk, [row["shipment"] for row in StockBalanceSerializer(self.stock(self.a)).data["forwarder_stock"]["parcels"]])
        self.outbound(self.b, 2, "finish-b", {str(first.pk): Decimal("2")})
        self.assertNotIn(first.pk, [row["shipment"] for row in StockBalanceSerializer(self.stock(self.a)).data["forwarder_stock"]["parcels"]])
        reverse_stock_ledger(organization=self.org, ledger=ledger)
        self.assertEqual(self.stock(self.a).forwarder_parcels.get(shipment=first).remaining, 5)

    def test_dispatch_charges_source_lots_once_and_posts_destination_transit(self):
        first = self.receive("A", [(self.a, 10)])
        second = self.receive("B", [(self.a, 8)])
        transfer = StockTransfer.objects.create(organization=self.org, number="T", source_warehouse=self.source, destination_warehouse=self.destination)
        StockTransferLine.objects.create(transfer=transfer, sku=self.a, quantity=5)
        reserve_stock_transfer_draft(transfer=transfer)
        sources = {str(self.a.pk): {str(first.pk): Decimal("2"), str(second.pk): Decimal("3")}}
        for _ in range(2):
            dispatch_stock_transfer(transfer=transfer, idempotency_key="T", parcel_allocations=sources)
        self.assertEqual(self.stock(self.a).on_hand, 13)
        self.assertEqual(self.stock(self.a).forwarder_parcels.get(shipment=first).remaining, 8)
        self.assertEqual(self.stock(self.a).forwarder_parcels.get(shipment=second).remaining, 5)
        self.assertEqual(self.stock(self.a, self.destination).in_transit, 5)

    def test_historical_assignment_retries_without_increasing_on_hand(self):
        package = self.receive("A", [(self.a, 10)], track=False)
        package.domestic_tracking_number = "KNOWN"
        package.save()
        balance = self.stock(self.a)
        self.assertEqual(assign_receipt_stock(balance, package, Decimal("4")), 4)
        self.assertEqual(assign_receipt_stock(balance, package, Decimal("4")), 0)
        self.assertEqual(self.stock(self.a).on_hand, 10)
        self.assertEqual(self.stock(self.a).forwarder_parcels.get().remaining, 4)

    def test_manual_tracking_uses_only_unassigned_stock_and_can_be_dispatched(self):
        self.receive("OLD", [(self.a, 7)], track=False)
        balance = self.stock(self.a)
        self.assertEqual(assign_manual_stock(balance, "cn-history", Decimal("4")), 4)
        self.assertEqual(assign_manual_stock(balance, "CN-HISTORY", Decimal("4")), 0)
        with self.assertRaises(ValidationError):
            assign_manual_stock(balance, "CN-OTHER", Decimal("4"))
        self.assertEqual(self.stock(self.a).on_hand, 7)
        details = StockBalanceSerializer(self.stock(self.a)).data["forwarder_stock"]
        self.assertEqual(Decimal(details["unassigned"]), 3)
        self.assertEqual(details["parcels"][0]["tracking"], "CN-HISTORY")
        self.outbound(self.a, 2, "send-manual", {str(details["parcels"][0]["shipment"]): Decimal("2")})
        self.assertEqual(self.stock(self.a).manual_forwarder_parcels.get().remaining, 2)

    def test_domestic_tracking_source_advances_both_inventory_and_purchase_receipts(self):
        self.receive("OLD", [(self.a, 7)], track=False)
        balance = self.stock(self.a)
        assign_manual_stock(balance, "CN-IN", Decimal("1"))
        old_source = balance.manual_forwarder_parcels.get()
        order = PurchaseOrder.objects.create(
            organization=self.org, number="INCOMING", warehouse=self.source, supplier=self.supplier,
        )
        line = PurchaseOrderLine.objects.create(purchase_order=order, sku=self.a, quantity_ordered=10, unit_cost=2)
        shipment = PurchaseShipment.objects.create(
            purchase_order=order, domestic_tracking_number="CN-IN", international_tracking_number="INT-IN",
        )
        PurchaseShipmentLine.objects.create(purchase_shipment=shipment, purchase_line=line, quantity_shipped=10)
        submit_purchase(purchase_order=order)
        confirm_purchase_shipment(purchase_shipment=shipment)
        source = StockBalanceSerializer(self.stock(self.a)).data["in_transit_sources"][0]
        self.assertEqual((source["tracking_number"], source["shipment_id"]), ("CN-IN", str(shipment.pk)))
        before = StockBalanceSerializer(self.stock(self.a)).data
        self.assertEqual(before["forwarder_stock"]["parcels"], [])
        self.assertEqual(before["forwarder_stock"]["blocked_manual_parcels"], [{"id": str(old_source.pk), "tracking": "CN-IN", "remaining": "1.000"}])
        self.assertEqual(Decimal(before["available"]), 6)
        with self.assertRaisesMessage(ValidationError, "请先办理采购收货"):
            assign_manual_stock(balance, " int-in ", Decimal("1"))
        with self.assertRaisesMessage(ValidationError, "可补登的收货数量"):
            assign_receipt_stock(balance, shipment, Decimal("1"))
        with self.assertRaisesMessage(ValidationError, "待核对"):
            self.outbound(self.a, 1, "old-source", {str(old_source.pk): Decimal("1")})
        with self.assertRaisesMessage(ValidationError, "不属于该仓库及 SKU"):
            self.outbound(self.a, 1, "no-receipt", {str(shipment.pk): Decimal("1")})
        with self.assertRaisesMessage(ValidationError, "请选择实际发出"):
            self.outbound(self.a, 7, "try-use-blocked")
        transfer = StockTransfer.objects.create(
            organization=self.org, number="T-BLOCKED", source_warehouse=self.source, destination_warehouse=self.destination,
        )
        StockTransferLine.objects.create(transfer=transfer, sku=self.a, quantity=7)
        with self.assertRaisesMessage(ValidationError, "待核对"):
            reserve_stock_transfer_draft(transfer=transfer)
        with self.assertRaisesMessage(ValidationError, "请选择对应采购包裹收货"):
            receive_purchase(organization=self.org, purchase_order=order, number="GRN-UNLINKED",
                             lines=[{"purchase_line": line, "quantity": 1}], idempotency_key="unlinked")
        self.assertEqual(self.stock(self.a).on_hand, 7)
        receive_purchase(organization=self.org, purchase_order=order, purchase_shipment=shipment,
                         number="GRN-IN", lines=[{"purchase_line": line, "quantity": 5}], idempotency_key="incoming")
        updated = StockBalanceSerializer(self.stock(self.a)).data
        line.refresh_from_db()
        self.assertEqual(line.quantity_received, 5)
        self.assertEqual(Decimal(updated["on_hand"]), 12)
        self.assertEqual(Decimal(updated["in_transit_sources"][0]["remaining_quantity"]), 5)

        self.assertEqual(Decimal(updated["forwarder_stock"]["parcels"][0]["remaining"]), 5)
        with self.assertRaisesMessage(ValidationError, "包裹剩余数量不足"):
            self.outbound(self.a, 6, "try-use-in-transit", {str(shipment.pk): Decimal("6")})
        self.outbound(self.a, 5, "ship-received", {str(shipment.pk): Decimal("5")})
        updated = StockBalanceSerializer(self.stock(self.a)).data
        self.assertEqual(updated["forwarder_stock"]["parcels"], [])
        self.assertEqual(Decimal(updated["in_transit_sources"][0]["remaining_quantity"]), 5)

        balance.refresh_from_db()
        with self.assertRaisesMessage(ValidationError, "属于采购包裹"):
            review_manual_stock(balance, old_source, "CN-IN", Decimal("1"), "INT-IN")
        review_manual_stock(balance, old_source, "CN-IN", Decimal("1"), "CN-CORRECTED")
        self.assertEqual(balance.on_hand, 7)
        self.assertEqual(balance.manual_forwarder_parcels.get().tracking, "CN-CORRECTED")
        with self.assertRaisesMessage(ValidationError, "已变更"):
            review_manual_stock(balance, old_source, "CN-IN", Decimal("1"), "")
        shipment.domestic_tracking_number = "CN-CORRECTED"
        shipment.save(update_fields=["domestic_tracking_number"])
        review_manual_stock(balance, old_source, "CN-CORRECTED", Decimal("1"), "")
        self.assertEqual(balance.manual_forwarder_parcels.get().remaining, 0)
        self.assertEqual(balance.on_hand, 7)
