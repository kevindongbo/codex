#!/usr/bin/env bash
# Execute from a copy outside the application checkout.
set +x
set -Eeuo pipefail
umask 077

branch=${DONGBO_RELEASE_BRANCH:-codex/release-erp-feishu-team-20261205}
source_bundle=${DONGBO_RELEASE_BUNDLE:-}
app=${DONGBO_APP_DIR:-/opt/dongbo/app}
python=${DONGBO_PYTHON:-/opt/dongbo/venv/bin/python}
service=${DONGBO_SERVICE:-dongbo-erp.service}
domain=${DONGBO_DOMAIN:-dongbokeji.com}
backup_root=${DONGBO_BACKUP_DIR:-/opt/dongbo/backups}
db=${DONGBO_DB_NAME:-dongbo_erp}
worker=dongbo-wms-inventory.service
timer=dongbo-wms-inventory.timer
timetable=dongbo-timetable-worker.service
backup=''
old=''
changed=0
repair=0
resume_timetable=0
resume_wms=0
stop_wms_worker=0

fail() { printf '%s\n' "$*" >&2; exit 1; }
git_app() { (trap - ERR INT TERM; umask 022; git -C "$app" "$@"); }
public_build() { (trap - ERR INT TERM; umask 022; cd "$app" && node scripts/build-site.mjs); }

[[ $EUID == 0 ]] || fail 'Run as root.'
[[ -e "$app/.git" && -x "$python" && -f "$app/.env" ]] || fail 'ERP directory, virtualenv or environment file missing.'
[[ "$app" =~ ^/[A-Za-z0-9_./-]+$ && "$python" =~ ^/[A-Za-z0-9_./-]+$ ]] || fail 'Use absolute service paths without spaces.'
[[ "$service" =~ ^[A-Za-z0-9_.-]+\.service$ && "$domain" =~ ^[A-Za-z0-9.-]+$ && "$db" =~ ^[A-Za-z0-9_-]+$ ]] || fail 'Invalid service, domain or database setting.'
for cmd in git node runuser pg_dump pg_restore psql nginx curl systemctl systemd-run flock sha256sum; do
  command -v "$cmd" >/dev/null || fail "Missing command: $cmd"
done
exec 9>/run/lock/dongbo-erp-release.lock
flock -n 9 || fail 'Another ERP release is running.'
[[ -z "$(git_app status --porcelain --untracked-files=no)" ]] || fail 'Tracked changes exist in the server checkout.'
case "$(git_app remote get-url origin)" in
  https://github.com/kevindongbo/codex.git|https://github.com/kevindongbo/codex|git@github.com:kevindongbo/codex.git) ;;
  *) fail 'Unexpected GitHub repository.' ;;
esac
service_user=$(systemctl show "$service" -p User --value)
[[ "$service_user" =~ ^[a-zA-Z0-9_-]+$ && "$service_user" != root ]] || fail 'Expected a non-root ERP service account.'
[[ "$(systemctl show "$service" -p WorkingDirectory --value)" == "$app/backend" ]] || fail 'Unexpected service working directory.'
configured_env_files=$(systemctl show "$service" -p EnvironmentFiles --value)
env_files=()
has_app_env=0
env_file_pattern='^(/[A-Za-z0-9_./-]+) \(ignore_errors=(yes|no)\)$'
while IFS= read -r entry; do
  [[ "$entry" =~ $env_file_pattern ]] || fail 'Unexpected service EnvironmentFiles format.'
  path=${BASH_REMATCH[1]}
  if [[ "$path" == "$app/.env" ]]; then has_app_env=1; fi
  if [[ ${BASH_REMATCH[2]} == yes ]]; then path="-$path"; fi
  env_files+=("--property=EnvironmentFile=$path")
done <<< "$configured_env_files"
((has_app_env)) || fail 'Expected the ERP service to load the existing application environment file.'
if systemctl is-active --quiet "$timetable"; then resume_timetable=1; fi
if systemctl is-active --quiet "$timer"; then resume_wms=1; fi
if systemctl is-active --quiet "$worker"; then stop_wms_worker=1; fi

