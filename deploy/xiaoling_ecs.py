"""Operator commands for the isolated Nginx pilot. No implicit deployment or Nginx changes."""
import argparse
import hashlib
import http.client
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import socket
import stat
import subprocess
import sys


ROOT = Path(__file__).resolve().parent
PROJECT = "dongbo-xiaoling-ecs"
RUNTIME = Path("/run") / PROJECT
SOCKET = RUNTIME / "edge.sock"
DOCKER = ["docker", "--host", "unix:///var/run/docker.sock"]
COMPOSE = DOCKER + ["compose", "--env-file", "/dev/null", "-p", PROJECT, "-f", "compose.yaml"]
LABEL = "com.docker.compose.project=" + PROJECT
ENV = {"PATH": "/usr/sbin:/usr/bin:/sbin:/bin:/usr/local/bin", "LANG": "C.UTF-8", "HOME": "/root"}
SITE = "XL_PILOT_HOST"
HSTS = "XL_PILOT_HSTS_SECONDS"
DB = "XL_PILOT_DB_PASSWORD"
DJANGO = "XL_PILOT_DJANGO_SECRET"


def require(condition, message):
    if not condition:
        raise SystemExit("STOP · " + message)


def run(args, env=None, quiet=False):
    result = subprocess.run(args, cwd=ROOT, env=env or ENV, check=True, text=True,
                            capture_output=quiet)
    return result.stdout.strip() if quiet else ""


def verify_bundle():
    lines = (ROOT / "SHA256SUMS").read_text().splitlines()
    expected = {}
    for line in lines:
        digest, name = line.split("  ", 1)
        path = ROOT / name
        require(path.resolve().is_relative_to(ROOT) and not path.is_symlink() and path.is_file(),
                "文件路径异常，请重新解包")
        require(hashlib.sha256(path.read_bytes()).hexdigest() == digest, "包文件校验失败")
        expected[name] = digest
    require({"pilot.py", "compose.yaml", "backend/xiaoling-pilot.rev", "deploy/Caddyfile"} <= expected.keys(),
            "请使用同机试点包")
    # The API build context must never include local secrets or extra code.
    for path in (ROOT / "backend").rglob("*"):
        require(not path.is_symlink() and (path.is_dir() or path.relative_to(ROOT).as_posix() in expected),
                "后端目录存在包外文件，请在干净目录解包")
    revision = (ROOT / "backend/xiaoling-pilot.rev").read_text().strip()
    require(re.fullmatch("[a-f0-9]{40}", revision), "版本号无效")
    print("版本", revision[:12], "·", len(lines), "个文件校验通过", flush=True)
    return revision


def variables(live):
    if not live:
        # Used exclusively to parse the configuration, query status or stop.
        return dict(ENV, **{SITE: "pilot.invalid", HSTS: "0", DB: secrets.token_urlsafe(32),
                            DJANGO: secrets.token_urlsafe(64)})
    values = {key: os.getenv(key, "") for key in (SITE, HSTS, DB, DJANGO)}
    host = values[SITE]
    require(len(host) <= 253 and not host.endswith(".invalid") and
            re.fullmatch(r"(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}", host),
            "仅接受获准的专用小写域名")
    require(values[HSTS] in {"0", "300"}, "须明确指定试点 HSTS 为 0 或 300")
    require(len(values[DJANGO]) >= 50 and values[DB] and values[DB] != values[DJANGO],
            "请通过服务器安全渠道注入两项独立的试点配置，不要发到聊天中")
    return dict(ENV, **values)


def nginx_group():
    run(["systemctl", "is-active", "--quiet", "nginx"])
    groups = {int(g) for g in run(["ps", "-C", "nginx", "-o", "egid="], quiet=True).split() if g != "0"}
    require(len(groups) == 1, "未识别到唯一的非 root Nginx 工作组，请核对宿主机入口")
    return next(iter(groups))


def runtime_directory(gid):
    if not os.path.lexists(RUNTIME):
        RUNTIME.mkdir(mode=0o700, exist_ok=False)
        os.chown(RUNTIME, 0, gid)
        RUNTIME.chmod(0o2750)
    entry = RUNTIME.lstat()
    require(stat.S_ISDIR(entry.st_mode) and entry.st_uid == 0 and entry.st_gid == gid
            and stat.S_IMODE(entry.st_mode) == 0o2750, "试点套接字目录权限或归属不匹配")


def check_new():
    print("检查本机 Nginx、Docker、Compose 与试点资源", flush=True)
    gid = nginx_group()
    info = run(DOCKER + ["info", "--format",
                        "{{.DockerRootDir}}\n{{.MemoryLimit}} {{.CPUCfsQuota}} {{.SwapLimit}}\n{{json .SecurityOptions}}"],
               quiet=True).splitlines()
    require(len(info) == 3 and info[1].lower().split() == ["true"] * 3,
            "无法确认当前 Docker 的内存、CPU 和换页限制")
    require("rootless" not in info[2] and "userns" not in info[2], "需要先复核 Docker 的用户映射")
    free = shutil.disk_usage(info[0]).free // (1024 ** 2)
    available = int(re.search(r"MemAvailable:\s+(\d+)", Path("/proc/meminfo").read_text())[1]) // 1024
    print(f"内存可用 {available} MiB · Docker 磁盘可用 {free} MiB · Nginx 工作组 {gid}")
    if available < 1536 or free < 8192:
        print("注意 · 当前资源余量偏低，建议先核对业务峰值和构建空间")
    for subcommand in (["ps", "-aq"], ["volume", "ls", "-q"], ["network", "ls", "-q"]):
        require(not run(DOCKER + subcommand + ["--filter", "label=" + LABEL], quiet=True),
                "已有同名试点资源，请保留并核对归属，不能重新初始化")
    for kind, suffixes in (("volume", ("postgres_data", "django_media", "django_static", "caddy_data", "caddy_config")),
                           ("network", ("erp",))):
        names = set(run(DOCKER + [kind, "ls", "--format", "{{.Name}}"], quiet=True).splitlines())
        require(not any(PROJECT + "_" + suffix in names for suffix in suffixes), "发现同名卷或网络，请先核实")
    require(not os.path.lexists(RUNTIME), "试点运行目录已存在，先核对原实例")
    run(COMPOSE + ["config", "--quiet"], variables(False))
    print("CHECK OK · 初始检查通过，尚未核验域名、访问控制与业务峰值。", flush=True)
    return gid


