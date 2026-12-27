"""Stage the Malaysia Muslim Fashion calculator update on the existing Dongbo ERP."""
import os
from pathlib import Path
import shlex
import subprocess
import sys
import tempfile

SOURCE = Path(__file__).resolve().parents[1]
APP = Path("/opt/dongbo/app")
PARENT = "409ea7dc1e1d1ac6df845f092b3d7dab2f5a9cd9"
LIVE = "800ad46ea16070d5c09047a99ebc3d52a52c3816"
BRANCH = "refs/heads/codex/release-profit-my-muslim-20261227"
RUNNER = "deploy/jacstar-wms-release.sh"
# The GitHub base and installed ERP have identical profit files, but different
# page shells, Feishu, Xiaoling and release tooling. Never install the base tree.
PROFIT_FILES = (
    "backend/apps/erp/profit_category_taxonomy.py",
    "backend/apps/erp/profit_calculator.py",
    "backend/apps/erp/tests/test_profit_calculator.py",
    "profit-calculator.js",
    "tests/browser/profit-workflow.test.mjs",
)
GUARDS = {
    RUNNER: "74904cc40713b70b113fc5acc2bd60019f825009",
    "index.html": "e191fac84b985c5bdc80f0ae6853aac4e27565b5",
    "xiaoling.js": "750c93835d8a555f84c95d4c5894077ce7419b25",
    "backend/apps/erp/profit_category_data.py": "bcd64e6b2e876070c420f4464d0715303a1b9cca",
    "backend/apps/erp/profit_serializers.py": "d8f56f195509e4b46f77c9b1de5d39dd17d6b957",
    "backend/apps/erp/profit_records.py": "1a78461a84c1ebc4edb7348007731da18946b274",
}


def require(ok, message):
    if not ok:
        raise SystemExit("STOP: " + message)


def git(repo, *args, data=None):
    return subprocess.run(["git", "-C", str(repo), *args], input=data,
                          stdout=subprocess.PIPE, check=True).stdout


def rev(repo, spec):
    return git(repo, "rev-parse", "--verify", spec).decode().strip()


def once(text, old, new):
    require(text.count(old) == 1, "integration point missing or ambiguous")
    return text.replace(old, new)


def integrate_page(source, live_page):
    # Preserve the installed ERP byte-for-byte apart from reviewed profit lines.
    before = git(source, "show", PARENT + ":index.html").splitlines(True)
    after = git(source, "show", "HEAD:index.html").splitlines(True)
    require(len(before) == len(after), "unexpected page structure change")
    edits = [(a, b) for a, b in zip(before, after) if a != b]
    require(len(edits) == 7, "unexpected profit page changes")
    for old, new in edits:
        live_page = once(live_page, old, new)
    require(b"profit-calculator.js?v=20261227-muslim-1" in live_page and
            b'id="xlNav"' in live_page and b'feishu-team.js?' in live_page, "page verification failed")
    return live_page


def prepare(source, app, work):
    base = rev(app, "HEAD")
    require(base == LIVE, "expected existing ERP " + LIVE[:12] + ", found " + base[:12])
    require(rev(source, "HEAD^") == PARENT, "fetch the reviewed commit with depth 2")
    require(not git(app, "status", "--porcelain", "--untracked-files=no"), "tracked ERP edits found")
    guards = dict(GUARDS)
    for path in PROFIT_FILES:
        guards[path] = rev(source, PARENT + ":" + path)
    for path, expected in guards.items():
        require(rev(app, base + ":" + path) == expected, "unexpected ERP version of " + path)
    files = {name: git(source, "show", "HEAD:" + name) for name in PROFIT_FILES}
    files["index.html"] = integrate_page(source, git(app, "show", base + ":index.html"))
    stage = work / "stage"
    stage.mkdir()
    git(stage, "init", "-q")
    git(stage, "fetch", "--quiet", "--no-tags", "--depth=1", "--update-shallow", str(app), base)
    git(stage, "read-tree", base)
    for path, data in files.items():
        if path.endswith(".py"):
            compile(data, path, "exec")
        elif path.endswith((".js", ".mjs")):
            mode = "module" if path.endswith(".mjs") else "commonjs"
            subprocess.run(["node", "--input-type=" + mode, "--check", "-"], input=data, check=True)
        oid = git(stage, "hash-object", "-w", "--stdin", data=data).decode().strip()
        git(stage, "update-index", "--cacheinfo", "100644," + oid + "," + path)
    tree = git(stage, "write-tree").decode().strip()
    changed = git(stage, "diff", "--no-renames", "--name-only", base, tree).decode().splitlines()
    require(set(changed) == set(files), "unexpected release contents")
    target = git(stage, "-c", "user.name=Dongbo ERP", "-c", "user.email=erp@localhost",
                 "commit-tree", tree, "-p", base, "-m", "Dongbo MY: Muslim Fashion profit categories").decode().strip()
    git(stage, "update-ref", BRANCH, target)
    bundle = str(work / "profit.bundle")
    git(stage, "bundle", "create", bundle, BRANCH, "^" + base)
    git(app, "bundle", "verify", bundle)
    print("READY", base, "->", target, "files", len(changed), flush=True)
    return base, target, git(app, "show", base + ":" + RUNNER).decode()


