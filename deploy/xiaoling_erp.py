"""Apply the Xiaoling add-on to a verified existing ERP using its own release runner."""
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile

SOURCE = Path(__file__).resolve().parents[1]
APP = Path("/opt/dongbo/app")
RUNNER = "deploy/jacstar-wms-release.sh"
BRANCH = "refs/heads/codex/release-xiaoling-existing-erp-20261227"
MODULE = "backend/apps/erp/xiaoling"
STATIC = ("xiaoling-imports.js", "xiaoling-pilot.js", "xiaoling.js", "xiaoling.css")
# Compare the existing ERP integration points, not entire unrelated release trees.
BASE = {
    "app.js": "ba45d3e00d77b21a9c84c15acdccb49bc807c3ce",
    "backend/apps/erp/authentication.py": "60ba7f6e40f2d4df83e85cddf4a8d165e67a0be6",
    "backend/apps/erp/migrations": "019c426c43b5f1039a500abff3b90e8e84f44ccd",
    "backend/apps/erp/models.py": "39314a4281f284c50e43bc86a903957e6d9b6e6f",
    "backend/apps/erp/permissions.py": "99bbf61f1258051e4feb0d8e3ed0104ecc310cd4",
    "backend/apps/erp/secure_config.py": "4d4f0c63fabca980bb05f30405ce0523a55c513f",
    "backend/apps/erp/urls.py": "3af4cd53cb57501c8eb6775a02ab3a68127541c8",
    "backend/config/settings.py": "36734c719855b65505dc32d2718f7c0798c0ec74",
    "backend/requirements.txt": "f2a517acbf44ba6285ce75b45e8ebb3f787d1529",
    "deploy/jacstar-wms-release.sh": "74904cc40713b70b113fc5acc2bd60019f825009",
    "index.html": "40b0e9621639bf36108ac9499b413b3548ad3497",
    "scripts/build-site.mjs": "2fa760161a1d9d43fafdd28d66267d4ed6556aa0",
    "styles.css": "b3ae524d24eeba8fb9db34f67cd480b70ae9fb89",
    "team.js": "e5aac8bb91ee417880974f54fcd71c87c3da6a00"
}


def require(ok, message):
    if not ok:
        raise SystemExit("STOP: " + message)


def git(folder, *args, data=None):
    return subprocess.check_output(["git", "-C", str(folder), *args], input=data)


def revision(folder, ref):
    return git(folder, "rev-parse", "--verify", ref).decode().strip()


def once(text, old, new):
    require(text.count(old) == 1, "integration point mismatch: " + old[:55])
    return text.replace(old, new)


