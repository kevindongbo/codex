#!/usr/bin/env bash
# Dongbo ERP · OR receipts + US quick estimate. Offline patch, no fetch from GitHub.
set +x
set -Eeuo pipefail
umask 077
export LC_ALL=C
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_OBJECT_DIRECTORY GIT_ALTERNATE_OBJECT_DIRECTORIES
unset DONGBO_APP_DIR DONGBO_PYTHON DONGBO_SERVICE DONGBO_DOMAIN DONGBO_BACKUP_DIR DONGBO_DB_NAME
mode=${1:-check}
app=/opt/dongbo/app
py=/opt/dongbo/venv/bin/python
runner=deploy/jacstar-wms-release.sh
runner_blob=74904cc40713b70b113fc5acc2bd60019f825009
known=5465b8e7129296e6e551249ff67c9962f97be7a2
confirm=backend/apps/erp/feishu_or_sign_confirm.py
csrf_sha=11ff7631a6e4be9c81aed08e8634304edc3d5cde0cc8e097c089d094fdc7d736
prefix=/etc/systemd/system/dongbo-erp-or-sign
service=dongbo-erp-or-sign.service
timer=dongbo-erp-or-sign.timer
stamp='# Dongbo managed OR entry 20261213 v1'
fail() { printf 'STOP  %s\n' "$*" >&2; exit 1; }
digest() { sha256sum "$1" | cut -d' ' -f1; }
help_text() {
  echo 'sudo bash erp-update.sh check | apply | verify | inspect TASK_GUID | preview YYYY-MM-DD'
  echo 'sudo bash erp-update.sh auto-on | auto-off | restore-preview | restore | rollback BACKUP_DIR'
  echo 'bash erp-update.sh selftest PATH_TO_BASE_GIT_CHECKOUT'
}
case "$mode" in
  help|-h|--help) help_text; exit 0 ;;
  selftest) [[ $# == 2 ]] || fail 'Pass a local reference checkout'; app=$(cd "$2" && pwd); py=python ;;
  inspect|preview|rollback) [[ $# == 2 ]] || fail 'Missing or extra argument' ;;
  check|apply|verify|auto-on|auto-off|restore-preview|restore) (( $# <= 1 )) || fail 'Unexpected argument' ;;
  *) help_text; exit 2 ;;
esac
if [[ "$mode" != selftest ]]; then
  [[ $EUID == 0 ]] || fail 'Use sudo bash'
  exec 8>/run/lock/dongbo-or-us-update.lock
  flock -n 8 || fail 'Another copy is running'
fi
[[ -d "$app" && -e "$app/.git" ]] || fail 'Missing ERP checkout'
cd "$app"
[[ $(git rev-parse "HEAD:$runner") == "$runner_blob" && $(git hash-object "$runner") == "$runner_blob" ]] || fail 'Release runner mismatch'
[[ -f "$confirm" && ! -L "$confirm" ]] || fail 'Missing previous HTTPS confirmation fix'
[[ $(tr -d '\r' < "$confirm" | sha256sum | cut -d' ' -f1) == "$csrf_sha" ]] || fail 'Previous Feishu confirmation file differs. No overwrite.'
if [[ "$mode" != selftest ]]; then
  [[ -x $py && -f .env ]] || fail 'ERP environment unavailable'
  [[ $(systemctl show dongbo-erp.service -p WorkingDirectory --value) == "$app/backend" ]] || fail 'Wrong service checkout'
  user=$(systemctl show dongbo-erp.service -p User --value)
  [[ $user =~ ^[a-zA-Z0-9_-]+$ && $user != root ]] || fail 'Unexpected ERP user'
  group=$(id -gn "$user")
  [[ $group =~ ^[a-zA-Z0-9_-]+$ ]] || fail 'Unexpected ERP group'
  case "$(git remote get-url origin)" in
    https://github.com/kevindongbo/codex.git|https://github.com/kevindongbo/codex|git@github.com:kevindongbo/codex.git) ;;
    *) fail 'Wrong application origin' ;;
  esac
fi

manage() {
  local -a args=("--uid=$user" "--gid=$group" "--working-directory=$app/backend" "-p" "EnvironmentFile=$app/.env")
  if [[ -f /etc/dongbo-erp/feishu-team.json ]]; then
    args+=("-p" "LoadCredential=feishu-team.json:/etc/dongbo-erp/feishu-team.json")
  fi
  systemd-run --quiet --wait --pipe --collect "${args[@]}" "$py" -B manage.py "$@"
}
live_health() {
  systemctl is-active --quiet dongbo-erp.service
  curl -fsS --max-time 8 --noproxy '*' --resolve dongbokeji.com:443:127.0.0.1 https://dongbokeji.com/api/health/ |
    "$py" -c 'import sys,json; v=json.load(sys.stdin); sys.exit(0 if v.get("status")=="ok" and v.get("database")=="ok" else 1)'
}
new_version() {
  [[ -f backend/apps/erp/management/commands/erp_or_sign.py && -f backend/apps/erp/us_estimate.py ]] ||
    fail 'Install this version before using this command'
  grep -q '20261213-quick-1' index.html || fail 'Wrong frontend version'
}
owned() {
  [[ -f $1 && ! -L $1 && $(head -n1 "$1") == "$stamp" ]] || fail "Unrecognized file $1"
}
disabled() {
  if systemctl is-active --quiet "$timer" || systemctl is-enabled --quiet "$timer" 2>/dev/null; then
    fail 'Run auto-off first'
  fi
  if systemctl is-active --quiet "$service"; then fail 'A previous task update is finishing, retry later'; fi
}
case "$mode" in
  verify)
    new_version
    live_health
    manage check
    manage migrate --check
    manage check_account_market_release
    for file in app.js market-profit.js team.js feishu-team-task.js styles.css index.html; do
      path="$file"; [[ $file == index.html ]] && path=''
      actual=$(curl -fsS --compressed --max-time 12 --noproxy '*' --resolve dongbokeji.com:443:127.0.0.1 "https://dongbokeji.com/$path?release=20261213" | sha256sum | cut -d' ' -f1)
      [[ $actual == "$(digest "$file")" ]] || fail "Static asset mismatch: $file"
    done
    echo 'ERP + database + static assets + synthetic quote comparison OK'
    exit ;;
  inspect)
    new_version
    [[ "$2" =~ ^[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$ ]] || fail 'Use a task UUID'
    manage erp_or_sign --guid "$2"
    exit ;;
  preview)
    new_version
    [[ "$2" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}$ ]] || fail 'Expected YYYY-MM-DD'
    since=$(TZ=Asia/Shanghai date -d "$2 00:00:00" +%s000)
    manage erp_or_sign --since-ms "$since"
    exit ;;
  auto-on)
    new_version
    live_health
    [[ -f /etc/dongbo-erp/feishu-team.json ]] || fail 'Expected Feishu credential store'
    if [[ -e $prefix.service || -e $prefix.timer ]]; then
      owned "$prefix.service"; owned "$prefix.timer"
      if systemctl is-active --quiet "$timer"; then echo 'Already on'; exit; fi
      fail 'Run auto-off before re-enabling'
    fi
    since=$(date +%s000)
    manage erp_or_sign --since-ms "$since"
    [[ ! -L $prefix.service && ! -L $prefix.timer ]] || fail 'Unexpected systemd symlink'
    work=$(mktemp -d)
    trap 'rm -rf -- "$work"' EXIT
    cat > "$work/$service" <<UNIT
