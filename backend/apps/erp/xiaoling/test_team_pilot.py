"""Exercise the ERP member login and ordinary authorization path on isolated fixtures."""
import secrets
from unittest.mock import patch

from django.contrib.auth import get_user_model
from django.test import TestCase, override_settings
from rest_framework.test import APIClient

from ..models import AIInvocationLog, Membership, PurchaseOrder, StockLedger
from . import tests
from .models import SkillRun


class TeamPilotTests(TestCase):
    setUp = tests.XiaolingTests.setUp
    as_user = tests.XiaolingTests.as_user
    send = tests.XiaolingTests.send
    add = tests.XiaolingTests.add
    grant = tests.XiaolingTests.grant

    def login(self, user, value):
        client = APIClient(HTTP_X_FORWARDED_PROTO="https")
        response = client.post("/api/auth/token/", {"username": user.username, "password": value}, format="json")
        self.assertEqual(response.status_code, 200)
        client.credentials(HTTP_AUTHORIZATION="Bearer " + response.data["access"],
                           HTTP_X_ORGANIZATION_ID=str(self.org.pk))
        info = client.get("/api/auth/me/")
        self.assertEqual(info.status_code, 200)
        self.assertFalse(info.json()["user"]["is_owner"])
        self.assertEqual(info["Strict-Transport-Security"], "max-age=300")
        return client

    @override_settings(SECURE_SSL_REDIRECT=True, SECURE_HSTS_SECONDS=300,
                       SECURE_HSTS_INCLUDE_SUBDOMAINS=False, SECURE_HSTS_PRELOAD=False)
    @patch("apps.erp.xiaoling.responses.post", side_effect=AssertionError("Unexpected model request"))
    def test_two_signed_in_devices_and_an_unassigned_member(self, model):
        base = "/api/xiaoling/"
        self.client.defaults["HTTP_X_FORWARDED_PROTO"] = "https"
        outsider = get_user_model().objects.create(username="non-participant")
        Membership.objects.create(organization=self.org, user=outsider, role="manager")
        value = secrets.token_urlsafe(32)
        self.person.set_password(value)
        self.person.save(update_fields=["password"])
        first, second = self.login(self.person, value), self.login(self.person, value)
        other_value = secrets.token_urlsafe(32)
        outsider.set_password(other_value)
        outsider.save(update_fields=["password"])
        other = self.login(outsider, other_value)
        self.assertEqual(APIClient().get(base + "skills/", secure=True).status_code, 401)
        self.assertEqual(first.get(base + "skills/").json()["skills"], [])
        self.grant("use")
        self.add("实拍拉链开合，避免宣传防水", title="拉链展示", sku_id=str(self.sku.pk))
        self.assertEqual(other.get(base + "skills/").json()["skills"], [])
        self.assertEqual(first.get(base + "pilot/").status_code, 403)
        data = {"mode": "prompt", "skill": "copywriting", "task": "product_title",
                "input": "Ada zip?", "sku_id": str(self.sku.pk), "product_id": str(self.product.pk),
                "request_id": "member-pilot"}
        created = first.post(base + "runs/", data, format="json")
        self.assertEqual(created.status_code, 201)
        record = base + "runs/" + created.json()["id"] + "/"
        seen = second.get(record)
        self.assertEqual(seen.status_code, 200)
        self.assertIn("实拍拉链开合", seen.json()["prompt"])
        self.assertIn("no-store", seen["Cache-Control"])
        self.assertIn("private", seen["Cache-Control"])
        self.assertEqual(other.get(record).status_code, 404)
        self.assertEqual(other.post(base + "runs/", data, format="json").status_code, 404)
        score = {"version": 0, "hit": True}
        self.assertEqual(second.put(record + "assessment/", score, format="json").status_code, 200)
        self.assertEqual(first.put(record + "assessment/", score, format="json").status_code, 409)
        self.assertEqual(self.send("pilot/")["results"][0]["prompt"]["hits"], 1)
        self.grant("none")
        for device in (first, second):
            self.assertEqual(device.get(record).status_code, 404)
            self.assertEqual(device.get(base + "skills/").json()["skills"], [])
        self.person.is_active = False
        self.person.save(update_fields=["is_active"])
        self.assertEqual(first.get(base + "skills/").status_code, 401)
        self.assertEqual(SkillRun.objects.count(), 1)
        model.assert_not_called()
        self.assertFalse(AIInvocationLog.objects.exists() or PurchaseOrder.objects.exists() or StockLedger.objects.exists())