# No writes: import the same serializer and calculator used by the live API.
PROBE = """
from apps.erp.profit_calculator import calculate_profit, category_tree
from apps.erp.profit_serializers import ProfitCalculationSerializer
roots = category_tree()
groups = next(r for r in roots if r["label"] == "穆斯林时尚")["children"]
codes = {item["code"] for g in groups for item in g["children"]}
if len(groups) != 9 or len(codes) != 39 or "muslim-accessories-sampin-belt" not in codes:
    raise RuntimeError("Incorrect category tree")
trial = ProfitCalculationSerializer(data=dict(
    seller_type="local", shop_identity="marketplace", bxp=True,
    cny_per_myr="1.60592", commission_adjustment="1.10",
    items=[dict(category_code="muslim-men-baju-melayu", item_price="79.90", weight_g="200",
                affiliate_rate="15.00", product_cost_cny="18.90")]))
trial.is_valid(raise_exception=True)
trial_result = calculate_profit(trial.validated_data)
line = trial_result["items"][0]
if (line["commission_rate"], line["fees"]["platform_commission"], trial_result["gross_profit"]) != ("13.84","11.06","37.64"):
    raise RuntimeError("Incorrect MY profit calculation")
print("MY MUSLIM CALC OK 9 groups 39 products")
"""


def runner(script, base, target):
    # Adapt an external copy of the installed runner. Its lock, backup, rollback
    # and service checks stay in force. The two revisions must still match under lock.
    at = 'old=$(git_app rev-parse HEAD)'
    script = once(script, at, at + '\n[[ "$old" == "' + base + '" && "$target" == "' + target +
                  '" ]] || fail "ERP revision changed"')
    script = once(script, ":-dongbokeji.com}", ":-www.dongbokeji.com}")
    at = '  local assets=(index.html app.js team.js styles.css)'
    script = once(script, at, at + r"""
  assets+=(profit-calculator.js xiaoling.js xiaoling-imports.js xiaoling-pilot.js xiaoling.css)
  local status endpoint
  for endpoint in profit-calculator/config xiaoling/skills; do
    status=$(curl -sS --max-time 10 --noproxy '*' --resolve "$domain:443:127.0.0.1" \
      -o /dev/null -w '%{http_code}' "https://$domain/api/$endpoint/") || return 1
    [[ "$status" == 401 ]] || return 1
  done""")
    at = 'pg_restore --list "$backup/database.dump" >/dev/null'
    script = once(script, at, at + '\npg_restore --file=/dev/null "$backup/database.dump"\n'
                  'tar -tf "$backup/previous-code.tar" >/dev/null')
    script = once(script, '  manage_as "$service_user" "$python" manage.py migrate erp "$feishu_task_migration" --noinput',
                  '  fail "This release accepts no migrations"')
    at = 'manage_as "$service_user" "$python" manage.py migrate --check\nstart_services "$target"'
    script = once(script, at, 'manage_as "$service_user" "$python" manage.py shell -c ' +
                  shlex.quote(PROBE) + '\n' + at)
    # Pause only an active OR timer, after backup. Never interrupt an in-flight worker.
    at = 'repair=1\ntrap_recovery\nstop_services\nchanged=1'
    return once(script, at, r"""pause_or=0
resume_or() {
  if ((pause_or)); then
    systemctl start dongbo-erp-or-sign.timer || { echo "CHECK OR timer" >&2; exit 1; }
  fi
}
trap resume_or EXIT
if systemctl is-active --quiet dongbo-erp-or-sign.timer; then
  pause_or=1
  systemctl stop dongbo-erp-or-sign.timer
fi
if systemctl is-active --quiet dongbo-erp-or-sign.service; then
  fail "OR worker busy, retry later"
fi
""" + at)


def main():
    require(sys.argv[1:] in (["check"], ["apply"]), "use check or apply")
    require(sys.platform == "linux" and os.geteuid() == 0, "Linux root required")
    require(APP.is_dir() and APP.resolve() == APP and (APP / ".git").exists(), "ERP directory missing")
    require(SOURCE != APP, "run from a separate checkout")
    os.umask(0o077)
    for key in list(os.environ):
        if key.startswith(("GIT_", "DONGBO_", "BASH_ENV", "PYTHONPATH", "NODE_OPTIONS", "PG")):
            os.environ.pop(key)
    os.environ.update(GIT_TERMINAL_PROMPT="0", GIT_CONFIG_GLOBAL="/dev/null", GIT_CONFIG_NOSYSTEM="1",
                      NO_PROXY="*", no_proxy="*", LC_ALL="C.UTF-8")
    subprocess.run(["systemctl", "is-active", "--quiet", "dongbo-erp.service"], check=True)
    with tempfile.TemporaryDirectory(prefix="profit-my-", dir="/root") as folder:
        work = Path(folder)
        base, target, installed = prepare(SOURCE, APP, work)
        release = work / "release.sh"
        release.write_bytes(runner(installed, base, target).encode())
        subprocess.run(["bash", "-n", str(release)], check=True)
        env = dict(os.environ, DONGBO_RELEASE_BRANCH=BRANCH, DONGBO_RELEASE_BUNDLE=str(work / "profit.bundle"))
        check = ["check"] if sys.argv[1] == "check" else []
        subprocess.run(["bash", str(release), *check, target], env=env, cwd=APP, check=True)
        if not check:
            require(rev(APP, "HEAD") == target, "release revision mismatch")
            subprocess.run(["systemctl", "is-active", "dongbo-erp.service"], check=True)
            print("MY MUSLIM ERP OK", target)


if __name__ == "__main__":
    try:
        main()
    except (OSError, subprocess.CalledProcessError) as exc:
        raise SystemExit("STOP: " + type(exc).__name__ + " - inspect the last deployment step above")
