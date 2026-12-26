"""Run from a release checkout with PyYAML, Django and optionally Compose/Caddy."""
import hashlib
import io
import os
from pathlib import Path
import re
import secrets
import subprocess
import sys
import tarfile
import tempfile
import unittest

import yaml

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import prepare_xiaoling_pilot as package


def execute(root, args, env, expected=0):
    result = subprocess.run(args, cwd=root, env=env, capture_output=True, timeout=60)
    if result.returncode != expected:
        raise AssertionError(f"{Path(args[0]).name} exited {result.returncode}, expected {expected}")
    return result.stderr.decode("utf-8", "replace")


class BundleTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.revision, cls.blob, cls.count = package.build()
        tmp = tempfile.TemporaryDirectory(prefix="xl-release-")
        cls.addClassCleanup(tmp.cleanup)
        cls.root = Path(tmp.name)
        with tarfile.open(fileobj=io.BytesIO(cls.blob)) as archive:
            archive.extractall(cls.root, filter="data")
        cls.compose = yaml.safe_load((cls.root / "compose.yaml").read_bytes())
        cls.env = {k: v for k, v in os.environ.items() if k.upper().startswith(("SYSTEMROOT", "PATH", "HOME",
                   "USERPROFILE", "APPDATA", "TEMP", "TMP", "PYTHON", "WINDIR", "LOCALAPPDATA"))}
        cls.env.update(PYTHONDONTWRITEBYTECODE="1", PYTHONUTF8="1")

    def test_exact_files_and_revision(self):
        self.assertEqual(package.build()[1], self.blob)
        files = {p.relative_to(self.root).as_posix() for p in self.root.rglob("*") if p.is_file()}
        self.assertIn("backend/apps/erp/xiaoling/migrations/0009_run_assessment.py", files)
        self.assertEqual(len(files), self.count)
        self.assertEqual((self.root / "backend/xiaoling-pilot.rev").read_text().strip(), self.revision)
        self.assertEqual((self.root / "monitoring-targets.json").read_text().strip(), "[]")
        self.assertFalse(any(".env" in p or p.endswith((".sqlite3", ".pem", ".key", ".dump"))
                             or "/test" in p or "media/" in p or "staticfiles/" in p for p in files))
        for row in (self.root / "SHA256SUMS").read_text().splitlines():
            digest, name = row.split("  ")
            files.remove(name)
            self.assertEqual(hashlib.sha256((self.root / name).read_bytes()).hexdigest(), digest)
        self.assertEqual(files, {"SHA256SUMS"})

    def test_isolation_and_explicit_migration(self):
        self.assertEqual(self.compose["name"], "dongbo-xiaoling-pilot")
        self.assertTrue(self.compose["networks"]["erp"]["internal"])
        services = self.compose["services"]
        for name in ("db", "api"):
            self.assertNotIn("ports", services[name])
            self.assertEqual(services[name]["networks"], ["erp"])
        self.assertEqual(services["api"]["entrypoint"], [])
        self.assertEqual(services["api"]["command"][0], "gunicorn")
        self.assertEqual(services["caddy"]["networks"], ["erp", "edge"])
        self.assertTrue(all(p.startswith("${XL_PILOT_BIND_IP:") for p in services["caddy"]["ports"]))
        self.assertFalse(any(self.compose["volumes"].values()))
        base = yaml.safe_load(package.git("show", self.revision + ":docker-compose.yml"))
        base["services"]["api"]["volumes"].append("/host:/app")
        with self.assertRaises(ValueError):
            package.trial_compose(yaml.safe_dump(base))

    def test_django_deploy_and_fail_closed(self):
        env = dict(self.env, **self.compose["services"]["api"]["environment"])
        env.update(DJANGO_SECRET_KEY=secrets.token_urlsafe(64), DJANGO_ALLOWED_HOSTS="pilot.invalid",
                   DJANGO_CACHE_LOCATION=str(self.root / "test-cache"),
                   DJANGO_CSRF_TRUSTED_ORIGINS="https://pilot.invalid", DJANGO_SECURE_HSTS_SECONDS="300")
        env.pop("PGPASSWORD")
        args = [sys.executable, "backend/manage.py", "check", "--deploy", "--fail-level", "WARNING"]
        report = execute(self.root, args, env, expected=1)
        self.assertEqual(set(re.findall(r"security\.W\d+", report)), {"security.W005", "security.W021"})
        self.assertIn("2 issues", report)
        for change in ({"DJANGO_ALLOWED_HOSTS": "*"}, {"DJANGO_DEBUG": "true"},
                       {"XIAOLING_PILOT": "0"}, {"DATABASE_URL": "sqlite:///:memory:"}):
            report = execute(self.root, args, dict(env, **change), expected=1)
            self.assertIn("ImproperlyConfigured", report)

    @unittest.skipUnless(os.getenv("XL_COMPOSE"), "set XL_COMPOSE to a Docker Compose v2 executable")
    def test_compose_config_only(self):
        args = [os.environ["XL_COMPOSE"], "-p", package.PROJECT, "-f", "compose.yaml", "config", "--quiet"]
        env = dict(self.env, XL_PILOT_HOST="pilot.invalid", XL_PILOT_BIND_IP="127.0.0.1",
                   XL_PILOT_HSTS_SECONDS="300", XL_PILOT_DJANGO_SECRET=secrets.token_urlsafe(64),
                   XL_PILOT_DB_PASSWORD=secrets.token_urlsafe(32))
        execute(self.root, args, env)
        env.pop("XL_PILOT_HOST")
        execute(self.root, args, env, expected=1)

    @unittest.skipUnless(os.getenv("XL_CADDY"), "set XL_CADDY to Caddy 2.10")
    def test_caddy_config_only(self):
        args = [os.environ["XL_CADDY"], "adapt", "--adapter", "caddyfile",
                "--config", "deploy/Caddyfile", "--validate"]
        env = dict(self.env, APP_SITE_ADDRESS="pilot.invalid",
                   DJANGO_SECURE_HSTS_SECONDS="300", DJANGO_SECURE_HSTS_SCOPE="host")
        execute(self.root, args, env)


if __name__ == "__main__":
    unittest.main()