def integrate(read):
    files = {}
    html = once(read("index.html"), "</head>", '  <link rel="stylesheet" href="xiaoling.css?v=xl1227" />\n</head>')
    at = '      <button class="primary-nav-item" data-module="feishu-team"'
    html = once(html, at, '      <button class="primary-nav-item" data-module="xiaoling" id="xlNav" hidden><span>小灵工作台</span></button>\n' + at)
    at = '      <section class="sidebar-module" data-sidebar-module="selection">'
    html = once(html, at, '      <section class="sidebar-module" data-sidebar-module="xiaoling" id="xlSide" hidden></section>\n' + at)
    at = '    <section class="module-page" id="module-selection"'
    html = once(html, at, '    <section class="module-page" id="module-xiaoling" data-module-page="xiaoling" hidden><div id="xlDesk"></div></section>\n' + at)
    scripts = "".join(f'  <script src="{name}?v=xl1227"></script>\n' for name in (*STATIC[:3], "app.js"))
    files["index.html"] = once(html, '  <script src="app.js?v=20261213-session-2"></script>\n', scripts)

    js = read("app.js")
    at = "    if (saved.ui && ['purchase', 'inventory', 'transfers', 'replenishment', 'orders']"
    js = once(js, at, "    if (xlDesk && location.hash.split('/')[0] === '#xiaoling') state.ui.module = 'xiaoling';\n" + at)
    at = "function renderRuntimeState() {"
    js = once(js, at, at + "\n  if (xlDesk) xlDesk.sync(teamAuthenticated(), state.ui.module === 'xiaoling');")
    js = once(js, "'view-movements', 'toggle-profit-details'];", "'view-movements', 'toggle-profit-details', 'xl-product'];")
    at = "  let route = '#' + module;"
    js = once(js, at, at + "\n  if (module === 'xiaoling') route += '/' + (subtab || 'chat');")
    at = "function applyHashRoute() {\n  const parts = location.hash.replace(/^#/, '').split('/');"
    js = once(js, at, at + "\n  if (xlDesk && parts[0] === 'xiaoling') state.ui.module = 'xiaoling';")
    at = "    let actions = teamCapabilityAllowed('catalog') ? rowButton('edit-product', product.id, '编辑', 'primary') : '';"
    js = once(js, at, at + "\n    if (xlDesk && xlDesk.canDraft(product)) actions += rowButton('xl-product', product.id, '小灵写文案');")
    at = "async function handleAction(action, id, button) {"
    js = once(js, at, at + "\n  if (action === 'xl-product' && xlDesk) return xlDesk.openSku(productById(id));")
    at = "\napplyHashRoute();\r\nbindEvents();"
    files["app.js"] = once(js, at, """
const xlDesk = teamGateway && globalThis.createXiaolingDesk ? globalThis.createXiaolingDesk({
  gateway: teamGateway, products: () => state.products, navigate: setRoute, refreshRows: renderProducts,
  escape: escapeHtml, toast: showToast, onSessionError: handleTeamError
}) : null;
""" + at)

    at = '    "apps.erp",'
    settings = once(read("backend/config/settings.py"), at, at + '\n    "apps.erp.xiaoling.apps.XiaolingConfig",')
    files["backend/config/settings.py"] = settings + '\nXIAOLING_PILOT_REVISION = ""\n'
    at = "urlpatterns = ["
    files["backend/apps/erp/urls.py"] = once(read("backend/apps/erp/urls.py"), at,
        at + '\n    path("xiaoling/", include("apps.erp.xiaoling.urls")),')
    at = 'const sources = {\n'
    entries = ""
    for name in STATIC:
        mime = "css" if name.endswith(".css") else "javascript"
        entries += f'  "/{name}": {{ file: "{name}", type: "text/{mime}; charset=utf-8" }},\n'
    files["scripts/build-site.mjs"] = once(read("scripts/build-site.mjs"), at, at + entries)
    return files


def only_bytecode(directory):
    # A Git rollback can leave ignored CPython cache files. Never delete them
    # or silently merge untracked source, files, symlinks or other directories.
    if directory.is_symlink() or not directory.is_dir():
        return False
    allowed = {"migrations", "__pycache__", "migrations/__pycache__"}
    for parent, dirs, names in os.walk(directory, onerror=reject_unreadable):
        root = Path(parent)
        for name in dirs:
            item = root / name
            if item.is_symlink() or item.relative_to(directory).as_posix() not in allowed:
                return False
        for name in names:
            item = root / name
            if (root.name != "__pycache__" or item.is_symlink() or not item.is_file()
                    or not re.fullmatch(r"\w+\.cpython-\d+(?:\.opt-\d+)?\.pyc", name)):
                return False
    return True


def reject_unreadable(error):
    raise error


def prepare(app, work):
    base = revision(app, "HEAD")
    require(not git(app, "status", "--porcelain", "--untracked-files=no"), "tracked changes in ERP checkout")
    for path in (*STATIC, MODULE, "backend/xiaoling-pilot.rev"):
        if path == MODULE and only_bytecode(app / path):
            continue
        require(not os.path.lexists(app / path), "already present: " + path)
    for name, oid in BASE.items():
        require(revision(app, base + ":" + name) == oid, "unexpected production version: " + name)
    require(git(app, "hash-object", "--no-filters", RUNNER).decode().strip() == BASE[RUNNER], "runner mismatch")
    repo = work / "stage"
    repo.mkdir()
    git(repo, "init", "-q")
    git(repo, "fetch", "--no-tags", "--quiet", "--update-shallow", "--depth=1", str(app), base)
    git(repo, "read-tree", base)
    def read(name):
        return git(repo, "show", base + ":" + name).decode()

    files = integrate(read)
    paths = git(SOURCE, "ls-tree", "-r", "--name-only", "HEAD", "--", MODULE).decode().splitlines()
    for name in [*STATIC, *paths]:
        if name not in STATIC and (not re.fullmatch(MODULE + r"/(?:migrations/)?\w+\.py", name) or
                                   Path(name).stem.startswith("test")):
            continue
        files[name] = git(SOURCE, "show", "HEAD:" + name).decode()
    require(sum("/migrations/0" in p for p in files) == 9, "unexpected migration set")
    for name, content in files.items():
        data = content.encode()
        if name.endswith(".py"):
            compile(data, name, "exec")
        elif name.endswith((".js", ".mjs")):
            subprocess.run(["node", "--input-type=" + ("module" if name.endswith(".mjs") else "commonjs"),
                            "--check", "-"], input=data, check=True)
        oid = git(repo, "hash-object", "-w", "--stdin", data=data).decode().strip()
        git(repo, "update-index", "--add", "--cacheinfo", "100644," + oid + "," + name)
    tree = git(repo, "write-tree").decode().strip()
    changed = set(git(repo, "diff", "--no-renames", "--name-only", base, tree).decode().splitlines())
    require(changed == set(files), "unexpected files in release")
    target = git(repo, "-c", "user.name=Dongbo ERP", "-c", "user.email=erp@localhost",
                 "commit-tree", tree, "-p", base, "-m", "Dongbo ERP: integrate Xiaoling workspace v2").decode().strip()
    git(repo, "update-ref", BRANCH, target)
    git(repo, "bundle", "create", str(work / "xl.bundle"), BRANCH, "^" + base)
    git(app, "bundle", "verify", str(work / "xl.bundle"))
    print("READY", base, "->", target, "files", len(files), flush=True)
    return base, target, read(RUNNER)


