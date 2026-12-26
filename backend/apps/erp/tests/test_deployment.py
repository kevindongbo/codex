"""Deployment policy and proxy behavior, using only Django's local test client."""
import os
from runpy import run_module
from unittest.mock import patch

from django.core.exceptions import ImproperlyConfigured
from django.test import Client, TestCase, override_settings


def policy(seconds=None, scope=None):
    with patch.dict(os.environ):
        for suffix, value in (("SECONDS", seconds), ("SCOPE", scope)):
            name = "DJANGO_SECURE_HSTS_" + suffix
            if value is None:
                os.environ.pop(name, None)
            else:
                os.environ[name] = value
        config = run_module("config.settings")
    return {key: value for key, value in config.items() if key.startswith("SECURE_HSTS_")}


class DeploymentTests(TestCase):
    def test_http_development_stays_opt_in(self):
        with override_settings(**policy(), SECURE_SSL_REDIRECT=False):
            for secure in (False, True):
                response = self.client.get("/api/health/", secure=secure)
                self.assertEqual(response.status_code, 200)
                self.assertNotIn("Strict-Transport-Security", response)

    def test_hsts_scope_is_explicit_and_only_served_over_https(self):
        for seconds, scope, suffix in (
            ("300", None, ""), ("600", "subdomains", "; includeSubDomains"),
            ("31536000", "preload", "; includeSubDomains; preload"),
        ):
            with self.subTest(scope=scope), override_settings(**policy(seconds, scope), SECURE_SSL_REDIRECT=True):
                # SecurityMiddleware reads the settings at initialization.
                client = Client()
                response = client.get("/api/health/")
                self.assertEqual(response.status_code, 301)
                self.assertEqual(response["Location"], "https://testserver/api/health/")
                self.assertNotIn("Strict-Transport-Security", response)
                secure = client.get("/api/health/", HTTP_X_FORWARDED_PROTO="https")
                self.assertEqual(secure.json(), {"status": "ok", "database": "ok"})
                self.assertEqual(secure["Strict-Transport-Security"], "max-age=" + seconds + suffix)
                self.assertEqual(secure["X-Content-Type-Options"], "nosniff")
                self.assertEqual(secure["X-Frame-Options"], "DENY")
                self.assertEqual(secure["Referrer-Policy"], "same-origin")

    def test_invalid_or_ambiguous_policies_fail_startup(self):
        for value, scope in (("-1", None), ("12.5", None), ("00", None), ("300", "all"),
                             ("300", "preload"), ("1; preload", None), ("1000000000", None)):
            with self.subTest(seconds=value, scope=scope), self.assertRaises(ImproperlyConfigured):
                policy(value, scope)
