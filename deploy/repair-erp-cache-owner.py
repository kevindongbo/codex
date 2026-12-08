"""Restore access to the empty default Django cache on the ERP host."""

import os
from pathlib import Path
import stat
import subprocess
import sys


SERVICE = "dongbo-erp.service"
DEFAULT_CACHE = b"/tmp/dongbo-erp-cache"
PRIVATE_MODE = 0o700


def main_pid():
    value = subprocess.check_output(
        ["systemctl", "show", "-p", "MainPID", "--value", SERVICE],
        text=True,
        timeout=5,
    ).strip()
    if not value.isascii() or not value.isdecimal() or int(value) <= 1:
        raise SystemExit("ERP service must be running.")
    return value


def repair():
    if os.geteuid() != 0:
        raise SystemExit("Run as root on the ERP host.")
    pid = main_pid()
    process = Path("/proc") / pid
    status = dict(line.split(":", 1) for line in (process / "status").read_text().splitlines() if ":" in line)
    uid = int(status["Uid"].split()[1])
    gid = int(status["Gid"].split()[1])
    if not uid or not gid:
        raise SystemExit("Expected an unprivileged ERP service account.")

    prefix = b"DJANGO_CACHE_LOCATION="
    location = next(
        (value[len(prefix):] for value in (process / "environ").read_bytes().split(b"\0") if value.startswith(prefix)),
        DEFAULT_CACHE,
    )
    if location != DEFAULT_CACHE:
        raise SystemExit("ERP uses a custom cache path. Inspect its permissions separately.")

    path = process / "root" / os.fsdecode(DEFAULT_CACHE).lstrip("/")
    descriptor = os.open(path, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        metadata = os.fstat(descriptor)
        owner = (metadata.st_uid, metadata.st_gid)
        if stat.S_IMODE(metadata.st_mode) != PRIVATE_MODE or main_pid() != pid:
            raise SystemExit("Cache mode or service identity changed. Inspect before repairing.")
        changed = owner != (uid, gid)
        if changed:
            if metadata.st_uid != 0 or os.listdir(descriptor):
                raise SystemExit("Directory is nonempty or owner is unexpected. Inspect before repairing.")
            os.fchown(descriptor, uid, gid)
        os.setgroups([int(group) for group in status.get("Groups", "").split()])
        os.setegid(gid)
        os.seteuid(uid)
        if not os.access(".", os.R_OK | os.W_OK | os.X_OK, dir_fd=descriptor, effective_ids=True):
            raise SystemExit("ERP service account still cannot use the cache.")
        print("ERP cache repaired and verified." if changed else "ERP cache access verified.")
    finally:
        os.close(descriptor)


if __name__ == "__main__":
    try:
        repair()
    except (OSError, subprocess.SubprocessError) as error:
        print(f"ERP cache check failed: {type(error).__name__}", file=sys.stderr)
        raise SystemExit(1) from None
