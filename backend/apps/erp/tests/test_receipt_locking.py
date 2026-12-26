"""Inventory invariants for nullable joins, retries and competing staff actions."""
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier

from django.conf import settings
from django.contrib.auth import get_user_model
from django.core.exceptions import ValidationError
from django.db import connections
from django.test import TestCase, TransactionTestCase, skipUnlessDBFeature
from rest_framework.test import APIClient

from apps.erp.models import (
    AuditLog, Membership, Organization, Product, PurchaseOrder, PurchaseOrderLine,
    Receipt, ReturnLine, ReturnOrder, ReturnReceipt, SalesOrder, SalesOrderLine,
    SKU, StockBalance, StockLedger, Supplier, Warehouse,
)
from apps.erp.services import edit_purchase, receive_purchase, receive_return, reject_return


class ReceiptFixtures:
    def setUp(self):
        super().setUp()
        self.org = Organization.objects.create(name="演练", slug=settings.INTERNAL_ORGANIZATION_SLUG)
        self.user = get_user_model().objects.create(username="receipt-operator")
        self.member = Membership.objects.create(
            organization=self.org, user=self.user, role=Membership.Role.WAREHOUSE,
        )
        self.warehouse = Warehouse.objects.create(organization=self.org, code="A", name="演练仓")
        self.member.authorized_warehouses.add(self.warehouse)
        product = Product.objects.create(organization=self.org, name="演练包", status=Product.Status.ACTIVE)
        self.sku = SKU.objects.create(organization=self.org, product=product, code="DEMO-A")
        self.order = SalesOrder.objects.create(
            organization=self.org, number="SO", warehouse=self.warehouse, status=SalesOrder.Status.SHIPPED,
        )
        SalesOrderLine.objects.create(order=self.order, sku=self.sku, quantity=3, quantity_shipped=3)

    def purchase(self):
        supplier = Supplier.objects.create(organization=self.org, code="S", name="演练供应商")
        po = PurchaseOrder.objects.create(
            organization=self.org, number="PO", supplier=supplier, warehouse=self.warehouse,
            status=PurchaseOrder.Status.SUBMITTED,
        )
        line = PurchaseOrderLine.objects.create(purchase_order=po, sku=self.sku, quantity_ordered=5, unit_cost=10)
        return po, line

    def pending_return(self, source):
        order = ReturnOrder.objects.create(
            organization=self.org, number="R", warehouse=self.warehouse, original_order=source,
        )
        line = ReturnLine.objects.create(return_order=order, sku=self.sku, quantity_expected=3)
        return order, line

    def post_return(self, path="receive-from-order/", number="R"):
        client = APIClient()
        client.force_authenticate(self.user)
        data = {"number": number, "original_order": str(self.order.pk), "warehouse": str(self.warehouse.pk),
                "lines": [{"sku": str(self.sku.pk), "quantity_expected": "2", "condition": "restock"}]}
        if path:
            data["idempotency_key"] = "combo-" + number
        response = client.post("/api/returns/" + path, data, format="json",
                               HTTP_X_ORGANIZATION_ID=str(self.org.pk))
        return response.status_code

    def assert_stock(self, quantity):
        if not quantity:
            self.assertFalse(StockBalance.objects.exists() or StockLedger.objects.exists())
            return
        self.assertEqual(StockBalance.objects.get(warehouse=self.warehouse, sku=self.sku).on_hand, quantity)
        self.assertEqual(StockLedger.objects.get(warehouse=self.warehouse, sku=self.sku).on_hand_delta, quantity)


class NullableReceiptTests(ReceiptFixtures, TestCase):
    def test_edit_purchase_with_no_purchaser(self):
        po, line = self.purchase()
        edit_purchase(purchase_order=po, data={"lines": [{"sku": self.sku, "quantity_ordered": 4, "unit_cost": 12}]})
        line.refresh_from_db()
        self.assertEqual((line.quantity_ordered, line.unit_cost), (4, 12))
        self.assertIsNone(AuditLog.objects.get(action="purchase.edit").after["purchaser_id"])
        self.assert_stock(0)

    def test_missing_original_order_still_reaches_business_validation(self):
        order, line = self.pending_return(None)
        with self.assertRaisesMessage(ValidationError, "退货单必须关联已出库订单"):
            receive_return(return_order=order, quantities=[{"return_line": line, "quantity": 1}], idempotency_key="r")
        self.assertEqual(reject_return(return_order=order).status, ReturnOrder.Status.REJECTED)
        self.assertFalse(ReturnReceipt.objects.exists())
        self.assert_stock(0)

    def test_combined_receipt_rechecks_warehouse_even_on_replay(self):
        self.assertEqual(self.post_return(), 201)
        self.member.authorized_warehouses.clear()
        self.assertEqual(self.post_return(), 403)
        self.assertEqual(self.post_return(number="another"), 403)
        self.assertEqual(ReturnOrder.objects.count(), 1)
        self.assert_stock(2)