# Run only the new app's forward migrations, as one transaction. An application
# rollback leaves the isolated namespace intact, including any new user data.
MIGRATE = """from django.db import connection, transaction
from django.db.migrations.executor import MigrationExecutor
from django.core.management import call_command
if connection.vendor != "postgresql":
    raise RuntimeError("Expected PostgreSQL")
with transaction.atomic():
    with connection.cursor() as cursor:
        cursor.execute("SET LOCAL lock_timeout = 5000")
        cursor.execute("SET LOCAL statement_timeout = 90000")
    ex = MigrationExecutor(connection)
    plan = ex.migration_plan(ex.loader.graph.leaf_nodes())
    if any(back or m.app_label != "xiaoling" for m, back in plan) or len(plan) not in (0,9):
        raise RuntimeError("Unexpected migration scope")
    if plan:
        call_command("migrate", "xiaoling", "0009_run_assessment", interactive=False)
    print("XIAOLING MIGRATIONS OK")
"""


# Run as an isolated shell block. Existing access is measured before the
# change, including inherited/table-wide privileges. Administrative SQL is
# restricted to REFERENCES(id) on a fixed set. Django stays the service user.
REFERENCES = r"""(
  trap - ERR
  set -eu
  xl_sql() {
    runuser -u postgres -- psql -X -w -qAt -v ON_ERROR_STOP=1 --dbname="$db" \
      -v "app_role=$db_role" "$@"
  }
  xl_missing() {
    xl_sql <<'XL_CHECK'
SET search_path=pg_catalog;
SELECT coalesce(string_agg(t, ',' ORDER BY t COLLATE "C"), '-')
FROM (VALUES ('erp_aiinvocationlog'), ('erp_aiproviderconfig'),
             ('erp_membership'), ('erp_organization')) AS x(t)
WHERE NOT has_column_privilege(:'app_role'::name, 'public.' || t, 'id', 'REFERENCES');
XL_CHECK
  }
  xl_change() {
    xl_sql -v "missing=$before" -v "action=$1" <<'XL_CHANGE'
BEGIN;
SET LOCAL search_path=pg_catalog;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='15s';
SELECT format(CASE :'action' WHEN 'grant'
   THEN 'GRANT REFERENCES (id) ON TABLE public.%I TO %I'
   ELSE 'REVOKE REFERENCES (id) ON TABLE public.%I FROM %I RESTRICT' END,
   t, :'app_role')
FROM (VALUES ('erp_aiinvocationlog'), ('erp_aiproviderconfig'),
             ('erp_membership'), ('erp_organization')) AS x(t)
WHERE t = ANY(string_to_array(:'missing', ','))
ORDER BY t COLLATE "C"
\gexec
COMMIT;
XL_CHANGE
  }
  xl_finish() {
    rc=$?
    trap - EXIT
    trap '' HUP INT TERM
    if [[ "$before" != "-" ]]; then
      if ! xl_change revoke || ! restored=$(xl_missing) || [[ "$restored" != "$before" ]]; then
        echo "STOP: verify temporary REFERENCES(id) privileges immediately" >&2
        exit 1
      fi
    fi
    echo "XIAOLING REFERENCES RESTORED"
    exit "$rc"
  }
  before=$(xl_missing)
  [[ "$before" == "-" || "$before" =~ ^erp_[a-z]+(,erp_[a-z]+)*$ ]] || exit 1
  trap xl_finish EXIT
  trap 'exit 129' HUP
  trap 'exit 130' INT
  trap 'exit 143' TERM
  if [[ "$before" != "-" ]]; then
    echo "XIAOLING temporary REFERENCES(id): $before"
    xl_change grant
    [[ $(xl_missing) == "-" ]] || exit 1
  fi
  __MIGRATE__
)"""