$stamp
[Unit]
Description=Register new Feishu OR task confirmation links
After=network-online.target dongbo-erp.service
[Service]
Type=oneshot
User=$user
Group=$group
WorkingDirectory=$app/backend
EnvironmentFile=$app/.env
LoadCredential=feishu-team.json:/etc/dongbo-erp/feishu-team.json
ExecStart=$py -B manage.py erp_or_sign --since-ms $since --limit 20 --apply
NoNewPrivileges=true
UMask=0077
TimeoutStartSec=240
UNIT
    cat > "$work/$timer" <<UNIT
$stamp
[Unit]
Description=Check for new Feishu OR tasks
[Timer]
OnActiveSec=10s
OnUnitInactiveSec=60s
AccuracySec=5s
[Install]
WantedBy=timers.target
UNIT
    install -m 0644 "$work/$service" "$prefix.service"
    install -m 0644 "$work/$timer" "$prefix.timer"
    systemctl daemon-reload
    systemctl enable --now "$timer"
    systemctl is-active "$timer"
    echo "Only new tasks since $since. Inspect with journalctl -u $service"
    exit ;;
  auto-off)
    if [[ -f $prefix.timer ]]; then owned "$prefix.timer"; systemctl disable --now "$timer"; fi
    disabled
    for unit in "$prefix.timer" "$prefix.service"; do
      if [[ -f $unit ]]; then owned "$unit"; rm -- "$unit"; fi
    done
    systemctl daemon-reload
    echo 'Stopped. Existing links have not been modified.'
    exit ;;
  restore-preview|restore)
    new_version
    disabled
    flags=()
    [[ $mode == restore-preview ]] || flags=(--apply)
    manage erp_or_sign --restore --limit 50 "${flags[@]}"
    exit ;;
  rollback)
    disabled
    backup=$(realpath -e -- "$2")
    [[ $backup =~ ^/opt/dongbo/backups/jacstar-wms-[a-zA-Z0-9]+$ ]] || fail 'Unexpected backup'
    [[ -f $backup/target-sha.txt && $(cat "$backup/target-sha.txt") == "$(git rev-parse HEAD)" ]] || fail 'Backup mismatch'
    [[ $(git log -1 --format=%s) == 'Dongbo ERP OR receipts and US quick estimate 20261213' ]] || fail 'Wrong release'
    work=$(mktemp -d)
    trap 'rm -rf -- "$work"' EXIT
    cp "$runner" "$work/runner.sh"
    bash "$work/runner.sh" rollback "$backup"
    exit ;;
