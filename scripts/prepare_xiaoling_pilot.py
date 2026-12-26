"""Build a deterministic, standalone trial bundle from Git HEAD. Does not deploy."""
import argparse
import gzip
import hashlib
import io
import re
import subprocess
import tarfile
from pathlib import Path, PurePosixPath

import yaml


ROOT = Path(__file__).resolve().parents[1]
PROJECT = "dongbo-xiaoling-pilot"
ECS_PROJECT = "dongbo-xiaoling-ecs"
ECS_FILES = {"deploy/xiaoling_ecs.py", "deploy/xiaoling-ecs.nginx.example"}
STATIC = {
    "index.html", "styles.css", "app.js", "team.js", "xiaoling.js", "xiaoling-pilot.js",
    "xiaoling-imports.js", "xiaoling.css", "assets/dongbo-erp-mark.png",
}
FIXED = STATIC | {
    "backend/Dockerfile", "backend/entrypoint.sh", "backend/.dockerignore", "backend/requirements.txt",
    "deploy/Caddyfile", "scripts/check-xiaoling-site.mjs", "docker-compose.yml",
} | {f"tests/fixtures/xiaoling-3d/{name}.csv" for name in (
    "copywriting", "creator-ops", "short-video", "video-prompt",
)}


def git(*args):
    return subprocess.check_output(["git", *args], cwd=ROOT)


def backend_source(path):
    return (bool(re.fullmatch(r"backend/(?:(?:apps|config)/(?:[\w]+/)*[\w]+|manage)\.py", path))
            and "tests" not in PurePosixPath(path).parts
            and not PurePosixPath(path).name.startswith(("test_", "tests.")))


def sources(revision, nginx=False):
    tracked = git("ls-tree", "-r", "-z", "--name-only", revision).decode().split("\0")
    selected = FIXED | {p for p in tracked if backend_source(p)}
    if nginx:
        selected |= ECS_FILES
    raw = git("archive", "--format=tar", revision, "--", *sorted(selected))
    files = {}
    with tarfile.open(fileobj=io.BytesIO(raw)) as archive:
        for item in archive:
            if item.isdir():
                continue
            if not item.isfile() or item.name not in selected:
                raise ValueError("仅打包清单中的普通文件")
            files[item.name] = archive.extractfile(item).read()
    if set(files) != selected or "backend/apps/erp/xiaoling/pilot_site.py" not in files:
        raise ValueError("提交缺少试点代码或发布文件")
    return files


def trial_compose(source):
    # Retain the ERP image, health dependencies, Gunicorn arguments, read-only web
    # mounts and named volumes. Never inherit the original environment or ports.
    base = yaml.safe_load(source)
    services = base["services"]
    if set(services) != {"db", "api", "caddy"} or any(base["volumes"].values()):
        raise ValueError("请先复核上游服务和存储卷变化")
    for service in services.values():
        if set(service) - {"image", "build", "command", "restart", "environment", "ports", "volumes",
                           "depends_on", "healthcheck", "networks"}:
            raise ValueError("请先复核新增的服务配置")
        service["restart"] = "no"
        service.pop("ports", None)
    db, api, web = [services[key] for key in ("db", "api", "caddy")]
    host = "${XL_PILOT_HOST:?required}"
    bind = "${XL_PILOT_BIND_IP:?required}"
    db_secret = "${XL_PILOT_DB_PASSWORD:?required}"
    hsts = {"DJANGO_SECURE_HSTS_SECONDS": "${XL_PILOT_HSTS_SECONDS:?required}",
            "DJANGO_SECURE_HSTS_SCOPE": "host"}
    db["environment"] = {"POSTGRES_DB": "xl_pilot", "POSTGRES_USER": "xl_pilot", "POSTGRES_PASSWORD": db_secret}
    # libpq reads the password separately, without embedding it in a URL.
    api["environment"] = {
        "XIAOLING_PILOT": "1", "DJANGO_DEBUG": "false", "DJANGO_ALLOWED_HOSTS": host,
        "DJANGO_SECRET_KEY": "${XL_PILOT_DJANGO_SECRET:?required}",
        "DATABASE_URL": "postgresql://xl_pilot@db:5432/xl_pilot", "PGPASSWORD": db_secret,
        "DJANGO_SECURE_SSL_REDIRECT": "true", "DJANGO_CSRF_COOKIE_SECURE": "true",
        "DJANGO_SESSION_COOKIE_SECURE": "true", "DJANGO_CSRF_TRUSTED_ORIGINS": "https://" + host,
        "INTERNAL_ORGANIZATION_NAME": "小灵隔离试点", "INTERNAL_ORGANIZATION_SLUG": "xiaoling-pilot",
        **hsts,
    }
    # Run migrations explicitly, after the operator has reviewed the plan.
    api["entrypoint"] = []
    api["command"] = ["2" if arg.startswith("${GUNICORN_WORKERS") else
                      "150" if arg.startswith("${GUNICORN_TIMEOUT") else arg for arg in api["command"]]
    api["healthcheck"]["test"] = [
        "CMD", "python", "-c",
        "import os,sys,urllib.request; r=urllib.request.Request('http://127.0.0.1:8000/api/health/', "
        "headers={'Host':os.environ['DJANGO_ALLOWED_HOSTS'],'X-Forwarded-Proto':'https'}); "
        "sys.exit(urllib.request.urlopen(r,timeout=3).headers.get('X-Xiaoling-Mode')!='prompt-only')",
    ]
    web["environment"] = {"APP_SITE_ADDRESS": host, **hsts}
    web["ports"] = [bind + ":80:80", bind + ":443:443", bind + ":443:443/udp"]
    web["networks"] = ["erp", "edge"]
    expected_mounts = {"./" + path + ":/srv/www/" + path + ":ro" for path in STATIC | {"monitoring-targets.json"}}
    for name, svc in services.items():
        if name != "caddy" and svc["networks"] != ["erp"]:
            raise ValueError("试点后端只能加入内部网络")
        for mount in svc["volumes"]:
            if (mount.split(":")[0] not in base["volumes"] and mount not in expected_mounts
                    and mount != "./deploy/Caddyfile:/etc/caddy/Caddyfile:ro"):
                raise ValueError("拒绝未审核的宿主机挂载")
    if not expected_mounts.issubset(web["volumes"]):
        raise ValueError("请复核静态资源清单")
    config = {"name": PROJECT, "services": services, "volumes": base["volumes"],
              "networks": {"erp": {"driver": "bridge", "internal": True}, "edge": {"driver": "bridge"}}}
    return yaml.safe_dump(config, allow_unicode=True, sort_keys=False, width=1000).encode()


