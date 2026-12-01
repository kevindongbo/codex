import os
from datetime import timedelta
from io import StringIO
from unittest.mock import patch

from cryptography.fernet import Fernet
from django.conf import settings
from django.contrib.auth import get_user_model
from django.core.management import call_command
from django.test import TestCase
from django.utils import timezone
from rest_framework.test import APIClient

from apps.erp.models import (
    Membership, Organization, Product, SalesOrder, SalesOrderLine, SKU, StockBalance, StockLedger, StockReservation, Warehouse,
)
from apps.erp.wms_client import INVENTORY, ORDERS, WAREHOUSES, WmsError
from apps.erp.wms_inventory import pull_inventory
from apps.erp.wms_models import WmsInventoryConnection, WmsInventoryBatch, WmsSkuMapping


def grant(access="test-access"):
    return {
        "accessToken": access, "refreshToken": "test-refresh", "userId": 12,
        "expireIn": 86400, "refreshExpireIn": 31536000,
    }


def wms_row(sku, total=15, available=14, error=None, locked=None):
    return {
        "sku": sku, "skuNo": "test-code", "totalNum": total, "availableNum": available,
        "lockedNum": total - available if locked is None else locked, "nonGoodNum": 0, "errorMsg": error,
    }


class WmsInventoryTests(TestCase):
    def setUp(self):
        environment = patch.dict(os.environ, {
            "INTEGRATION_ENCRYPTION_KEY": Fernet.generate_key().decode(),
            "JFWMS_BASE_URL": "https://warehouse.example",
            "JFWMS_DOMAIN": "warehouse.example",
            "JFWMS_CLIENT_ID": "test-client",
            "JFWMS_CLIENT_SECRET": "test-secret",
        })
        environment.start()
        self.addCleanup(environment.stop)
        self.org = Organization.objects.create(name="ERP", slug=settings.INTERNAL_ORGANIZATION_SLUG)
        self.user = get_user_model().objects.create_user(username="wms-admin")
        Membership.objects.create(organization=self.org, user=self.user, role=Membership.Role.ADMIN)
        self.client = APIClient()
        self.client.force_authenticate(self.user)
        self.warehouse = Warehouse.objects.create(organization=self.org, code="MAL", name="ERP Malaysia")
        self.product = Product.objects.create(organization=self.org, name="Bag", status=Product.Status.ACTIVE)
        self.sku = SKU.objects.create(organization=self.org, product=self.product, code="AI-BAG-JALUR-08")
        self.balance = StockBalance.objects.create(
            organization=self.org, warehouse=self.warehouse, sku=self.sku, on_hand=10, reserved=2,
        )
        self.api = "/api/wms-inventory/"

    def _query(self, path, *, user_id, access_token, body):
        self.assertEqual(user_id, "12")
        if path == WAREHOUSES:
            return [{"code": "JACSTAR", "name": "Malaysia", "isAuth": True}], "warehouse-request"
        if path == ORDERS:
            return {"pageNo": 1, "pageSize": 100, "totalPage": 0, "totalSize": 0, "rows": []}, "order-request"
        self.assertEqual(path, INVENTORY)
        self.assertEqual(body["warehouse"], "JACSTAR")
        self.assertIn(access_token, {"test-access", "refreshed-access"})
        page = body["pageNo"]
        rows = [wms_row("AI-BAG-JALUR-08")] if page == 1 else [wms_row("Spacing - 01", 0, 0)]
        return {"page": {"pageNo": page, "pageSize": 1, "totalPage": 2, "totalSize": 2, "rows": rows}}, "inventory-request"

    def _connect_and_bind(self):
        with patch("apps.erp.wms_client.WmsClient.authorize", return_value=grant()):
            response = self.client.post(self.api + "connection/", {
                "email": "owner@example.com", "token": "test-temporary-token",
            }, format="json")
        self.assertEqual(response.status_code, 200, response.data)
        self.assertNotIn("test-access", str(response.data))
        connection = WmsInventoryConnection.objects.get()
        self.assertNotEqual(connection.access_token_encrypted, "test-access")
        with patch("apps.erp.wms_client.WmsClient.query", side_effect=self._query):
            response = self.client.post(self.api + "bindings/", {
                "warehouse_id": self.warehouse.pk, "external_code": "JACSTAR",
            }, format="json")
        self.assertEqual(response.status_code, 200, response.data)
        return response.data["id"]

    def test_queue_worker_and_snapshot_use_wms_without_posting_local_stock(self):
        binding = self._connect_and_bind()
        path = self.api + f"bindings/{binding}/snapshot/"
        first = self.client.post(path, {}, format="json")
        second = self.client.post(path, {}, format="json")
        self.assertEqual(first.status_code, 202)
        self.assertEqual(first.data, second.data)
        WmsInventoryConnection.objects.update(access_expires_at=timezone.now() - timedelta(seconds=1))
        with patch("apps.erp.wms_client.WmsClient.refresh", return_value=grant("refreshed-access")) as refresh, patch(
            "apps.erp.wms_client.WmsClient.query", side_effect=self._query,
        ):
            call_command("sync_wms_inventory", stdout=StringIO())
            call_command("sync_wms_inventory", stdout=StringIO())
        refresh.assert_called_once_with("12", "test-refresh")
        batch = WmsInventoryBatch.objects.get()
        self.assertEqual(batch.status, "complete")
        self.assertEqual(batch.page_count, 2)
        response = self.client.get(path)
        self.assertEqual(response.data["total"], 1)
        results = {row["external_sku"]: row for row in response.data["rows"]}
        self.assertEqual(results[self.sku.code]["status"], "difference")
        self.assertEqual(results[self.sku.code]["wms"]["available"], 14)
        self.assertNotIn("Spacing - 01", results)
        self.assertEqual(SKU.objects.count(), 1)
        self.balance.refresh_from_db()
        self.assertEqual(self.balance.on_hand, 10)
        self.assertEqual(self.balance.reserved, 2)
        self.assertFalse(StockLedger.objects.exists())

    def test_duplicate_or_failed_second_page_preserves_last_complete_snapshot(self):
        binding = self._connect_and_bind()
        with patch("apps.erp.wms_client.WmsClient.query", side_effect=self._query):
            previous = pull_inventory(binding, source="scheduled")

        def broken(path, **kwargs):
            result, trace = self._query(path, **kwargs)
            if path == INVENTORY and kwargs["body"]["pageNo"] == 2:
                result["page"]["rows"] = [wms_row(self.sku.code)]
            return result, trace

        with patch("apps.erp.wms_client.WmsClient.query", side_effect=broken):
            with self.assertRaisesRegex(WmsError, "duplicate_sku"):
                pull_inventory(binding, source="manual")
        failed = WmsInventoryBatch.objects.get(status="failed")
        self.assertFalse(failed.rows.exists())
        self.assertEqual(failed.error_code, "duplicate_sku")
        response = self.client.get(self.api + f"bindings/{binding}/snapshot/")
        self.assertEqual(response.data["snapshot_id"], previous.pk)

    def test_authorization_respects_warehouse_and_admin_roles(self):
        binding = self._connect_and_bind()
        worker = get_user_model().objects.create_user(username="wms-warehouse")
        membership = Membership.objects.create(organization=self.org, user=worker, role=Membership.Role.WAREHOUSE)
        self.client.force_authenticate(worker)
        path = self.api + f"bindings/{binding}/snapshot/"
        overview = self.api + f"warehouse/{self.warehouse.pk}/overview/"
        orders = self.api + f"bindings/{binding}/orders/"
        self.assertEqual(self.client.get(path).status_code, 404)
        self.assertEqual(self.client.get(overview).status_code, 404)
        self.assertEqual(self.client.get(orders).status_code, 404)
        self.assertEqual(self.client.post(path, {}, format="json").status_code, 404)
        self.assertEqual(self.client.get(self.api + "warehouses/").status_code, 403)
        self.assertEqual(self.client.post(self.api + "connection/", {}, format="json").status_code, 403)
        membership.authorized_warehouses.add(self.warehouse)
        self.assertEqual(self.client.get(path).status_code, 200)
        self.assertEqual(self.client.get(overview).data["stock"], {"total": None, "available": None, "locked": None})
        self.assertEqual(self.client.get(orders).status_code, 200)
        self.assertEqual(self.client.post(path, {}, format="json").status_code, 202)

    def test_renaming_warehouse_sku_rematches_by_exact_code_and_ignores_old_manual_mapping(self):
        binding = self._connect_and_bind()
        with patch("apps.erp.wms_client.WmsClient.query", side_effect=self._query):
            pull_inventory(binding, source="manual")
        WmsSkuMapping.objects.create(
            connection=WmsInventoryConnection.objects.get(), organization=self.org, sku=self.sku, external_sku="Spacing - 01",
        )
        original = self.client.get(self.api + f"bindings/{binding}/snapshot/").data["rows"]
        self.assertEqual([row["external_sku"] for row in original], [self.sku.code])
        edited = self.client.patch(f"/api/skus/{self.sku.pk}/", {
            "code": "Spacing - 01",
        }, format="json")
        self.assertEqual(edited.status_code, 200, edited.data)
        rows = self.client.get(self.api + f"bindings/{binding}/snapshot/").data["rows"]
        self.assertEqual([row["external_sku"] for row in rows], ["Spacing - 01"])
        self.assertEqual(rows[0]["wms"]["available"], 0)
        self.balance.refresh_from_db()
        self.assertEqual(self.balance.sku_id, self.sku.pk)
        self.assertEqual(self.balance.on_hand, 10)

    def test_warehouse_membership_is_manual_idempotent_and_preserves_balances(self):
        binding = self._connect_and_bind()
        new_sku = SKU.objects.create(organization=self.org, product=self.product, code="Spacing - 01")
        overview = self.api + f"warehouse/{self.warehouse.pk}/overview/"
        path = "/api/stock-balances/warehouse-item/"
        with patch("apps.erp.wms_client.WmsClient.query", side_effect=self._query):
            pull_inventory(binding, source="manual")
        self.assertEqual(len(self.client.get(overview).data["rows"]), 1)
        payload = {"warehouse": self.warehouse.pk, "sku": new_sku.pk, "listed": True}
        first = self.client.post(path, payload, format="json")
        self.assertEqual(first.status_code, 200, first.data)
        self.assertEqual(first.data, self.client.post(path, payload, format="json").data)
        self.assertEqual(len(self.client.get(overview).data["rows"]), 2)

        removed = self.client.post(path, dict(payload, sku=self.sku.pk, listed=False), format="json")
        self.assertEqual(removed.status_code, 200, removed.data)
        self.balance.refresh_from_db()
        self.assertFalse(self.balance.listed)
        self.assertEqual(self.balance.on_hand, 10)
        self.assertEqual(self.balance.reserved, 2)
        self.assertFalse(StockLedger.objects.exists())
        with patch("apps.erp.wms_client.WmsClient.query", side_effect=self._query):
            pull_inventory(binding, source="manual")
        self.assertEqual([row["erp_sku"] for row in self.client.get(overview).data["rows"]], [new_sku.code])
        restored = self.client.post(path, dict(payload, sku=self.sku.pk), format="json")
        self.assertEqual(restored.data["id"], self.balance.pk)
        self.assertEqual(len(self.client.get(overview).data["rows"]), 2)

        worker = get_user_model().objects.create_user(username="other-warehouse")
        Membership.objects.create(organization=self.org, user=worker, role=Membership.Role.WAREHOUSE)
        self.client.force_authenticate(worker)
        self.assertEqual(self.client.post(path, payload, format="json").status_code, 403)

    def test_warehouse_overview_compares_lock_even_with_equal_on_hand_and_available(self):
        binding = self._connect_and_bind()
        self.balance.on_hand, self.balance.reserved = 15, 1
        self.balance.save()

        def inventory_query(path, **kwargs):
            if path == INVENTORY:
                return {"page": {
                    "pageNo": 1, "pageSize": 1, "totalPage": 1, "totalSize": 1,
                    "rows": [wms_row(self.sku.code, locked=2)],
                }}, "inventory-request"
            return self._query(path, **kwargs)

        with patch("apps.erp.wms_client.WmsClient.query", side_effect=inventory_query):
            pull_inventory(binding, source="manual")
        response = self.client.get(self.api + f"warehouse/{self.warehouse.pk}/overview/")
        self.assertTrue(response.data["bound"])
        self.assertEqual(response.data["stock"], {"total": 15, "available": 14, "locked": 2})
        self.assertEqual(response.data["rows"][0]["status"], "difference")
        self.assertEqual(response.data["rows"][0]["erp"]["reserved"], "1.000")
        self.assertFalse(StockLedger.objects.exists())

    def test_order_snapshot_matches_scoped_reservations_and_terminal_orders(self):
        binding = self._connect_and_bind()
        active = SalesOrder.objects.create(
            organization=self.org, warehouse=self.warehouse, number="ERP1", external_ref="SHOP1", status="allocated",
        )
        line = SalesOrderLine.objects.create(order=active, sku=self.sku, quantity=1, quantity_reserved=1)
        StockReservation.objects.create(
            organization=self.org, warehouse=self.warehouse, order_line=line, sku=self.sku, quantity=1, idempotency_key="erp1",
        )
        pending = SalesOrder.objects.create(
            organization=self.org, warehouse=self.warehouse, number="ERP2", external_ref="SHOP2", status="ready",
        )
        SalesOrderLine.objects.create(order=pending, sku=self.sku, quantity=1)
        closed = SalesOrder.objects.create(
            organization=self.org, warehouse=self.warehouse, number="ERP3", external_ref="SHOP3", status="shipped",
        )
        SalesOrderLine.objects.create(order=closed, sku=self.sku, quantity=1, quantity_shipped=1)
        foreign = Warehouse.objects.create(organization=self.org, code="OTHER", name="Other warehouse")
        SalesOrder.objects.create(organization=self.org, warehouse=foreign, number="ERP4", external_ref="SHOP4")
        rows = [{
            "warehouse": warehouse, "orderNo": f"WMS{i}", "platformOrderNo": f"SHOP{i}",
            "status": status, "skuList": [{"sku": self.sku.code, "num": 1}], "trackingNo": "private-example",
        } for i, warehouse, status in [(1, "JACSTAR", 3), (2, "JACSTAR", 3), (3, "JACSTAR", 7), (4, "JACSTAR", 8), (5, "OTHER", 6)]]

        def order_query(path, **kwargs):
            if path != ORDERS:
                return self._query(path, **kwargs)
            body = kwargs["body"]
            self.assertIn("beginTime", body)
            number = body["pageNo"]
            return {
                "pageNo": number, "pageSize": 3, "totalPage": 2, "totalSize": 5,
                "rows": rows[(number - 1) * 3:number * 3],
            }, "test-order-request"

        with patch("apps.erp.wms_client.WmsClient.query", side_effect=order_query):
            pull_inventory(binding, source="manual")
        url = self.api + f"bindings/{binding}/orders/"
        response = self.client.get(url, {"filter": "all", "search": self.sku.code})
        self.assertEqual(response.status_code, 200)
        results = {row["wms_number"]: row for row in response.data["rows"]}
        self.assertEqual({key: row["result"] for key, row in results.items()}, {
            "WMS1": "reservation_candidate", "WMS2": "reservation_difference",
            "WMS3": "terminal_match", "WMS4": "missing_erp_order",
        })
        self.assertEqual(results["WMS1"]["erp_reserved"], "1")
        self.assertIsNone(results["WMS4"]["erp_reserved"])
        self.assertEqual(self.client.get(url).data["total"], 2)
        self.assertNotIn("private-example", str(response.data))
        self.assertEqual(StockReservation.objects.count(), 1)
        self.assertFalse(StockLedger.objects.exists())

    def test_order_error_does_not_discard_fresh_inventory(self):
        binding = self._connect_and_bind()

        def failure(path, **kwargs):
            if path == ORDERS:
                raise WmsError("invalid_order_page")
            return self._query(path, **kwargs)

        with patch("apps.erp.wms_client.WmsClient.query", side_effect=failure):
            batch = pull_inventory(binding, source="manual")
        self.assertEqual(batch.status, "complete")
        self.assertEqual(self.client.get(self.api + f"bindings/{binding}/orders/").data["error"], "invalid_order_page")
