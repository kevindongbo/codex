"""Run from the repo root with PostgreSQL 16 on PATH. --full includes every ERP test."""
import argparse
import os
import pathlib
import secrets
import subprocess
import sys
import tempfile
import time
from contextlib import contextmanager


@contextmanager
def cluster():
    # A unique local socket directory avoids network listeners and port conflicts.
    with tempfile.TemporaryDirectory(prefix="xl-pg-") as temp:
        root = pathlib.Path(temp).resolve()
        if "," in root.as_posix() or len(root.as_posix().encode()) > 84:
            raise RuntimeError("Set a short temporary directory for the database socket")
        env = {k: v for k, v in os.environ.items() if not k.upper().startswith("PG")}
        flags = {"creationflags": subprocess.DETACHED_PROCESS} if os.name == "nt" else {"start_new_session": True}

        def tool(*args, stdin=None):
            result = subprocess.run(args, env=env, cwd=root, input=stdin, capture_output=True, timeout=120, **flags)
            if result.returncode:
                message = result.stderr.decode("utf-8", "replace").replace(transient, "[redacted]")
                raise RuntimeError(args[0] + " failed: " + message[-700:])

        transient = secrets.token_hex(24)
        tool("initdb", "-D", "data", "-U", "pilot", "-E", "UTF8", "--locale=C",
             "-A", "scram-sha-256", "-W", stdin=((transient + "\n") * 2).encode())
        with (root / "postgres.log").open("wb") as log:
            proc = subprocess.Popen(
                ["postgres", "-D", "data", "-c", "listen_addresses=", "-k", root.as_posix(), "-p", "5432"],
                env=env, cwd=root, stdout=log, stderr=subprocess.STDOUT, **flags,
            )
            try:
                pid = root / "data" / "postmaster.pid"
                for _ in range(300):
                    if proc.poll() is not None:
                        raise RuntimeError("Isolated PostgreSQL failed to start")
                    if pid.exists() and "ready" in pid.read_text(encoding="utf8"):
                        break
                    time.sleep(.1)
                else:
                    raise RuntimeError("Isolated database startup timed out")
                env.update(PGUSER="pilot", PGPASSWORD=transient, PGHOST=root.as_posix(), PGPORT="5432")
                tool("createdb", "xl_pilot")
                yield root, env, tool
            finally:
                if proc.poll() is None:
                    tool("pg_ctl", "-D", "data", "-m", "fast", "-w", "stop")
                    proc.wait(timeout=30)


def setup(env):
    sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1] / "backend"))
    os.environ.update(DJANGO_SETTINGS_MODULE="config.settings", DJANGO_DEBUG="1",
                      DJANGO_ALLOWED_HOSTS="testserver", DATABASE_URL="sqlite:///:memory:")
    import django
    from django.conf import settings
    settings.DATABASES["default"] = {
        "ENGINE": "django.db.backends.postgresql", "HOST": env["PGHOST"], "PORT": env["PGPORT"],
        "NAME": "xl_pilot", "USER": env["PGUSER"], "PASSWORD": env["PGPASSWORD"],
        "OPTIONS": {"connect_timeout": 5},
    }
    django.setup()
    from django.db import connection
    with connection.cursor() as cur:
        cur.execute("SELECT current_database(), inet_server_addr(), current_setting('server_version')")
        name, address, version = cur.fetchone()
    if name != "xl_pilot" or address is not None or connection.vendor != "postgresql":
        raise RuntimeError("Expected an isolated local-socket cluster")
    print("Local PostgreSQL", version, flush=True)


def check_pilot_files(request, publish, product, skus):
    """Import the team's actual synthetic CSV pack, never a workstation directory."""
    folder = pathlib.Path(__file__).resolve().parent / "fixtures" / "xiaoling-3d"
    questions = {
        "copywriting": [("Ada zip?", "拉链描述"), ("Warna apa?", "颜色表述"), ("保修几年", None)],
        "short-video": [("镜前翻面怎么拍", "镜前翻面"), ("桌面收纳怎么拍", "桌面收纳"), ("车内对白", None)],
        "creator-ops": [("Berapa komisen?", "佣金核对"), ("Nak sampel", "样品申请"), ("Bila live?", None)],
        "video-prompt": [("No subtitles", "字幕限制"), ("卡扣反面", "卡扣反面"), ("灯光色温", None)],
    }
    for code, pairs in questions.items():
        file = folder / f"{code}.csv"
        data = {"files": [{"name": file.name, "content": file.read_text(encoding="utf-8")}],
                "sku_id": str(skus[0].pk)}
        path = publish(code, data)
        duplicate = request(f"skills/{code}/imports/", data, status=201)
        assert len(duplicate["rows"]) == duplicate["counts"]["duplicate"] == 2
        request("imports/" + duplicate["id"] + "/", {}, "delete", 204)

        def titles(question, sku):
            matches = request(f"skills/{code}/search/", {
                "sku_id": str(sku.pk), "product_id": str(product.pk), "input": question,
            })
            return [row["title"] for row in matches["results"]]

        for question, expected in pairs:
            assert titles(question, skus[0]) == ([expected] if expected else []), (code, question)
            assert not titles(question, skus[1]), (code, "sibling", question)
        batch = request(path, method="get")
        request(path + "withdraw/", {"confirmation": batch["confirmation"]})
        assert all(not titles(question, skus[0]) for question, _ in pairs)
    print("PASS 4 pilot CSVs, 8 duplicate rows, 12 expected sets, 12 sibling controls and 12 after withdrawal")