esac
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
repo="$work/repo"
git init -q "$repo"
git rev-parse --path-format=absolute --git-path objects > "$repo/.git/objects/info/alternates"
g() { git -C "$repo" -c core.autocrlf=false -c core.whitespace=cr-at-eol "$@"; }
base=$(git rev-parse HEAD)
git diff --cached --quiet || fail 'Uncommitted staged changes'
dirty=$(git diff --name-only)
[[ -z $dirty || $dirty == "$confirm" ]] || fail 'Other tracked paths have local modifications'
g read-tree "$base"
if [[ -n $dirty ]]; then
  obj=$(g hash-object -w -- "$app/$confirm")
  g update-index --cacheinfo "100644,$obj,$confirm"
fi
before=$(g write-tree)
base64 -d <<'PAYLOAD' | gzip -dc > "$work/changes.patch"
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
EaCmyhs0EXG0xqZIGBSTPah1FvPlLJAeNY5Wnc+w32K7h3KJSEdC2QrwNL7w+qM//Grrwwsbr3+sMlOLdIoylRWnvjJmZ3kv
rj94i/NeQd2N5/8wev+yiP+Q5WM6tQXGoW72l+lqcFdQXRKsfaSbnSNIAMFPyG7UV4eoU2mfRv1Ze+jCiteX4TTpJaQ2JahO
40bSeo+J2OwscZfsGVRD5nP7GoRzs8SGUy0M19m2kljOmIorj9HvOl117WMN1Qz16gTbJ61MIpI2WpUZqJbLJPXVgPPBbsvD
7ztozET/ODgiXF+AWR8paqRcrTM24lhiV0u8CnEAAiW9rAPsllLiDQ9uKcT1Yi+CqmQxoJLbgYciRV4mmBHSHGUVW6PSB8j/
YS0uvtvIZoJfpxHbVF6azfu/2rx//p9nn9+48+fND38jsqn85tLo8jVkZK99/Oj8la8eXMgaW+f/DiPF+CMNJGEpSKWskdTH
n7omwLghripQEuIuhQQzfB3tysDVGJOWHkNQ2rrzEkgBsM237tznLBKbH95/9Ob7csvHIgSz7bP3e7SZ1DQ1X5CeJMX+XGaB
FGapyQzs2L4WY0yLSKUx5ijU86iGfQRCKmPy7bSHqz10ScY+0FkUQ5vrJAVI72tUqHZg10WPjW6MiJLp9aOG+W4hKtJG8C2r
2gThOiCJ/hgHG9baj1t4LzcWpdEVF7jh/WwY+SXOA+2utiAifC3/LV5v4bGlc3+hbNgm8ajoDuOcnhfBksLMkRI/OdDE7+0U
U95OdPhKhrWuJ1UgzpAqrYVWhuEu6XrUhvLr9VgfgLaX8ODEJNKk3kl4vaIg6LEKglPwGAViMINpqaPdY3xjWdRGYWiq8kQk
c4VOOY5KmCSGGiA8NhLgmkxVjX1kwo5ZojdvKI+lKGqNl4MImOK8CSxLyk/2JjlY0RxmQPIeXyS88xMxTJH0/q82X33RiIWo
LEsUMeahjBjmCUYNAsZHjddm6bp5lR87ckgK3ONHLUfs9PtixM3Y1md/3/ryPO2XNWTyXkFquPnSpxtnnzfOYD5tpIFDt44K
27Uo6o5hKgQsbwR7amPDJSjSBS2L/k9hWDZjm3/5AG3O79xYv/+pcQb7wAGO3v/r1ic3jTOyM3pHBy6rjYwz1PVahJpSVplW
AfrLW6MLLwoVGC0q940dfva39S/f2bz2Jq43xboCK8y+vvj1yh3OKa6PQWVL1xY0JXTl46JHplciw2k8uvK6Gh+yKO+d3fj9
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
wHoc3ngJQiPwW2FQ32mmttkFqR3TIXpgMOJOpIm4r+Gkht56zbForRUah8Eain4zrY9BaB1AClOVdI0Nk+Y7uFh6AXovVy9g
4WXng9mBY67Oknn4py4c8RFvBQdiWc1CtZqrWFY1l7GrWdspNZ2CaaFcVspWTeA4KlYFnS0KVr6QzTq2ZZbztpPNO7kchqk3
M+VMsVlpFKpWKV9t5LJ+DiSqZ2Y7or7gBimVCrhB8E8hR9Hnww4dSkad7hpYAGTALOxnJCDn2Q4OsG47u3YQSAxcTFXvKNn6
DwsngATbzWEfQxNSwegOjEXm/h26U6oLpyHm1QEZZIGuHIjHk7t8pdG3yOZbO/AW7MmFG0P3NFlMvwsPvqJNYjP9pR1koKk4
sdITm2Y/Bkwmo3l50A1Vlu7wUDPiXDLurw3cAjnlU22XLwBIy4vXfvELOFh95QGELutuqSLw3B070TNqe4xeGu2kNbTQMBT9
w1QeSTTavdGjhZXkDvaS+zv2T1BOD/qt1YS/QbLKjm2OPxy0oUU5HlHbdE93LA813GFjFW98k6igJgocZW+gdxHf+M37j66e
3fryTbwQ79690Wc32Vnkqwe/j0M/cZG75LO/bfz+5ub1l8P+LCjHkLKK3WSgjY3f3vnn2UtxY4bhM2PE/3n2MrS38dH77EQz
+vhF1NCfuzm6fWML///j0cNr/zz7glxFdhtE7EJg7ZRQ2wnQwT8nYXm6J9PCAynBk0omBSOn2hB4mcALa5K7FN5puEaZ/z0Y
ARhPmkBuRPtPdTvLja64SAK2s7z4KhGnm3rncIJ8Hx7ekAKznOv2ZxHZ5uIpvVF5eSgAE13o4ykObjfOiIt15rXVGELPdYHS
CH3xCBwcbEoKnvCzHBbyt/a+wXwIVzQ/qpS4UtqBISAwjDWtlTUPGIacuUzbBDOmSD2vyJphYeozIwHy5hkPpA5sLtfFuxh3
KbALEmAIleGajubk64N3jJN3z15jJRHvIdDIFWg+Tp/jMEwukARIoPDq2ymN4WBAexbq8jM1gDtr3ntBui0kZPIdyE6d0zBG
aMQ2+6fj6J7vUiDCfBS+KUB1O/uBqTo+zzsLhxbcQrxtaNVwt4hNdIk9rxnFFeIhenN9ibU4Dbdn4phxqikjbiCi0JhTDC9Z
2atgo3Gz7dLEtZna7srswJ2VaOStNvbB97J73fBAR6+8OLryN7WD40m9Ts8rPTp3YePia6MHZyPpgGhLc9RDzfOHr41evcx3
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
PAYLOAD
[[ $(digest "$work/changes.patch") == '6997755450488d51ed2e4bd03dd54d8de98193da20fd14c985b7736ac19fb75a' ]] || fail 'Corrupt patch'
g apply --cached --check --whitespace=nowarn "$work/changes.patch"
g apply --cached --whitespace=nowarn "$work/changes.patch"
tree=$(g write-tree)
g diff --stat "$before" "$tree"
[[ $(g diff --name-only "$before" "$tree" | wc -l) == 20 ]] || fail 'Unexpected change count'
while read -r expected file; do
  [[ -n $file && ! -L $file ]] || fail "Unsafe target $file"
  if ! git ls-files --error-unmatch -- "$file" >/dev/null 2>&1 && [[ -e $file ]]; then fail "Local file at $file"; fi
  g show "$tree:$file" > "$work/sample"
  actual=$(tr -d '\r' < "$work/sample" | sha256sum | cut -d' ' -f1)
  if [[ $actual != "$expected" ]]; then
    [[ $base == "$known" && $file == backend/apps/erp/feishu_node/tasks.mjs ]] ||
      fail "Different code at $file. Keep local changes and reconcile before release."
    echo "Preserving the server's independent task sync changes outside the patch."
  fi
  case "$file" in
    *.js|*.mjs) cp "$work/sample" "$work/${file##*/}"; node --check "$work/${file##*/}" ;;
    *.py) "$py" -I -c 'import ast,sys; ast.parse(open(sys.argv[1],encoding="utf-8-sig").read())' "$work/sample" ;;
  esac