@skipUnlessDBFeature("has_select_for_update_of")
class ReceiptRaceTests(ReceiptFixtures, TransactionTestCase):
    @staticmethod
    def race(left, right):
        start = Barrier(2)

        def run(work):
            try:
                connections["default"].ensure_connection()
                start.wait(timeout=10)
                try:
                    return work()
                except ValidationError:
                    return "rejected-request"
            finally:
                connections.close_all()

        with ThreadPoolExecutor(max_workers=2) as pool:
            jobs = [pool.submit(run, work) for work in (left, right)]
            return [job.result(timeout=25) for job in jobs]

    def test_purchase_shrink_cannot_undercut_concurrent_receipt(self):
        po, line = self.purchase()

        def shrink():
            edit_purchase(purchase_order=po, data={"lines": [{"sku": self.sku, "quantity_ordered": 2, "unit_cost": 10}]})
            return "edited"

        def receive():
            receive_purchase(organization=self.org, purchase_order=po, number="RC", idempotency_key="rc",
                             lines=[{"purchase_line": line, "quantity": 3, "unit_cost": 10}])
            return "received"

        outcomes = self.race(shrink, receive)
        self.assertEqual(outcomes.count("rejected-request"), 1)
        line.refresh_from_db()
        if "received" in outcomes:
            self.assertEqual((line.quantity_ordered, line.quantity_received), (5, 3))
            self.assertEqual(Receipt.objects.count(), 1)
            self.assert_stock(3)
        else:
            self.assertEqual((line.quantity_ordered, line.quantity_received), (2, 0))
            self.assertFalse(Receipt.objects.exists())
            self.assert_stock(0)

    def test_two_retries_of_same_return_only_post_once(self):
        order, line = self.pending_return(self.order)

        def receive():
            return receive_return(return_order=order, quantities=[{"return_line": line, "quantity": 2}],
                                  idempotency_key="same").status

        self.assertEqual(self.race(receive, receive), [ReturnOrder.Status.PARTIAL] * 2)
        line.refresh_from_db()
        self.assertEqual(line.quantity_received, 2)
        self.assertEqual(ReturnReceipt.objects.count(), 1)
        self.assertEqual(AuditLog.objects.filter(action="return.receive").count(), 1)
        self.assert_stock(2)

    def test_rejection_and_restock_are_mutually_exclusive(self):
        order, line = self.pending_return(self.order)

        def receive():
            return receive_return(return_order=order, quantities=[{"return_line": line, "quantity": 3}],
                                  idempotency_key="receive").status

        outcomes = self.race(receive, lambda: reject_return(return_order=order).status)
        order.refresh_from_db()
        line.refresh_from_db()
        self.assertIn(order.status, (ReturnOrder.Status.RECEIVED, ReturnOrder.Status.REJECTED))
        self.assertCountEqual(outcomes, [order.status, "rejected-request"])
        received = order.status == ReturnOrder.Status.RECEIVED
        self.assertEqual(ReturnReceipt.objects.count(), int(received))
        self.assertEqual(line.quantity_received, 3 if received else 0)
        self.assert_stock(3 if received else 0)

    def test_combined_receipt_retries_return_the_same_document(self):
        self.assertCountEqual(self.race(self.post_return, self.post_return), [201, 200])
        self.assertEqual(ReturnOrder.objects.count(), 1)
        self.assertEqual(ReturnReceipt.objects.count(), 1)
        self.assert_stock(2)

    def test_two_new_requests_cannot_exceed_the_same_shipped_quantity(self):
        outcomes = self.race(lambda: self.post_return("", "one"), lambda: self.post_return("", "two"))
        self.assertCountEqual(outcomes, [201, 400])
        self.assertEqual(ReturnOrder.objects.count(), 1)
        self.assertEqual(ReturnLine.objects.get().quantity_expected, 2)
        self.assert_stock(0)