def rehearse(folder, tool):
    """Seed four synthetic libraries, restore a full archive to a second DB and compare."""
    from statistics import median

    from django.apps import apps
    from django.contrib.auth import get_user_model
    from django.core.management import call_command
    from django.db import connection
    from rest_framework.test import APIClient

    from apps.erp.models import AIInvocationLog, Membership, Product, PurchaseOrder, SKU, StockLedger
    from apps.erp.permissions import ensure_internal_organization
    from apps.erp.xiaoling.models import KnowledgeItem, RunAssessment, SkillRun

    assert connection.settings_dict["NAME"] == "xl_pilot"
    call_command("migrate", interactive=False, verbosity=0)
    call_command("migrate", check_unapplied=True, interactive=False, verbosity=0)
    health = APIClient().get("/api/health/")
    assert health.status_code == 200 and health.json() == {"status": "ok", "database": "ok"}
    print("PASS isolated migrations and /api/health/ with PostgreSQL", flush=True)
    owner = get_user_model().objects.create(username="pilot-owner", is_superuser=True)
    member = get_user_model().objects.create(username="pilot-member")
    org = ensure_internal_organization(owner)
    membership = Membership.objects.create(user=member, organization=org, role="manager")
    product = Product.objects.create(organization=org, name="演练帆布包", status="active")
    skus = [SKU.objects.create(organization=org, product=product, code=c) for c in ("PILOT-A", "PILOT-B")]
    writers, readers = APIClient(), APIClient()
    writers.force_authenticate(user=owner)
    readers.force_authenticate(user=member)

    def request(path, data=None, method="post", status=200, client=writers):
        result = getattr(client, method)("/api/xiaoling/" + path, data=data, format="json")
        assert result.status_code == status, (method, path, result.status_code)
        return result.json() if status != 204 else None

    def publish(code, data):
        plan = request(f"skills/{code}/imports/", data, status=201)
        assert len(plan["rows"]) == plan["counts"]["new"]
        path = f"imports/{plan['id']}/"
        selected = [row["index"] for row in plan["rows"]]
        batch = request(path + "confirm/", dict(data, selected=selected))
        assert batch["counts"]["draft"] == len(selected)
        final = request(path + "publish/", {"confirmation": batch["confirmation"]})
        assert final["counts"]["published"] == len(selected)
        return path

    cases = [
        ("copywriting", "product_title", "通勤包标题", {}, "文案样例"),
        ("short-video", "script", "雨天开场", {"duration_seconds": 15, "scene": "公交站"}, "脚本样例"),
        ("creator-ops", "creator_reply", "合作邀约", {"stage": "invite"}, "达人样例"),
        ("video-prompt", "shot_prompts", "01 | 0-15 | 肩带展示",
         {"duration_seconds": 15, "constraints": "全程同一款包"}, "提示词样例"),
    ]
    saved = []
    for code, task, question, options, label in cases:
        request("skills/", {"code": code}, status=201)
        request(f"skills/{code}/grants/", {"level": "use", "version": 1,
                                         "member_id": str(membership.pk)}, method="put")
        sample = {"input": question, "sku_id": str(skus[0].pk), "product_id": str(product.pk)}
        query = f"skills/{code}/search/"
        check = f"skills/{code}/pilot-check/"
        scope = {"members": [str(membership.pk)], "sku_ids": [str(skus[0].pk)], "mode": "prompt"}
        assert request(check, scope)["state"] == "blocked"
        assert not request(query, sample)["results"]
        evidence = question.split("|")[-1].strip()
        data = {"files": [{"name": "演练.md", "content": f"# {evidence}\n{label}"}], "sku_id": str(skus[0].pk)}
        path = publish(code, data)
        assert request(check, scope)["state"] == "ready"
        assert request(check, dict(scope, mode="chat"))["state"] == "blocked"
        assert request(check, dict(scope, sku_ids=[str(skus[1].pk)]))["state"] == "blocked"
        assert not request(query, dict(sample, sku_id=str(skus[1].pk)))["results"]
        hits = request(query, sample)["results"]
        assert [hit["body"] for hit in hits] == [label]
        run = request("runs/", dict(sample, mode="prompt", task=task, options=options,
                                    skill=code, request_id=code), client=readers, status=201)
        assert [hit["item_id"] for hit in run["citations"]] == [hits[0]["item_id"]]
        assert all((marker in run["prompt"]) == (marker == label) for *_, marker in cases)
        record = f"runs/{run['id']}/"
        request(record + "assessment/", {"version": 0, "hit": True}, method="put", client=readers)
        request(record, method="get", status=404)
        saved.append((record, path, query, sample, label))

        # A separate, unscoped check must rank the right text even without an exact SKU.
        publish(code, {"files": [{"name": "词义.md", "content":
                f"# {evidence}\n{label}关键词\n\n# 无关事项\n仓库盘点"}]})
        ranked = request(query, {"input": evidence})["results"]
        assert request(check, dict(scope, sku_ids=[str(skus[1].pk)]))["state"] == "review"
        assert [r["body"] for r in ranked] == [label + "关键词"]
        assert not request(query, {"input": "完全陌生问题"})["results"]
    print("PASS 4 roles, 2 SKUs: read-only preflight, 4/4 scoped citations, 4/4 general and 4/4 no-match controls", flush=True)

    # Build a realistic library through the API rather than bypassing import rules.
    for group in range(5):
        data = {"files": [{"name": f"sample-{group}.txt",
                           "content": "\n\n".join(f"演练资料 batch{group} row{n}" for n in range(200))}]}
        publish("copywriting", data)
    assert KnowledgeItem.objects.filter(library__skill__agent__code="copywriting").count() == 1003
    timings, previews = [], []
    for _ in range(5):
        start = time.perf_counter()
        hits = request(saved[0][2], saved[0][3])["results"]
        timings.append((time.perf_counter() - start) * 1000)
        assert hits[0]["body"] == saved[0][4]
        start = time.perf_counter()
        plan = request("skills/copywriting/imports/", data, status=201)
        previews.append((time.perf_counter() - start) * 1000)
        assert plan["counts"]["duplicate"] == 200
        request("imports/" + plan["id"] + "/", {}, "delete", 204)
    print(f"PASS 1003 items, 5 local samples: median search {median(timings):.1f} ms, "
          f"200-row duplicate preview {median(previews):.1f} ms", flush=True)

    def snapshot():
        # Only in-memory comparisons. No serialized content, credentials or user dump in logs.
        models = [*apps.get_app_config("xiaoling").get_models(), Membership, Product, SKU,
                  PurchaseOrder, StockLedger, AIInvocationLog]
        return {m._meta.label: list(m.objects.order_by("pk").values_list()) for m in models}

    assert not (AIInvocationLog.objects.exists() or PurchaseOrder.objects.exists() or StockLedger.objects.exists())
    before = snapshot()
    connection.close()
    tool("pg_dump", "-Fc", "--no-owner", "-d", "xl_pilot", "-f", "pilot.dump")
    tool("createdb", "xl_restored")
    tool("pg_restore", "--exit-on-error", "--single-transaction", "--no-owner", "-d", "xl_restored", "pilot.dump")
    connection.settings_dict["NAME"] = "xl_restored"
    with connection.cursor() as cur:
        cur.execute("SELECT current_database()")
        assert cur.fetchone()[0] == "xl_restored"
    assert snapshot() == before
    print(f"PASS pg_dump -> pg_restore, exact row comparison for {len(before)} tables", flush=True)
    for record, path, query, sample, label in saved:
        assert label in request(record, method="get", client=readers)["prompt"]
        request(query, sample, status=403, client=readers)
        batch = request(path, method="get")
        request(path + "withdraw/", {"confirmation": batch["confirmation"]})
        assert all(hit["body"] != label for hit in request(query, sample)["results"])
        expired = request(record, method="get", client=readers)
        assert expired["status"] == "outdated" and not expired["prompt"]
    assert RunAssessment.objects.count() == 4
    check_pilot_files(request, publish, product, skus)
    assert not (AIInvocationLog.objects.exists() or PurchaseOrder.objects.exists() or StockLedger.objects.exists())
    after = snapshot()
    after.pop(RunAssessment._meta.label)
    call_command("migrate", "xiaoling", "0008", interactive=False, verbosity=0)
    assert RunAssessment._meta.db_table not in connection.introspection.table_names()
    call_command("migrate", "xiaoling", interactive=False, verbosity=0)
    final = snapshot()
    assert not final.pop(RunAssessment._meta.label)
    assert after == final and SkillRun.objects.count() == 4
    print("PASS restored grants, batch withdrawal, invalidation, 0009 -> 0008 -> 0009; only scores removed")


if __name__ == "__main__":
    if not __debug__:
        raise RuntimeError("Assertions are required for the pilot rehearsal")
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--full", action="store_true", help="Run all ERP tests before the restore rehearsal")
    args = parser.parse_args()
    with cluster() as (folder, environment, run):
        if args.full:
            from cryptography.fernet import Fernet
            # Only the isolated test process needs integration encryption for the legacy tests.
            os.environ["INTEGRATION_ENCRYPTION_KEY"] = Fernet.generate_key().decode("ascii")
        setup(environment)
        from django.db import connections
        from django.core.management import call_command
        try:
            call_command("test", "apps.erp" if args.full else "apps.erp.xiaoling", interactive=False, verbosity=1)
            rehearse(folder, run)
        finally:
            connections.close_all()