done <<'MANIFEST'
e223a295018cc5c0a9f75fd94434489f934f30f9af46267b34f1bc9223d35228 app.js
78d6f926d26ca3d2116d1fda029282b08f433108873549b1fad4dae32ac11b8c backend/apps/erp/feishu_node/tasks.mjs
4763e03507ff90551c3d23ebf7bad14baeac4dd08eb143a8cca3104bef552c48 backend/apps/erp/feishu_or_sign.py
5b34e97809dd56015e03d58b73ea7a051f89cd1b8af8dafc6c4748f0ba9fd452 backend/apps/erp/feishu_receipts.py
9c67ecfcd53e682f122a71419866ddc46af886be0e9a2caa52b2e0db3b9ebe34 backend/apps/erp/feishu_signature_store.py
19d6eb08c64cbbfccbb37f8110adec02abf84d9d2685ad16e99e5d06c685e99e backend/apps/erp/feishu_task_oauth.py
2841ff8531c550ba7971d5841aab10d5320918a9ca24d1a8e3da5539088607eb backend/apps/erp/feishu_team.py
2eb1f824ade9ec725350dc12ebf004adb1548fe6c65b0334eb5a3f533080b845 backend/apps/erp/management/commands/check_account_market_release.py
c52d37238971944d1da6ae620a5f262550371b1688722557ffbc343c4fe9025a backend/apps/erp/management/commands/erp_or_sign.py
aab685303244fe443130305ef1d361096be3b12697e4f16d2d10e2a63057c14a backend/apps/erp/market_calculator.py
57e8e9200ff51f45ad1e1943b562ef8685dbf7c5be785385315326b2adb7f6c7 backend/apps/erp/market_views.py
0de09afe8c32165dc7b0980252f2cb58ac690d5c8c2af87b0cb29c6f0cca742d backend/apps/erp/templates/erp/feishu_or_sign_confirm.html
3d84ad5aab0a77e9eb2f9dce91e55ba6ff1f4fb75c8cceed32806e83d94eb33e backend/apps/erp/us_estimate.py
ef9ec5f957b7f851727eb2b080ecfdba4a5ce0b57035e1ef3283dbd11144450e backend/apps/erp/views.py
4905916649a43f04641df7c29b5822e8ad1020bb9ac74af421a72f5a3c156ca7 backend/apps/erp/wms_orders.py
3c2dfc29f589c71dd98a4c5ca2649728d036f6c0d3489a1eed40fc8ee5a4149f feishu-team-task.js
daa1456bb802814f0429109e78b15c4ef6e54717497cc8426d6b33a4d2039f10 index.html
293dea336cef7e512b466ff42e49fb81ee733193e8e0d132800cae12bc53e1da market-profit.js
20dc5952e20751d66f41b6e6c79736a5bcaec892247a11866c9f7a9e71b72cc0 styles.css
6a95c14b4b7bd59a31454f933c23e33b89417254e6bc63a1584b7cdb8f7d61bd team.js
MANIFEST
g apply --cached --reverse --whitespace=nowarn "$work/changes.patch"
[[ $(g write-tree) == "$before" ]] || fail 'Reverse patch differs from previous source'
echo "Patch and inverse verified for $base"
if [[ "$mode" == selftest ]]; then
  trial=$(g -c user.name='ERP Offline' -c user.email=test@localhost commit-tree "$tree" -p "$base" -m 'Offline bundle test')
  g update-ref refs/heads/erp-test "$trial"
  g bundle create "$work/test.bundle" refs/heads/erp-test "^$base"
  git bundle verify "$work/test.bundle"
  git init -q "$work/reader"
  git rev-parse --path-format=absolute --git-path objects > "$work/reader/.git/objects/info/alternates"
  git -C "$work/reader" fetch -q "$work/test.bundle" erp-test
  [[ $(git -C "$work/reader" rev-parse 'FETCH_HEAD^{tree}') == "$tree" ]] || fail 'Bundle tree mismatch'
  echo 'Offline bundle, fetch and target tree OK'
  exit 0