manage_as() {
  local user=$1
  shift
  systemd-run --quiet --wait --pipe --collect "--uid=$user" "--working-directory=$app/backend" "${env_files[@]}" "$@"
}

health() {
  local attempt
  for attempt in {1..30}; do
    if curl --fail --silent --show-error --max-time 3 --resolve "$domain:443:127.0.0.1" \
      "https://$domain/api/health/" 2>/dev/null |
      "$python" -c 'import json,sys; x=json.load(sys.stdin); sys.exit(not(x.get("status")=="ok" and x.get("database")=="ok"))' 2>/dev/null; then
      return 0
    fi
    sleep 1
  done
  return 1
}

verify_assets() {
  local asset expected actual path
  local assets=(index.html app.js team.js styles.css)
  if git_app cat-file -e "$1:market-profit.js" 2>/dev/null; then
    assets+=(market-profit.js)
  fi
  if git_app cat-file -e "$1:feishu-team.js" 2>/dev/null; then
    assets+=(feishu-team.js feishu-team-task.js feishu-team-attendance.js feishu-team-react.js feishu-team-react-dom.js)
  fi
  for asset in "${assets[@]}"; do
    path=$asset
    [[ "$asset" != index.html ]] || path=''
    expected=$(sha256sum "$app/$asset")
    actual=$(curl -fsS --max-time 15 --compressed --resolve "$domain:443:127.0.0.1" \
      -H 'Cache-Control: no-cache' "https://$domain/$path?release=$1" | sha256sum) || return 1
    [[ "${expected%% *}" == "${actual%% *}" ]] || return 1
  done
}

stop_services() {
  if ((resume_wms)); then systemctl stop "$timer" || return 1; fi
  if ((resume_wms || stop_wms_worker)); then systemctl stop "$worker" || return 1; fi
  if ((resume_timetable)); then systemctl stop "$timetable" || return 1; fi
  systemctl stop "$service"
}

start_services() {
  systemctl start "$service" || return 1
  health && verify_assets "$1" || return 1
  if ((resume_timetable)); then systemctl start "$timetable" || return 1; fi
  if ((resume_wms)); then systemctl start "$timer" && systemctl is-active --quiet "$timer" || return 1; fi
}

recover() {
  local rc=$1
  trap - ERR
  trap '' INT TERM
  set +e
  printf 'Deployment failed. Backup: %s\n' "${backup:-not created}" >&2
  if ((repair)); then
    if stop_services && { ((!changed)) || { git_app switch --detach "$old" && public_build; }; } && start_services "$old"; then
      printf 'Previous application verified: %s\n' "$old" >&2
    else
      printf 'Automatic recovery could not verify the previous application.\n' >&2
    fi
  fi
  exit "$rc"
}

trap_recovery() {
  trap 'recover "$?"' ERR
  trap 'recover 130' INT
  trap 'recover 143' TERM
}

rollback() {
  backup=$(realpath -e -- "${1:?pass the deployment backup directory}")
  [[ "$backup" == "$(realpath -e -- "$backup_root")"/jacstar-wms-* ]] || fail 'Unexpected backup directory.'
  local previous target
  previous=$(cat "$backup/previous-sha.txt")
  target=$(cat "$backup/target-sha.txt")
  [[ "$previous" =~ ^[0-9a-f]{40}$ && "$target" =~ ^[0-9a-f]{40}$ ]] || fail 'Backup does not contain valid revisions.'
  [[ "$(git_app rev-parse HEAD)" == "$target" ]] || fail 'Current revision differs from the recorded deployment.'
  git_app merge-base --is-ancestor "$previous" "$target"
  nginx -t
  old=$target
  repair=1
  trap_recovery
  stop_services
  changed=1
  git_app switch --detach "$previous"
  public_build
  start_services "$previous"
  trap - ERR INT TERM
  printf 'Restored application %s. Database backup retained in %s.\n' "$previous" "$backup"
}

if [[ "${1:-}" == rollback ]]; then
  rollback "${2:-}"
  exit
fi

