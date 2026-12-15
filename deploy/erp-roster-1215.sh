#!/usr/bin/env bash
# Display OR assignees and the count in task reports. No migrations or task writes.
# bash erp-roster-1215.sh check | apply | verify | rollback BACKUP_PATH
# bash erp-roster-1215.sh selftest LOCAL_CHECKOUT (offline only)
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
subject='Dongbo ERP Feishu OR roster 20261215'
original='Dongbo ERP Feishu verified receipt readback 20261215'
timer=dongbo-erp-or-sign.timer
worker=dongbo-erp-or-sign.service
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
    fail 'This backup does not match the installed roster update'
  pause_timer
  bash "$work/runner.sh" rollback "$backup"
  restore_timer
  verify_server
  exit
fi
# Apply this source patch to an isolated index. Only the task script and its
# cache key change. Preserve the server's original HTML bytes and line endings.
cat > "$work/roster.patch" <<'ERP_OR_ROSTER_PATCH'
diff --git a/feishu-team-task.js b/feishu-team-task.js
index 4c3411edca73de13e229ccef0705f8b49c639b21..b183049b4d7299587972c39c155cae91e12e1d66 100644
--- a/feishu-team-task.js
+++ b/feishu-team-task.js
@@ -412,6 +412,29 @@ function __taskStats() {
       font-weight: 550;
     }

+    .dsh-ts-or-roster, .dsh-ts-or-roster ul {
+      display: flex;
+      align-items: center;
+      flex-wrap: wrap;
+      gap: 5px 9px;
+      max-width: 100%;
+      white-space: normal;
+    }
+
+    .dsh-ts-or-roster strong { color: var(--navy-strong); white-space: nowrap; }
+    .dsh-ts-or-roster ul { list-style: none; margin: 0; padding: 0; gap: 5px; }
+    .dsh-ts-or-roster li {
+      color: var(--ts-brand);
+      background: #eaf5f4;
+      border-radius: 5px;
+      padding: 3px 8px;
+      overflow-wrap: anywhere;
+      max-width: 100%;
+    }
+
+    .dsh-ts-or-roster li.is-pending { color: var(--ts-muted); background: #f1f4f7; }
+    .dsh-ts-table .dsh-ts-or-roster { max-width: 520px; min-width: 210px; }
+
     .dsh-ts-signers {
       display: flex;
       flex-wrap: wrap;
@@ -670,7 +693,7 @@ function __taskStats() {
     const [busy, setBusy] = useState(false);
     const [error, setError] = useState('');
     const review = task.completion.actorSource === 'review';
-    const roster = task.signing.members || [];
+    const roster = rosterMembers(task);
     const person = roster.find(p => p.id === selected);
     const name = review ? task.completion.actor : person?.name || typed.trim();
     const id = review ? task.completion.reviewId : selected;
@@ -700,26 +723,47 @@ function __taskStats() {
       button, alert);
   }

+  function rosterMembers(task) {
+    return task.signing?.members?.length ? task.signing.members : task.candidates || [];
+  }
+
+  function OrRoster({ task, link }) {
+    // The report already de-duplicates assignees by ID. Keep names out of completion attribution.
+    const members = rosterMembers(task);
+    const total = Math.max(task.signing?.total || 0, members.length);
+    const named = members.filter(p => typeof p?.name === 'string' && p.name.trim() && p.name.trim() !== p.id);
+    const pending = total - named.length;
+    return h('div', { className: 'dsh-ts-signing dsh-ts-or-roster' },
+      h('strong', null, total ? '负责人 ' + total + ' 人' : '负责人名单待同步'),
+      total ? h('ul', { 'aria-label': '或签负责人' },
+        named.map(p => h('li', { key:p.id }, p.name)),
+        pending ? h('li', { className:'is-pending' }, pending + ' 人姓名待同步') : null) : null,
+      !task.completion && !task.taskCompletedAt ? h('span', null, '任意 1 人完成即可') : null,
+      link);
+  }
+
   function TaskSigners({ task }) {
     const { signing } = task;
-    if (!signing) return null;
+    const showRoster = task.mode === '或签' || (!signing && task.candidates?.length > 0);
+    if (!signing && !showRoster) return null;
     const owner = window.DongboFeishuTeam.isOwner?.();
-    const completionLink = task.mode === '或签' && taskGuid.test(task.guid) && !task.taskCompletedAt
+    const hasOrGuid = task.mode === '或签' && taskGuid.test(task.guid);
+    const completionLink = hasOrGuid && !task.completion && !task.taskCompletedAt
       ? h('a', { className: 'button tiny secondary', href: completionRoute + task.guid },
         owner ? '或签完成设置' : '确认完成') : null;
+    const roster = showRoster ? h(OrRoster, { task, link:completionLink }) : null;
     if (task.completion) {
       const c = task.completion;
       const actor = c.actor || (c.actorKnown ? '姓名待同步' : '缺少完成人记录');
       const label = {erp:'ERP 本人确认', review:'主账号核对'}[c.actorSource] || '飞书任务记录';
-      const orSign = task.mode === '或签' && taskGuid.test(task.guid);
-      return h('div', { className: 'dsh-ts-signing' }, '完成操作人 ', h('b', null, actor),
+      const receipt = h('div', { className: 'dsh-ts-signing' }, '完成操作人 ', h('b', null, actor),
         c.actorCompletedAt ? h('span', null, ' · 操作时间 ', h('b', null, formatBeijing(c.actorCompletedAt, 19))) : null,
-        c.actor ? h('span', null, ' · ' + label) : orSign && !c.actorKnown ? h('p', null, '仅有整项完成时间，请查看飞书任务动态。') : null,
-        owner && orSign && c.completedAt && ((!c.actor && !c.actorKnown) || c.actorSource === 'review')
+        c.actor ? h('span', null, ' · ' + label) : hasOrGuid && !c.actorKnown ? h('p', null, '仅有整项完成时间，请查看飞书任务动态。') : null,
+        owner && hasOrGuid && c.completedAt && ((!c.actor && !c.actorKnown) || c.actorSource === 'review')
           ? h(ReviewOperator, { key:task.guid + ':' + c.completedAt, task }) : null);
+      return h(React.Fragment, null, roster, receipt);
     }
-    if (completionLink) return h('div', { className: 'dsh-ts-signing' },
-      '任一负责人完成即可结束任务 ', completionLink);
+    if (roster) return roster;
     if (!signing.total) return h('span', { className: 'dsh-ts-signing' }, '暂无负责人名单');
     function stateLabel(person) {
       if (person.state === 'unknown') return '状态未返回';
@@ -987,8 +1031,7 @@ function __taskStats() {
             h('td', { className: 'dsh-ts-task-title' }, taskTitle(task)),
             h('td', null, dueLabel(task)),
             h('td', null, delayLabel(task.delayMs)),
-            h('td', null, task.signing ? h(TaskSigners, { task }) : task.candidates?.length ? h(React.Fragment, null,
-              '任一人 ', task.candidates.map(person => h('span', { className: 'muted', key: person.id }, person.name + ' '))) :
+            h('td', null, task.signing || task.mode === '或签' || task.candidates?.length ? h(TaskSigners, { task }) :
               task.missing?.length ? task.missing.map(person =>
                 h('span', { className: 'dsh-ts-owner', key: person.id }, person.name)) : '—')))))));
   }