def behind_nginx(files, revision):
    """Dedicated project and private Unix upstream. No TCP/UDP ports on the host."""
    config = yaml.safe_load(files["compose.yaml"])
    config["name"] = ECS_PROJECT
    del config["networks"]["edge"]
    services = config["services"]
    db, api, web = [services[k] for k in ("db", "api", "caddy")]
    del web["ports"]
    web["networks"] = ["erp"]
    web["volumes"].append({
        "type": "bind", "source": "/run/dongbo-xiaoling-ecs", "target": "/run/pilot",
        "bind": {"create_host_path": False},
    })
    db["command"] = ["postgres", "-c", "shared_buffers=64MB", "-c", "max_connections=25",
                     "-c", "work_mem=2MB", "-c", "maintenance_work_mem=32MB"]
    api["command"][api["command"].index("--workers") + 1] = "1"
    api["command"] += ["--threads", "2"]
    api["image"] = f"{ECS_PROJECT}-api:{revision}"
    api["pull_policy"] = "never"
    for name, memory, cpu in (("api", "512m", 0.55), ("db", "320m", 0.35), ("caddy", "128m", 0.10)):
        service = services[name]
        service.update(mem_limit=memory, memswap_limit=memory, cpus=cpu, pids_limit=128,
                       labels={"com.dongbo.pilot.revision": revision,
                               "com.dongbo.pilot.host": api["environment"]["DJANGO_ALLOWED_HOSTS"]},
                       logging={"driver": "local", "options": {"max-size": "5m", "max-file": "2"}})
    files["compose.yaml"] = yaml.safe_dump(config, allow_unicode=True, sort_keys=False, width=1000).encode()
    # Only the approved host Nginx and operator can access this socket. The outer
    # HTTPS vhost sets the scheme and HSTS. Never trust a browser-supplied scheme.
    proxy = files["deploy/Caddyfile"].decode()
    replacements = {
        "{$APP_SITE_ADDRESS:http://localhost} {": (
            "http://{$APP_SITE_ADDRESS} {\n"
            "  bind unix//run/pilot/edge.sock|0660\n"
            "  @insecure not header X-Forwarded-Proto https\n"
            "  handle @insecure {\n    respond 403\n  }"
        ),
        "# This edge terminates TLS. Also set the scheme for local socket listeners.": (
            "# Dedicated Unix listener behind the HTTPS-only Nginx location."
        ),
        "header_up X-Forwarded-Proto {scheme}": "header_up X-Forwarded-Proto https",
    }
    for original, replacement in replacements.items():
        if proxy.count(original) != 1:
            raise ValueError("Caddy 原始配置已变化，请复核后再打包")
        proxy = proxy.replace(original, replacement)
    files["deploy/Caddyfile"] = proxy.encode()
    files["pilot.py"] = files.pop("deploy/xiaoling_ecs.py")


def build(nginx=False):
    revision = git("rev-parse", "--verify", "HEAD^{commit}").decode().strip()
    if git("show", revision + ":scripts/prepare_xiaoling_pilot.py") != Path(__file__).read_bytes().replace(b"\r\n", b"\n"):
        raise ValueError("请先切换到包含当前打包脚本的发布提交")
    files = sources(revision, nginx)
    files["compose.yaml"] = trial_compose(files.pop("docker-compose.yml"))
    files["backend/xiaoling-pilot.rev"] = (revision + "\n").encode()
    # Do not ship the ERP's configured monitoring targets in the pilot.
    files["monitoring-targets.json"] = b"[]\n"
    if nginx:
        behind_nginx(files, revision)
    files["SHA256SUMS"] = "".join(
        f"{hashlib.sha256(data).hexdigest()}  {name}\n" for name, data in sorted(files.items())
    ).encode()
    buffer = io.BytesIO()
    with gzip.GzipFile(fileobj=buffer, mode="wb", mtime=0) as zipped:
        with tarfile.open(fileobj=zipped, mode="w") as archive:
            for name, data in sorted(files.items()):
                entry = tarfile.TarInfo(name)
                entry.mode = 0o755 if name == "backend/entrypoint.sh" else 0o644
                entry.size = len(data)
                archive.addfile(entry, io.BytesIO(data))
    return revision, buffer.getvalue(), len(files)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--nginx", action="store_true", help="build a socket-only trial for an existing Nginx host")
    parser.add_argument("--output", type=Path, help="write a new .tgz or .tar.gz file, never overwrite")
    args = parser.parse_args()
    revision, blob, count = build(nginx=args.nginx)
    if args.output:
        if not args.output.name.endswith((".tgz", ".tar.gz")):
            parser.error("--output must end in .tgz or .tar.gz")
        with args.output.open("xb") as destination:
            destination.write(blob)
    print("Revision", revision, "files", count, "SHA256", hashlib.sha256(blob).hexdigest())
    print("Bundle written" if args.output else "Dry run only")