preflight=0
configure_feishu=0
if [[ ${1:-} == check ]]; then preflight=1; shift; fi
if [[ ${1:-} == feishu ]]; then configure_feishu=1; shift; fi
target=${1:-}
[[ "$target" =~ ^[0-9a-f]{40}$ ]] || fail 'Pass the full reviewed commit SHA.'
if [[ -n "$source_bundle" ]]; then
  [[ "$source_bundle" == /* && -r "$source_bundle" ]] || fail 'The release bundle must be an absolute readable path.'
  git_app bundle verify "$source_bundle"
  git_app fetch "$source_bundle" "$branch"
else
  git_app fetch origin "$branch"
fi
[[ "$(git_app rev-parse FETCH_HEAD)" == "$target" ]] || fail 'Source SHA differs from the specified SHA.'
old=$(git_app rev-parse HEAD)
git_app merge-base --is-ancestor "$old" "$target" || fail 'Server checkout has diverged. Reconcile branches before deploying.'
git_app merge-base --is-ancestor c82daec7f6a3ee733e9be396e3dc05d79f6f3f97 "$old" || fail 'This package requires the reviewed catalog release or an ancestor of this release after it.'
node -e 'if (typeof fetch !== "function" || typeof AbortSignal.timeout !== "function") process.exit(1)' || fail 'Node.js 18 or newer is required by Feishu Team.'
git_app diff --quiet "$old" "$target" -- backend/requirements.txt backend/apps/erp/migrations || fail 'Dependencies or migrations changed. Review this upgrade path separately.'
nginx -t
health
manage_as "$service_user" "$python" manage.py migrate --check
db_info=$(manage_as "$service_user" "$python" manage.py shell -c \
  'from django.db import connection; d=connection.settings_dict; assert connection.vendor=="postgresql" and d.get("HOST","") in ("","localhost","127.0.0.1","/var/run/postgresql") and str(d.get("PORT") or "5432")=="5432"; c=connection.cursor(); c.execute("SELECT current_database(), current_user"); print(" ".join(c.fetchone()))')
read -r live_db db_role <<< "$(printf '%s\n' "$db_info" | tail -n 1)"
[[ "$live_db" == "$db" && "$db_role" =~ ^[A-Za-z0-9_-]+$ ]] || fail 'Application database or role does not match deployment settings.'
if ((preflight)); then
  printf 'Preflight verified. Current: %s\nTarget: %s\n' "$old" "$target"
  exit 0
fi
if ((configure_feishu)); then
  config_helper=$(mktemp)
  if ! git_app show "$target:backend/apps/erp/feishu_settings.py" > "$config_helper" ||
     ! "$python" "$config_helper" configure --service "$service"; then
    rm -f -- "$config_helper"
    fail 'Feishu configuration was not verified. The ERP release was not switched.'
  fi
  rm -f -- "$config_helper"
fi
if [[ "$old" == "$target" ]] && ((!configure_feishu)); then
  verify_assets "$target"
  printf 'ERP release already active: %s\n' "$target"
  exit 0
fi

install -d -m 0700 "$backup_root"
backup=$(mktemp -d "$backup_root/jacstar-wms-XXXXXXXX")
printf '%s\n' "$old" > "$backup/previous-sha.txt"
printf '%s\n' "$target" > "$backup/target-sha.txt"
git_app archive "$old" > "$backup/previous-code.tar"
install -m 0700 -- "${BASH_SOURCE[0]}" "$backup/rollback.sh"
runuser -u postgres -- pg_dump --format=custom --dbname="$db" > "$backup/database.dump"
pg_restore --list "$backup/database.dump" >/dev/null
printf 'Backup verified: %s\n' "$backup"

repair=1
trap_recovery
stop_services
changed=1
git_app switch --detach "$target"
public_build
manage_as "$service_user" "$python" manage.py check
manage_as "$service_user" "$python" manage.py makemigrations --check --dry-run
manage_as "$service_user" "$python" manage.py migrate --check
start_services "$target"
if ((configure_feishu)); then
  "$python" "$app/backend/apps/erp/feishu_settings.py" check-service --service "$service"
fi
trap - ERR INT TERM
printf 'Verified ERP release %s\nBackup: %s\n' "$target" "$backup"
printf 'Rollback: sudo bash %q rollback %q\n' "$backup/rollback.sh" "$backup"
