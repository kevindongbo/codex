from django.conf import settings
from django.contrib.auth import get_user_model
from django.test import TestCase
from rest_framework.test import APIClient

from apps.erp.models import Membership, Organization, Product, PurchaseOrder, SKU, StockBalance, Supplier, Warehouse


class PurchaseCatalogReleaseTests(TestCase):
    def setUp(self):
        self.user = get_user_model().objects.create_user(username="catalog-release-test")
        self.organization = Organization.objects.create(name="测试组织", slug=settings.INTERNAL_ORGANIZATION_SLUG)
        Membership.objects.create(organization=self.organization, user=self.user, role=Membership.Role.ADMIN)
        self.client = APIClient()

    def test_product_can_be_created_active_with_a_name_only(self):
        self.client.force_authenticate(self.user)
        headers = {"HTTP_X_ORGANIZATION_ID": str(self.organization.pk)}
        created = self.client.post("/api/products/", {"name": "仅名称商品", "activate_on_create": True}, format="json", **headers)
        self.assertEqual(created.status_code, 201, created.data)
        self.assertEqual(created.data["status"], Product.Status.ACTIVE)
        self.assertEqual(created.data["source_url"], "")
        self.assertEqual(created.data["skus"], [])
        self.assertFalse(StockBalance.objects.filter(sku__product_id=created.data["id"]).exists())

        for data in ({"name": " ", "activate_on_create": True}, {"name": "监控商品", "monitoring_enabled": True}):
            response = self.client.post("/api/products/", data, format="json", **headers)
            self.assertEqual(response.status_code, 400, response.data)

    def test_sku_actions_preserve_parent_and_siblings(self):
        self.client.force_authenticate(self.user)
        headers = {"HTTP_X_ORGANIZATION_ID": str(self.organization.pk)}
        product = Product.objects.create(organization=self.organization, name="有多规格", status=Product.Status.ACTIVE)
        first = SKU.objects.create(organization=self.organization, product=product, code="FIRST-SKU")
        second = SKU.objects.create(organization=self.organization, product=product, code="SECOND-SKU")
        path = f"/api/skus/{first.pk}/"
        self.assertEqual(self.client.delete(path, **headers).status_code, 400)
        self.assertEqual(self.client.patch(path, {"active": False}, format="json", **headers).status_code, 200)
        self.assertEqual(self.client.delete(path, **headers).status_code, 204)
        product.refresh_from_db()
        second.refresh_from_db()
        self.assertEqual(product.status, Product.Status.ACTIVE)
        self.assertTrue(second.active)
        self.assertEqual(list(product.skus.values_list("pk", flat=True)), [second.pk])

    def test_purchase_creation_saves_shipments_atomically(self):
        self.client.force_authenticate(self.user)
        headers = {"HTTP_X_ORGANIZATION_ID": str(self.organization.pk)}
        warehouse = Warehouse.objects.create(organization=self.organization, code="PACKAGE-WH", name="采购仓")
        supplier = Supplier.objects.create(organization=self.organization, code="PACKAGE", name="供应商")
        product = Product.objects.create(organization=self.organization, name="商品", status=Product.Status.ACTIVE)
        sku = SKU.objects.create(organization=self.organization, product=product, code="PACKAGE-SKU", cost="5")
        payload = {
            "number": "PO-PACKAGE", "supplier": str(supplier.pk), "warehouse": str(warehouse.pk),
            "lines": [{"sku": str(sku.pk), "quantity_ordered": "10", "unit_cost": "5"}],
            "shipments": [{"domestic_tracking_number": "CN-01", "international_tracking_number": "INT-01",
                           "lines": [{"sku": str(sku.pk), "quantity_shipped": "11"}]}],
        }
        response = self.client.post("/api/purchase-orders/", payload, format="json", **headers)
        self.assertEqual(response.status_code, 400, response.data)
        self.assertFalse(PurchaseOrder.objects.filter(number="PO-PACKAGE").exists())
        payload["shipments"][0]["lines"][0]["quantity_shipped"] = "10"
        response = self.client.post("/api/purchase-orders/", payload, format="json", **headers)
        self.assertEqual(response.status_code, 201, response.data)
        package = response.data["shipments"][0]
        self.assertEqual(package["domestic_tracking_number"], "CN-01")
        self.assertEqual(package["international_tracking_number"], "INT-01")
        self.assertEqual(package["lines"][0]["quantity_shipped"], "10.000")