def runner(code, old, target):
    # Patch an ephemeral copy only. Keep the original lock, backup, worker
    # handling, service identity, rollback and production health checks.
    code = once(code, ":-dongbokeji.com}", ":-www.dongbokeji.com}")
    at = 'old=$(git_app rev-parse HEAD)'
    code = once(code, at, at + '\n[[ "$old" == "' + old + '" && "$target" == "' + target + '" ]] || fail "ERP revision changed"')
    at = 'pg_restore --list "$backup/database.dump" >/dev/null'
    code = once(code, at, at + '\npg_restore --file=/dev/null "$backup/database.dump"\ntar -tf "$backup/previous-code.tar" >/dev/null')
    at = '  local assets=(index.html app.js team.js styles.css)'
    code = once(code, at, at + r"""
  if git_app cat-file -e "$1:xiaoling.js" 2>/dev/null; then
    assets+=(xiaoling.js xiaoling-pilot.js xiaoling-imports.js xiaoling.css)
    local status
    status=$(curl -sS --max-time 10 --noproxy '*' --resolve "$domain:443:127.0.0.1" \
      -o /dev/null -w '%{http_code}' "https://$domain/api/xiaoling/skills/") || return 1
    [[ "$status" == 401 ]] || return 1
    echo "XIAOLING ANONYMOUS 401 OK"
  fi""")
    require("'" not in MIGRATE, "unsafe shell quoting")
    at = 'manage_as "$service_user" "$python" manage.py migrate --check\nstart_services "$target"'
    step = """manage_as "$service_user" "$python" manage.py shell -c '""" + MIGRATE + "'"
    code = once(code, at, once(REFERENCES, "__MIGRATE__", step) + "\n" + at)
    # Defer the OR timer stop until after the dump, before the service switch.
    at = 'repair=1\ntrap_recovery\nstop_services\nchanged=1'
    code = once(code, at, r"""pause_or=0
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
  fail "OR worker busy, retry at a quieter time"
fi
""" + at)
    return code


def main():
    require(len(sys.argv) == 2 and sys.argv[1] in ("check", "apply"), "use check or apply")
    require(sys.platform == "linux" and os.geteuid() == 0, "Linux root required")
    require(APP.is_dir() and APP.resolve() == APP and (APP / ".git").exists(), "ERP directory missing")
    require(SOURCE != APP, "run from separate checkout")
    os.umask(0o077)
    for key in list(os.environ):
        if key.startswith(("GIT_", "DONGBO_", "BASH_ENV", "PYTHONPATH", "NODE_OPTIONS", "PG")):
            os.environ.pop(key)
    os.environ.update(GIT_TERMINAL_PROMPT="0", NO_PROXY="*", no_proxy="*", LC_ALL="C.UTF-8")
    subprocess.run(["systemctl", "is-active", "--quiet", "dongbo-erp.service"], check=True)
    with tempfile.TemporaryDirectory(prefix="xl-erp-", dir="/root") as d:
        work = Path(d)
        old, target, code = prepare(APP, work)
        script = work / "release.sh"
        script.write_bytes(runner(code, old, target).encode())
        subprocess.run(["bash", "-n", str(script)], check=True)
        env = dict(os.environ, DONGBO_RELEASE_BRANCH=BRANCH, DONGBO_RELEASE_BUNDLE=str(work / "xl.bundle"))
        args = ["check"] if sys.argv[1] == "check" else []
        subprocess.run(["bash", str(script), *args, target], env=env, cwd=APP, check=True)
        if not args:
            require(revision(APP, "HEAD") == target, "unexpected final revision")
            subprocess.run(["systemctl", "is-active", "dongbo-erp.service"], check=True)
            print("XIAOLING ERP OK", target)


if __name__ == "__main__":
    try:
        main()
    except (OSError, subprocess.CalledProcessError) as exc:
        raise SystemExit("STOP: " + type(exc).__name__ + " - inspect the last deployment step above")
