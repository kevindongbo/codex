from decimal import Decimal

from django.core.exceptions import ValidationError
from django.test import TestCase

from apps.erp.forwarder import assign_receipt_stock
from apps.erp.models import Organization, Product, PurchaseOrder, PurchaseOrderLine, PurchaseShipment, SKU, StockBalance, StockTransfer, StockTransferLine, Supplier, Warehouse
from apps.erp.serializers import StockBalanceSerializer
from apps.erp.services import dispatch_stock_transfer, manual_stock_movement, receive_purchase, reserve_stock_transfer_draft, reverse_stock_ledger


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