fi
live_health
manage check
manage migrate --check
nginx -t
if [[ "$mode" == check ]]; then
  echo 'CHECK OK. No restart, code switch, schema migration or task edit.'
  exit 0
fi
[[ $mode == apply ]] || fail 'Unknown mode'
disabled
exec 9>/run/lock/dongbo-erp-release.lock
flock -n 9 || fail 'Another ERP deployment is running'
[[ $(git rev-parse HEAD) == "$base" && $(git diff --name-only) == "$dirty" ]] || fail 'Checkout changed during preparation'
git diff --cached --quiet || fail 'Index changed during preparation'
cp "$runner" "$work/runner.sh"
if [[ -n $dirty ]]; then
  [[ $(digest "$confirm") == "$csrf_sha" ]] || fail 'Confirmation fix changed'
  install -d -m 0700 /opt/dongbo/backups
  pre=$(mktemp -d /opt/dongbo/backups/erp-or-https-XXXXXXXX)
  cp "$confirm" "$pre/feishu_or_sign_confirm.py"
  git diff --binary -- "$confirm" > "$pre/previous-hotfix.patch"
  echo "$base" > "$pre/original-head.txt"
  git switch --detach "$base"
  git -c user.name='ERP Release' -c user.email=release@localhost commit --only -m 'Record prior Feishu HTTPS form repair before ERP update' -- "$confirm"
  base=$(git rev-parse HEAD)
  echo "Original HTTPS fix preserved at $pre"
fi
[[ $(git rev-parse 'HEAD^{tree}') == "$before" ]] || fail 'Baseline changed'
target=$(g -c user.name='ERP Release' -c user.email=release@localhost commit-tree "$tree" -p "$base" -m 'Dongbo ERP OR receipts and US quick estimate 20261213')
branch=codex/local-erp-or-us-20261213
g update-ref "refs/heads/$branch" "$target"
g bundle create "$work/release.bundle" "refs/heads/$branch" "^$base"
git bundle verify "$work/release.bundle"
export DONGBO_RELEASE_BRANCH="$branch" DONGBO_RELEASE_BUNDLE="$work/release.bundle"
flock -u 9
exec 9>&-
bash "$work/runner.sh" "$target"
