"""Isolated deployment tests. No real users, site configuration or credentials."""
import json
from io import StringIO
from pathlib import Path
from tempfile import TemporaryDirectory

from django.conf import settings
from django.contrib.auth import get_user_model
from django.core.exceptions import ImproperlyConfigured
from django.core.management import call_command
from django.core.management.base import CommandError
from django.test import Client, TestCase, override_settings

from ..models import Membership, Organization, PurchaseOrder, SKU
from .models import SkillGrant
from .pilot_site import pilot_revision


REVISION = "b" * 40
MIDDLEWARE = [*settings.MIDDLEWARE, "apps.erp.xiaoling.pilot_site.PilotBoundary"]


class PilotSiteTests(TestCase):
    def test_marker_flag_and_site_must_match(self):
        db = {"ENGINE": "django.db.backends.postgresql", "HOST": "db", "NAME": "xl_pilot", "USER": "xl_pilot"}
        hosts = ["trial.invalid"]
        with TemporaryDirectory() as temp:
            marker = Path(temp) / "xiaoling-pilot.rev"
            self.assertEqual(pilot_revision(marker, None, db, hosts, secure=True), "")
            with self.assertRaises(ImproperlyConfigured):
                pilot_revision(marker, "1", db, hosts, secure=True)
            marker.write_text(REVISION, encoding="ascii")
            self.assertEqual(pilot_revision(marker, "1", db, hosts, secure=True), REVISION)
            for flag, database, domains, secure in (
                (None, db, hosts, True), ("0", db, hosts, True),
                ("1", dict(db, HOST="external"), hosts, True),
                ("1", dict(db, NAME="other"), hosts, True),
                ("1", db, ["*"], True), ("1", db, hosts * 2, True), ("1", db, hosts, False),
            ):
                with self.subTest(flag=flag, hosts=domains), self.assertRaises(ImproperlyConfigured):
                    pilot_revision(marker, flag, database, domains, secure=secure)
            marker.write_text("not a revision", encoding="ascii")
            with self.assertRaises(ImproperlyConfigured):
                pilot_revision(marker, "1", db, hosts, secure=True)

    def test_normal_checkout_neither_marks_health_nor_bootstraps(self):
        get_user_model().objects.create(username="trial-owner", is_superuser=True)
        self.assertNotIn("X-Xiaoling-Pilot", self.client.get("/api/health/"))
        with self.assertRaises(CommandError):
            call_command("bootstrap_xiaoling_pilot", members=1)
        with self.assertRaises(CommandError):
            call_command("check_xiaoling_pilot", stage="before")
        self.assertFalse(Organization.objects.exists())

    @override_settings(XIAOLING_PILOT_REVISION=REVISION)
    def test_trial_audit_discloses_counts_only_and_never_fixes_scope_silently(self):
        get_user_model().objects.create(username="trial-owner", is_superuser=True)
        call_command("bootstrap_xiaoling_pilot", members=1, stdout=StringIO())
        report = StringIO()
        call_command("check_xiaoling_pilot", stage="before", stdout=report)
        self.assertEqual(json.loads(report.getvalue())["failures"], [])
        self.assertNotIn("pilot-01", report.getvalue())
        self.assertNotIn("PILOT-A", report.getvalue())
        Membership.objects.filter(role="viewer").update(permissions=["purchase"])
        SKU.objects.filter(code="PILOT-A").update(active=False)
        report = StringIO()
        with self.assertRaises(CommandError):
            call_command("check_xiaoling_pilot", stage="during", stdout=report)
        self.assertEqual(json.loads(report.getvalue())["failures"], ["accounts", "catalog", "grants", "knowledge"])
        self.assertEqual(SKU.objects.filter(active=True).count(), 1)
        self.assertTrue(Membership.objects.filter(permissions=["purchase"]).exists())

    @override_settings(XIAOLING_PILOT_REVISION=REVISION, MIDDLEWARE=MIDDLEWARE)
    def test_trial_boundary_and_empty_tenant_bootstrap(self):
        users = get_user_model().objects
        owner = users.create_user(username="trial-owner", is_superuser=True)
        call_command("bootstrap_xiaoling_pilot", members=2, stdout=StringIO())
        self.assertEqual(set(SKU.objects.values_list("code", flat=True)), {"PILOT-A", "PILOT-B"})
        self.assertEqual(Membership.objects.filter(role="viewer", permissions=["view"]).count(), 2)
        self.assertFalse(any(u.has_usable_password() for u in users.exclude(pk=owner.pk)))
        self.assertFalse(SkillGrant.objects.exists())
        with self.assertRaises(CommandError):
            call_command("bootstrap_xiaoling_pilot", members=1)
        self.assertEqual(users.count(), 3)
        client = Client()
        health = client.get("/api/health/", secure=True)
        self.assertEqual(health["X-Xiaoling-Pilot"], REVISION)
        self.assertEqual(health["X-Xiaoling-Mode"], "prompt-only")
        self.assertIn("no-store", health["Cache-Control"])
        self.assertEqual(client.get("/api/xiaoling/skills/").status_code, 401)
        client.force_login(owner)
        self.assertEqual(client.get("/api/products/").status_code, 200)
        self.assertEqual(client.get("/api/xiaoling/skills/").status_code, 200)
        for method, path in (
            ("post", "purchase-orders/"), ("post", "ai-providers/"),
            ("post", "internal-accounts/"), ("delete", "products/"),
            ("get", "integrations/tiktok-shop/callback/"), ("get", "ai-providers/"),
        ):
            response = getattr(client, method)("/api/" + path)
            self.assertEqual(response.status_code, 403)
            self.assertIn("no-store", response["Cache-Control"])
        self.assertEqual(client.get("/admin/").status_code, 403)
        self.assertFalse(PurchaseOrder.objects.exists())
