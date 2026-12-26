"""Regression checks for the existing-Nginx release. Never start Docker or touch a live host."""
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import subprocess
import sys
import tarfile
import tempfile
import unittest
from unittest.mock import patch

import yaml

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import prepare_xiaoling_pilot as package


class ECSTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        revision, data, count = package.build(nginx=True)
        cls.revision = revision
        cls.digest = hashlib.sha256(data).hexdigest()
        directory = tempfile.TemporaryDirectory(prefix="xl-ecs-")
        cls.addClassCleanup(directory.cleanup)
        cls.root = Path(directory.name)
        with tarfile.open(fileobj=io.BytesIO(data)) as archive:
            archive.extractall(cls.root, filter="data")
        cls.cfg = yaml.safe_load((cls.root / "compose.yaml").read_bytes())
        spec = importlib.util.spec_from_file_location("ecs_ops", cls.root / "pilot.py")
        cls.ops = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(cls.ops)

    def test_private_network_and_limits(self):
        self.assertEqual(self.digest, hashlib.sha256(package.build(nginx=True)[1]).hexdigest())
        self.assertEqual(self.ops.verify_bundle(), self.revision)
        self.assertEqual(self.cfg["name"], self.ops.PROJECT)
        self.assertNotEqual(self.cfg["name"], package.PROJECT)
        self.assertEqual(self.cfg["networks"], {"erp": {"driver": "bridge", "internal": True}})
        services = self.cfg["services"]
        for service in services.values():
            self.assertNotIn("ports", service)
            self.assertEqual(service["networks"], ["erp"])
            self.assertEqual(service["mem_limit"], service["memswap_limit"])
            self.assertEqual(service["labels"]["com.dongbo.pilot.revision"], self.revision)
        self.assertEqual(sum(int(s["mem_limit"][:-1]) for s in services.values()), 960)
        self.assertAlmostEqual(sum(s["cpus"] for s in services.values()), 1)
        self.assertEqual(services["api"]["environment"]["XIAOLING_PILOT"], "1")
        self.assertEqual(services["api"]["entrypoint"], [])
        self.assertEqual(services["api"]["pull_policy"], "never")
        self.assertEqual(services["caddy"]["volumes"][-1]["bind"]["create_host_path"], False)
        self.assertNotIn("XL_PILOT_BIND_IP", str(self.cfg))
        self.assertFalse(any(self.cfg["volumes"].values()))
        template = (self.root / "deploy/xiaoling-ecs.nginx.example").read_text()
        self.assertIn("deny all;", template)
        self.assertIn("proxy_pass http://unix:/run/dongbo-xiaoling-ecs/edge.sock;", template)
        self.assertIn("proxy_set_header X-Forwarded-Proto https;", template)

    def test_preflight_checks_only_and_fails_closed(self):
        calls = []
        def local(cmd, env=None, quiet=False):
            calls.append(cmd)
            if cmd[:2] == ["ps", "-C"]:
                return "0\n33\n33"
            if cmd[:4] == self.ops.DOCKER + ["info"]:
                return str(self.root) + "\ntrue true true\n[]"
            return ""
        with (patch.object(self.ops, "run", side_effect=local),
              patch.object(self.ops, "RUNTIME", self.root / "unused"),
              patch.object(Path, "read_text", return_value="MemAvailable: 2300000 kB")):
            self.assertEqual(self.ops.check_new(), 33)
            self.assertEqual(calls[-1], self.ops.COMPOSE + ["config", "--quiet"])
            self.assertFalse({"start", "stop", "reload", "build", "up", "pull"} & {s for c in calls for s in c})
            with patch.object(self.ops, "RUNTIME", self.root):
                with self.assertRaises(SystemExit):
                    self.ops.check_new()
        with patch.object(self.ops, "run", return_value="other db"):
            with self.assertRaises(SystemExit):
                self.ops.check_project(self.revision)
        with patch.dict(os.environ, {}, clear=True):
            with self.assertRaises(SystemExit):
                self.ops.variables(True)
        bad = self.root / "backend" / "untracked"
        bad.touch()
        try:
            with self.assertRaises(SystemExit):
                self.ops.verify_bundle()
        finally:
            bad.unlink()

    def test_stop_is_scoped_and_init_refuses_non_empty_database(self):
        ops = self.ops
        calls = []
        def command(cmd, env=None, quiet=False):
            calls.append(cmd)
            if "shell" in cmd:
                raise subprocess.CalledProcessError(1, cmd)
        with (patch.object(sys, "platform", "linux"), patch.object(os, "geteuid", return_value=0, create=True),
              patch.object(ops, "run", side_effect=command), patch.object(ops, "check_project"),
              patch.object(ops, "variables", return_value={ops.SITE: "trial.invalid"}),
              patch.object(sys, "argv", ["pilot.py", "stop"])):
            ops.main()
            self.assertEqual(calls, [ops.COMPOSE + ["stop"]])
            with patch.object(sys, "argv", ["pilot.py", "init", "--members", "1"]):
                with self.assertRaises(subprocess.CalledProcessError):
                    ops.main()
            self.assertEqual(len(calls), 2)
            self.assertIn("shell", calls[-1])
            self.assertNotIn("migrate", calls[-1])

    @unittest.skipUnless(os.getenv("XL_COMPOSE"), "point XL_COMPOSE at a standalone Compose binary")
    def test_actual_compose_render(self):
        env = dict(os.environ, **{k: v for k, v in self.ops.variables(False).items() if k.startswith("XL_")})
        args = [os.environ["XL_COMPOSE"], "-p", self.ops.PROJECT, "-f", "compose.yaml", "config", "--format", "json"]
        result = subprocess.run(args, cwd=self.root, env=env, capture_output=True, timeout=30)
        self.assertEqual(result.returncode, 0)
        cfg = json.loads(result.stdout)
        self.assertTrue(cfg["networks"]["erp"]["internal"])
        for service in cfg["services"].values():
            self.assertFalse(service.get("ports"))
            self.assertEqual(service["mem_limit"], service["memswap_limit"])
        for item in cfg["volumes"].values():
            self.assertTrue(item["name"].startswith(self.ops.PROJECT + "_"))

    @unittest.skipUnless(os.getenv("XL_CADDY"), "set XL_CADDY")
    def test_actual_caddy_unix_listener(self):
        env = dict(os.environ, APP_SITE_ADDRESS="pilot.invalid", DJANGO_SECURE_HSTS_SCOPE="host",
                   DJANGO_SECURE_HSTS_SECONDS="300")
        result = subprocess.run([env["XL_CADDY"], "adapt", "--adapter", "caddyfile", "--config",
                                 "deploy/Caddyfile", "--validate"], cwd=self.root, env=env,
                                capture_output=True, timeout=30)
        self.assertEqual(result.returncode, 0)
        servers = json.loads(result.stdout)["apps"]["http"]["servers"]
        self.assertEqual([s["listen"] for s in servers.values()], [["unix//run/pilot/edge.sock|0660"]])
        self.assertIn('"X-Forwarded-Proto": ["https"]', json.dumps(servers))
        # An ungrouped respond directive sorts after handle and lets the
        # static fallback run first. The protocol guard must be the first handle.
        routes = next(iter(servers.values()))["routes"][0]["handle"][0]["routes"]
        first = next(route for route in routes if "group" in route)
        self.assertEqual(first["match"], [{"not": [{"header": {"X-Forwarded-Proto": ["https"]}}]}])
        self.assertIn("403", json.dumps(first["handle"]))


if __name__ == "__main__":
    unittest.main()