def check_project(revision, host=None):
    rows = run(DOCKER + ["ps", "-a", "--filter", "label=" + LABEL, "--format",
                         '{{.Label "com.dongbo.pilot.revision"}} {{.Label "com.docker.compose.service"}}'], quiet=True)
    require(rows and all(row in {revision + " " + svc for svc in ("db", "api", "caddy")}
                         for row in rows.splitlines()), "项目不存在或版本不一致")
    if host:
        # Do not accidentally change a running site's domain.
        require(run(DOCKER + ["ps", "-a", "--filter", "label=" + LABEL, "--filter",
                              "label=com.dongbo.pilot.host=" + host, "--filter",
                              "label=com.docker.compose.service=db", "-q"], quiet=True),
                "没有找到此域名对应的试点数据库")


def local_health(revision, host):
    mode = SOCKET.lstat().st_mode
    require(stat.S_ISSOCK(mode) and stat.S_IMODE(mode) == 0o660 and SOCKET.stat().st_gid == RUNTIME.stat().st_gid,
            "套接字或权限不符合预期")
    for path, expected in (("/api/health/", 200), ("/api/auth/me/", 401), ("/api/xiaoling/skills/", 401)):
        with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as sock:
            sock.settimeout(10)
            sock.connect(str(SOCKET))
            sock.sendall(f"GET {path} HTTP/1.1\r\nHost: {host}\r\nX-Forwarded-Proto: https\r\nConnection: close\r\n\r\n".encode())
            response = http.client.HTTPResponse(sock)
            response.begin()
            require(response.status == expected and "no-store" in response.getheader("Cache-Control", ""),
                    "试点接口状态或缓存限制不正确")
            if expected == 200:
                require(response.getheader("X-Xiaoling-Pilot") == revision and
                        response.getheader("X-Xiaoling-Mode") == "prompt-only" and
                        json.loads(response.read(8192)) == {"status": "ok", "database": "ok"}, "版本、模式或数据库异常")
    print("LOCAL OK · 200 / 401 / 401。仅验证内部链路，外部 HTTPS、设备及团队待验收。")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", nargs="?", default="check", choices=(
        "check", "plan", "init", "start", "status", "stop", "before", "during", "after",
    ))
    parser.add_argument("--members", type=int, choices=(1, 2))
    args = parser.parse_args()
    action = args.action
    require(sys.platform == "linux" and os.geteuid() == 0, "请在已核准的 Linux 主机由运维执行")
    revision = verify_bundle()
    if action == "check":
        check_new()
        return
    env = variables(action not in {"stop", "status"})
    def compose(*parts):
        run(COMPOSE + list(parts), env)
    def manage(*parts):
        compose("run", "--rm", "--no-deps", "api", "python", "manage.py", *parts)
    if action == "plan":
        gid = check_new()
        compose("build", "api")
        compose("pull", "db", "caddy")
        runtime_directory(gid)
        compose("up", "-d", "--wait", "db")
        manage("check")
        manage("migrate", "--plan")
        print("请审核以下部署警告。本步骤不会自动应用迁移。", flush=True)
        manage("check", "--deploy", "--fail-level", "WARNING")
        return
    check_project(revision, env[SITE] if action not in {"stop", "status"} else None)
    if action == "init":
        require(args.members, "首次初始化请给出 --members 1 或 --members 2")
        # Never migrate an already initialized tenant as part of first-time setup.
        manage("shell", "-c", "from django.db import connection; import sys; "
               "sys.exit('试点库非空，已停止') if connection.introspection.table_names() else None")
        manage("migrate", "--noinput")
        manage("migrate", "--check")
        manage("collectstatic", "--noinput")
        manage("createsuperuser")
        manage("bootstrap_xiaoling_pilot", "--members", str(args.members))
        for i in range(1, args.members + 1):
            manage("changepassword", f"pilot-{i:02d}")
        manage("check_xiaoling_pilot", "--stage", "before")
    elif action == "start":
        runtime_directory(nginx_group())
        compose("up", "-d", "--no-recreate", "--wait", "db")
        manage("migrate", "--check")
        compose("up", "-d", "--no-deps", "--no-build", "--wait", "api")
        compose("up", "-d", "--no-deps", "--no-build", "--wait", "caddy")
        local_health(revision, env[SITE])
    elif action == "status":
        compose("ps", "-a")
    elif action == "stop":
        compose("stop")
    else:
        compose("exec", "-T", "api", "python", "manage.py", "check_xiaoling_pilot", "--stage", action)


if __name__ == "__main__":
    try:
        main()
    except (OSError, subprocess.CalledProcessError, ValueError, http.client.HTTPException) as exc:
        print("STOP · 请复核当前步骤，未继续执行后续命令。", type(exc).__name__, file=sys.stderr)
        sys.exit(1)
