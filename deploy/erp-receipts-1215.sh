#!/usr/bin/env bash
# Follow-up to the OR receipt and US estimate release. No migrations or task writes.
# bash erp-receipts-1215.sh check | apply | verify | rollback BACKUP_PATH
# bash erp-receipts-1215.sh selftest LOCAL_CHECKOUT (offline only)
set +x
set -Eeuo pipefail
umask 077
export LC_ALL=C
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_OBJECT_DIRECTORY GIT_ALTERNATE_OBJECT_DIRECTORIES
unset DONGBO_APP_DIR DONGBO_PYTHON DONGBO_SERVICE DONGBO_DOMAIN DONGBO_BACKUP_DIR DONGBO_DB_NAME
unset DONGBO_RELEASE_BRANCH DONGBO_RELEASE_BUNDLE
app=/opt/dongbo/app
py=/opt/dongbo/venv/bin/python
runner=deploy/jacstar-wms-release.sh
runner_hash=74904cc40713b70b113fc5acc2bd60019f825009
subject='Dongbo ERP Feishu verified receipt readback 20261215'
original='Dongbo ERP OR receipts and US quick estimate 20261213'
timer=dongbo-erp-or-sign.timer
worker=dongbo-erp-or-sign.service
bridge=backend/apps/erp/feishu_node/tasks.mjs
mode=check
if (( $# )); then mode=$1; fi
fail() { echo "STOP: $*" >&2; exit 1; }
case "$mode" in
  check|apply|verify) (( $# <= 1 )) || fail 'Unexpected argument' ;;
  rollback) [[ $# == 2 ]] || fail 'Pass the backup path printed by this release' ;;
  selftest) [[ $# == 2 ]] || fail 'Pass the offline checkout'
    app=$(cd "$2" && pwd); py=python ;;
  *) fail 'Use check, apply, verify, rollback or selftest' ;;
esac
if [[ $mode != selftest ]]; then
  [[ $EUID == 0 && -x $py && -f $app/.env ]] || fail 'Run as root on the existing ERP host'
  exec 8>/run/lock/dongbo-or-us-update.lock
  flock -n 8 || fail 'Another update is running'
  [[ $(systemctl show dongbo-erp.service -p WorkingDirectory --value) == "$app/backend" ]] || fail 'Wrong checkout'
fi
cd "$app"
[[ -e .git && -z $(git status --porcelain --untracked-files=no) ]] || fail 'Tracked files changed. Keep the local changes.'
base=$(git rev-parse HEAD)
title=$(git log -1 --format=%s)
[[ $(git rev-parse "HEAD:$runner") == "$runner_hash" && $(git hash-object --no-filters "$runner") == "$runner_hash" ]] ||
  fail 'Unrecognized release runner'
work=$(mktemp -d)
resume=0
restore_timer() {
  if (( resume )); then
    systemctl start "$timer" && systemctl is-active --quiet "$timer" || return 1
    resume=0
    echo 'Existing OR timer resumed with its original start date.'
  fi
}
cleanup() {
  local rc=$?
  trap - EXIT
  restore_timer || { echo 'ATTENTION: check the OR timer.' >&2; rc=1; }
  rm -rf -- "$work"
  exit "$rc"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
pause_timer() {
  if systemctl is-active --quiet "$timer"; then
    resume=1
    systemctl stop "$timer"
  fi
  for (( i=0; i<260; i++ )); do
    case "$(systemctl show "$worker" -p ActiveState --value)" in
      inactive|failed) return 0 ;;
    esac
    sleep 1
  done
  fail 'OR worker still running. Try again after it finishes.'
}
verify_server() {
  systemctl is-active --quiet dongbo-erp.service || fail 'ERP service is not active'
  curl -fsS --max-time 10 --noproxy '*' --resolve dongbokeji.com:443:127.0.0.1 https://dongbokeji.com/api/health/ |
    "$py" -I -c 'import json,sys; v=json.load(sys.stdin); sys.exit(0 if v.get("status")=="ok" and v.get("database")=="ok" else 1)'
  echo 'ERP and database health OK'
}
cp "$runner" "$work/runner.sh"
if [[ $mode == rollback ]]; then
  backup=$(realpath -e -- "$2")
  [[ $title == "$subject" && $backup =~ ^/opt/dongbo/backups/jacstar-wms-[a-zA-Z0-9]+$ &&
    $(cat "$backup/target-sha.txt") == "$base" && $(cat "$backup/previous-sha.txt") == "$(git rev-parse HEAD^)" ]] ||
    fail 'This backup does not match the installed receipt update'
  pause_timer
  bash "$work/runner.sh" rollback "$backup"
  restore_timer
  verify_server
  exit
fi
# The server has an independent task sync change. Check its one edited block
# exactly and preserve the rest of that file byte-for-byte.
cat > "$work/receipt.patch" <<'ERP_RECEIPT_PATCH'
diff --git a/backend/apps/erp/feishu_node/tasks.mjs b/backend/apps/erp/feishu_node/tasks.mjs
index d9349588af715d45bf019e8b0d2bf324c67475b3..3964d1ab5cdfac48db0b9fbef857ffa9e2d7af83 100644
--- a/backend/apps/erp/feishu_node/tasks.mjs
+++ b/backend/apps/erp/feishu_node/tasks.mjs
@@ -764,7 +764,12 @@ function attachStoredSignatures(task, saved) {
   const recorded = saved.erpCompletion
   if (state.mode === '或签' && state.completed && state.closedAt) {
     const actor = task.assignees.find(person => person.id === recorded?.id)
-    if (recorded?.attempted && actor && (recorded.providerClosedAt ?? recorded.completedAt) === state.closedAt) {
+    // Django only derives readbackSecond for a verified millisecond write.
+    // Keep exact matching for all other reads, including other times in that second.
+    const exact = (recorded?.providerClosedAt ?? recorded?.completedAt) === state.closedAt
+    const truncated = recorded?.confirmed === true && recorded.readbackSecond === state.closedAt &&
+      state.closedAt % 1000 === 0 && sameCompletionSecond(recorded.providerClosedAt, state.closedAt)
+    if (recorded?.attempted && actor && (exact || truncated)) {
       return { ...task, erpOperator: { id: recorded.id, name: availableName(recorded) || availableName(actor),
         completedAt: state.closedAt, source: 'erp' } }
     }
diff --git a/backend/apps/erp/feishu_receipts.py b/backend/apps/erp/feishu_receipts.py
index 9194989186e979da5248606aeb9b39280850b680..811f09ae9def7939bf666e6a60b6589f5040e00e 100644
--- a/backend/apps/erp/feishu_receipts.py
+++ b/backend/apps/erp/feishu_receipts.py
@@ -37,11 +37,43 @@ def matches(record, closed_at):
     return record.get("completedAt") == closed_at


+def verified_readback_second(saved):
+    """Alternate GET representation of a previously verified, exact PATCH echo.
+
+    Never use this to confirm a write. A timeout, a nearby timestamp or a
+    submission by itself cannot produce this value. Derive it on every read so
+    already stored receipts work without modifying the original audit data.
+    """
+    record = saved.get(RECORD)
+    if not isinstance(record, dict) or record.get("confirmed") is not True:
+        return None
+    if record.get("attempted") is not True or not record.get("id"):
+        return None
+    at = record.get("completedAt")
+    received = record.get("receivedAt")
+    if type(at) is not int or type(received) is not int or not 1000 <= at <= received:
+        return None
+    if record.get("providerClosedAt") != at or record.get("replyClosedAt") != at or at % 1000 == 0:
+        return None
+    second = at - at % 1000
+    updated = saved.get("updatedAt") or 0
+    if saved.get("completed") is False and (type(updated) is not int or updated >= at):
+        return None
+    if saved.get("closedAt") in (second, at):
+        actor = saved.get("operator") or {}
+        if saved.get("operatorConflict") or not isinstance(actor, dict) or actor.get("id", record["id"]) != record["id"]:
+            return None
+    review = saved.get(REVIEW) or {}
+    if not isinstance(review, dict) or (review.get("closedAt") in (second, at) and review.get("id") != record["id"]):
+        return None
+    return second
+
+
 def evidence_for(saved, closed_at):
     if not closed_at:
         return {}, ""
     record = saved.get(RECORD) or {}
-    if matches(record, closed_at):
+    if matches(record, closed_at) or verified_readback_second(saved) == closed_at:
         return record, "erp"
     if saved.get("closedAt") == closed_at and not saved.get("operatorConflict"):
         operator = saved.get("operator") or {}
@@ -56,6 +88,10 @@ def evidence_for(saved, closed_at):
 def diagnostic(saved, closed_at):
     record = saved.get(RECORD) or {}
     person, source = evidence_for(saved, closed_at)
+    precision = "-"
+    if source == "erp":
+        precision = "毫秒回执，飞书整秒读回" if verified_readback_second(saved) == closed_at else "精确匹配"
+
     def bj(value):
         if not isinstance(value, int) or not 0 < value < 253402000000000:
             return "-"
@@ -64,6 +100,7 @@ def diagnostic(saved, closed_at):
         "飞书完成时间": bj(closed_at), "ERP提交时间": bj(record.get("completedAt")),
         "ERP提交人（未必完成）": display_name(record.get("name")) or "-",
         "收到写入回执": bool(record.get("receivedAt")), "回执时间": bj(record.get("replyClosedAt")),
+        "时间匹配": precision,
         "完成人": display_name(person.get("name")) or "待核对",
         "依据": {"erp":"ERP 身份确认", "feishu":"飞书任务记录", "review":"主账号核对"}.get(source, "缺少同一轮完成证据"),
         "记录冲突": bool(saved.get("operatorConflict") and saved.get("closedAt") == closed_at),
diff --git a/backend/apps/erp/feishu_team.py b/backend/apps/erp/feishu_team.py
index ff8069d03d1eca65001648ca05ddc6aa0225d1fe..9fc000f01be15e6fa1727b3165b2de01ba436f00 100644
--- a/backend/apps/erp/feishu_team.py
+++ b/backend/apps/erp/feishu_team.py
@@ -18,6 +18,7 @@ from rest_framework.response import Response
 from rest_framework.views import APIView

 from . import feishu_or_sign, feishu_task_oauth
+from .feishu_receipts import verified_readback_second
 from .feishu_signature_store import save_observations
 from .feishu_settings import FEISHU_ENV, FeishuConfigError, load_feishu_config, require_app
 from .models import FeishuTaskSigningEvidence, Organization
@@ -306,6 +307,7 @@ class TaskView(TeamView):
         for guid, evidence in evidence_rows.values_list('task_guid', 'evidence').iterator(chunk_size=250):
             if not isinstance(evidence, dict):
                 continue
+            readback_second = verified_readback_second(evidence)
             evidence.pop(feishu_or_sign.TRACKING, None)
             for field in (feishu_or_sign.RECORD, feishu_or_sign.REVIEW):
                 if field in evidence:
@@ -317,6 +319,8 @@ class TaskView(TeamView):
                         ) if k in entry}
                     else:
                         evidence.pop(field)
+            if readback_second is not None:
+                evidence[feishu_or_sign.RECORD]['readbackSecond'] = readback_second
             if evidence:
                 stored[str(guid)] = evidence
         if stored:
diff --git a/backend/apps/erp/management/commands/erp_or_sign.py b/backend/apps/erp/management/commands/erp_or_sign.py
index 7e325ff4eb94dfdb279f024869670d7f6e4bf55e..65b7e51132ef3e11cee2d028f51e493ddcb7c9f3 100644
--- a/backend/apps/erp/management/commands/erp_or_sign.py
+++ b/backend/apps/erp/management/commands/erp_or_sign.py
@@ -111,6 +111,7 @@ class Command(BaseCommand):
                     raise CommandError("诊断只读，请移除 --apply")
                 task = access.read(guid)
                 report = diagnostic(service.stored_task(org, access, guid), service.completion_time(task))
+                report["任务标题"] = service.display_name(task.get("summary")) or "-"
                 report["入口"] = service.tracking_state(task, guid)
                 self.stdout.write(json.dumps(report, ensure_ascii=False, indent=2))
                 return
ERP_RECEIPT_PATCH
repo="$work/repo"
git init -q "$repo"
git rev-parse --path-format=absolute --git-path objects > "$repo/.git/objects/info/alternates"
g() { git -C "$repo" -c core.autocrlf=false "$@"; }
check_files() {
  local old new path
  while read -r old new path; do
    [[ ! -L $path && $(g rev-parse "$before:$path") == "$old" && $(g rev-parse "$after:$path") == "$new" ]] ||
      fail "Unexpected version of $path"
    g show "$after:$path" > "$work/$(basename "$path")"
  done <<'PY_BLOBS'
9194989186e979da5248606aeb9b39280850b680 811f09ae9def7939bf666e6a60b6589f5040e00e backend/apps/erp/feishu_receipts.py
ff8069d03d1eca65001648ca05ddc6aa0225d1fe 9fc000f01be15e6fa1727b3165b2de01ba436f00 backend/apps/erp/feishu_team.py
7e325ff4eb94dfdb279f024869670d7f6e4bf55e 65b7e51132ef3e11cee2d028f51e493ddcb7c9f3 backend/apps/erp/management/commands/erp_or_sign.py
PY_BLOBS
  [[ ! -L $bridge && $(g diff --name-only "$before" "$after" | wc -l) == 4 ]] || fail 'Unexpected paths'
  g show "$before:$bridge" > "$work/before.mjs"
  g show "$after:$bridge" > "$work/tasks.mjs"
  node --check "$work/tasks.mjs"
  "$py" -I -X utf8 - "$work" <<'CHECK'
import ast, pathlib, runpy, sys
root = pathlib.Path(sys.argv[1])
for path in root.glob("*.py"):
    ast.parse(path.read_text(encoding="utf-8"))
before = (root / "before.mjs").read_bytes()
after = (root / "tasks.mjs").read_bytes()
hunk = (root / "receipt.patch").read_bytes().split(b"diff --git ")[1].split(b"\n@@ ")[1].split(b"\n", 1)[1]
old = b"".join(line[1:] for line in hunk.splitlines(keepends=True) if line.startswith(b"-"))
new = b"".join(line[1:] for line in hunk.splitlines(keepends=True) if line.startswith(b"+"))
if not old or before.count(old) != 1 or before.replace(old, new) != after or b"function sameCompletionSecond(" not in after:
    raise SystemExit("STOP: task bridge changed outside the intended check")
mod = runpy.run_path(str(root / "feishu_receipts.py"))
sec = 1700000000000
at = sec + 608
r = dict(id="ou_fixture", name="fixture", completedAt=at)
mod["accept_reply"](r, at, at+123)
r["confirmed"] = mod["matches"](r, at)
def who(t, **changes):
    return mod["evidence_for"]({mod["RECORD"]:{**r, **changes}}, t)[1]
if not (who(sec) == who(at) == "erp" and not any((who(sec+1), who(sec+1000), who(0),
        who(sec, confirmed=False), who(sec, receivedAt=None), who(sec, replyClosedAt=sec+1)))):
    raise SystemExit("STOP: receipt regression")
print("Verified millisecond echo, whole-second read and negative cases OK")
CHECK
}
if [[ $title == "$subject" ]]; then
  before=$(git rev-parse 'HEAD~1^{tree}')
  after=$(git rev-parse 'HEAD^{tree}')
  check_files
  if [[ $mode != selftest ]]; then verify_server; fi
  echo 'Receipt update already installed. No switch needed.'
  exit 0
fi
[[ $mode != verify ]] || fail 'Receipt update not installed'
[[ $mode == selftest || $title == "$original" ]] || fail 'Requires the prior OR and US update'
before=$(git rev-parse 'HEAD^{tree}')
g read-tree "$before"
g apply --cached --check --whitespace=error "$work/receipt.patch"
g apply --cached --whitespace=error "$work/receipt.patch"
after=$(g write-tree)
check_files
g apply --cached --reverse --whitespace=nowarn "$work/receipt.patch"
[[ $(g write-tree) == "$before" ]] || fail 'Inverse patch mismatch'
branch=codex/local-or-receipts-1215
target=$(g -c user.name='ERP Release' -c user.email=release@localhost commit-tree "$after" -p "$base" -m "$subject")
g update-ref "refs/heads/$branch" "$target"
g bundle create "$work/release.bundle" "refs/heads/$branch" "^$base"
git bundle verify "$work/release.bundle"
if [[ $mode == selftest ]]; then
  git init -q "$work/reader"
  git rev-parse --path-format=absolute --git-path objects > "$work/reader/.git/objects/info/alternates"
  git -C "$work/reader" fetch -q "$work/release.bundle" "$branch"
  [[ $(git -C "$work/reader" rev-parse 'FETCH_HEAD^{tree}') == "$after" ]] || fail 'Bundle mismatch'
  echo "Offline readback verified $after"
  exit 0
fi
verify_server
nginx -t
if [[ $mode == check ]]; then echo 'CHECK OK. Application unchanged.'; exit 0; fi
[[ $mode == apply ]] || fail 'Unknown mode'
export DONGBO_RELEASE_BRANCH="$branch" DONGBO_RELEASE_BUNDLE="$work/release.bundle"
pause_timer
[[ $(git rev-parse HEAD) == "$base" && -z $(git status --porcelain --untracked-files=no) ]] || fail 'Checkout changed'
bash "$work/runner.sh" "$target"
restore_timer
[[ $(git rev-parse HEAD) == "$target" && $(git rev-parse 'HEAD^{tree}') == "$after" ]] || fail 'Unexpected revision'
verify_server
echo 'RECEIPT UPDATE OK. Retain the new backup path. Roll back with bash erp-receipts-1215.sh rollback BACKUP_PATH.'
