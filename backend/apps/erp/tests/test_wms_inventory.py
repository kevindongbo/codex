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

from apps.erp.models import Membership, Organization, Product, SKU, StockBalance, StockLedger, Warehouse
from apps.erp.wms_client import INVENTORY, WAREHOUSES, WmsError
from apps.erp.wms_inventory import pull_inventory
from apps.erp.wms_models import WmsInventoryConnection, WmsInventoryBatch


def grant(access="test-access"):
    return {
        "accessToken": access, "refreshToken": "test-refresh", "userId": 12,
        "expireIn": 86400, "refreshExpireIn": 31536000,
    }


def wms_row(sku, total=15, available=14, error=None):
    return {
        "sku": sku, "skuNo": "test-code", "totalNum": total, "availableNum": available,
        "lockedNum": total - available, "nonGoodNum": 0, "errorMsg": error,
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
        self.assertEqual(response.data["total"], 2)
        results = {row["external_sku"]: row for row in response.data["rows"]}
        self.assertEqual(results[self.sku.code]["status"], "difference")
        self.assertEqual(results[self.sku.code]["wms"]["available"], 14)
        self.assertEqual(results["Spacing - 01"]["wms"]["available"], 0)
        self.assertEqual(results["Spacing - 01"]["status"], "unmatched")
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
        self.assertEqual(self.client.get(path).status_code, 404)
        self.assertEqual(self.client.post(path, {}, format="json").status_code, 404)
        self.assertEqual(self.client.get(self.api + "warehouses/").status_code, 403)
        self.assertEqual(self.client.post(self.api + "connection/", {}, format="json").status_code, 403)
        membership.authorized_warehouses.add(self.warehouse)
        self.assertEqual(self.client.get(path).status_code, 200)
        self.assertEqual(self.client.post(path, {}, format="json").status_code, 202)

    def test_explicit_mapping_reports_collision_instead_of_combining_stock(self):
        binding = self._connect_and_bind()
        with patch("apps.erp.wms_client.WmsClient.query", side_effect=self._query):
            pull_inventory(binding, source="manual")
        mapped = self.client.post(self.api + "sku-mappings/", {
            "external_sku": "Spacing - 01", "erp_sku": self.sku.code,
        }, format="json")
        self.assertEqual(mapped.status_code, 200, mapped.data)
        data = self.client.get(self.api + f"bindings/{binding}/snapshot/?filter=review").data
        self.assertEqual({row["status"] for row in data["rows"]}, {"mapping_conflict"})
        self.assertEqual(data["total"], 2)