ERP_OR_ROSTER_PATCH
repo="$work/repo"
git init -q "$repo"
git rev-parse --path-format=absolute --git-path objects > "$repo/.git/objects/info/alternates"
g() { git -C "$repo" -c core.autocrlf=false "$@"; }
check_files() {
  local old new path
  [[ $(g diff --name-only "$before" "$after") == $'feishu-team-task.js\nindex.html' ]] || fail 'Unexpected file list'
  while read -r old new path; do
    [[ ! -L $path && $(g ls-tree "$before" -- "$path") == '100644 blob '* &&
       $(g ls-tree "$after" -- "$path") == '100644 blob '* ]] || fail "Unexpected type for $path"
    g show "$before:$path" > "$work/$path.old"
    g show "$after:$path" > "$work/$path"
    [[ $(tr -d '\r' < "$work/$path.old" | sha256sum) == "$old "* &&
       $(tr -d '\r' < "$work/$path" | sha256sum) == "$new "* ]] || fail "Unexpected version of $path"
  done <<'ROSTER_DIGESTS'
3c2dfc29f589c71dd98a4c5ca2649728d036f6c0d3489a1eed40fc8ee5a4149f dd44e6a4c2ec7174c50cadbdc64dbf349fac90c917b210272c2e2fe2608a177b feishu-team-task.js
daa1456bb802814f0429109e78b15c4ef6e54717497cc8426d6b33a4d2039f10 8337dfeb097b60f269e69f28f980dbc73bf0f52fd4681265ecfa3f678fb83e0f index.html
ROSTER_DIGESTS
  node --check "$work/feishu-team-task.js"
  echo 'Verified OR roster and cache key. Only two front-end files change.'
}
verify_assets() {
  local asset url
  for asset in index.html feishu-team-task.js; do
    url=$asset
    if [[ $asset == index.html ]]; then url=''; fi
    curl -fsS --max-time 15 --compressed --noproxy '*' --resolve dongbokeji.com:443:127.0.0.1 \
      -H 'Cache-Control: no-cache' "https://dongbokeji.com/$url?v=20261215-roster-1" -o "$work/served"
    cmp -s "$work/$asset" "$work/served" || fail "Stale served asset $asset"
  done
  echo 'Served task page and OR roster verified'
}
if [[ $title == "$subject" ]]; then
  before=$(git rev-parse 'HEAD~1^{tree}')
  after=$(git rev-parse 'HEAD^{tree}')
  check_files
  if [[ $mode != selftest ]]; then verify_server; verify_assets; fi
  echo 'OR ROSTER UPDATE OK. Already installed. No switch needed.'
  exit 0
fi
[[ $mode != verify ]] || fail 'OR roster update not installed'
[[ $mode == selftest || $title == "$original" ]] || fail 'Requires the prior verified receipt update'
before=$(git rev-parse 'HEAD^{tree}')
g read-tree "$before"
# The task script has canonical LF bytes in the preceding release.
g apply --cached --check --whitespace=error "$work/roster.patch"
g apply --cached --whitespace=error "$work/roster.patch"
script_tree=$(g write-tree)
g apply --cached --reverse --whitespace=nowarn "$work/roster.patch"
[[ $(g write-tree) == "$before" ]] || fail 'Inverse patch mismatch'
g read-tree "$script_tree"
g show "$before:index.html" > "$work/home"
"$py" -I - "$work/home" <<'CACHE_KEY'
from pathlib import Path
import sys
path = Path(sys.argv[1])
body = path.read_bytes()
old = b"feishu-team-task.js?v=20261213-receipts-1"
new = b"feishu-team-task.js?v=20261215-roster-1"
if body.count(old) != 1 or new in body:
    raise SystemExit("STOP: unexpected task script version")
path.write_bytes(body.replace(old, new))
CACHE_KEY
blob=$(g hash-object -w --stdin < "$work/home")
g update-index --cacheinfo "100644,$blob,index.html"
after=$(g write-tree)
check_files
branch=codex/local-or-roster-1215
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
verify_assets
echo 'OR ROSTER UPDATE OK. Retain the new backup path. Roll back with bash erp-roster-1215.sh rollback BACKUP_PATH.'
