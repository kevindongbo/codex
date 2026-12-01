#!/usr/bin/env bash
# Execute from a copy outside the application checkout.
set +x
set -Eeuo pipefail
umask 077

branch=codex/release-jacstar-wms-inventory-20261201
app=${DONGBO_APP_DIR:-/opt/dongbo/app}
python=${DONGBO_PYTHON:-/opt/dongbo/venv/bin/python}
service=${DONGBO_SERVICE:-dongbo-erp.service}
domain=${DONGBO_DOMAIN:-dongbokeji.com}
backup_root=${DONGBO_BACKUP_DIR:-/opt/dongbo/backups}
db=${DONGBO_DB_NAME:-dongbo_erp}
worker=dongbo-wms-inventory.service
timer=dongbo-wms-inventory.timer
config=/etc/dongbo/jfwms.env
timetable=dongbo-timetable-worker.service
dropin="/etc/systemd/system/$service.d/60-jfwms.conf"
backup=''
old=''
changed=0
repair=0
resume_timetable=0

fail() { printf '%s\n' "$*" >&2; exit 1; }
git_app() { (umask 022; git -C "$app" "$@"); }
public_build() { (umask 022; cd "$app"; node scripts/build-site.mjs); }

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
[[ "$(systemctl show "$service" -p EnvironmentFiles --value)" == *"$app/.env"* ]] || fail 'Unexpected service environment file.'
env_files=("--property=EnvironmentFile=$app/.env")
if [[ -f /etc/dongbo/scheduling.env ]]; then env_files+=("--property=EnvironmentFile=/etc/dongbo/scheduling.env"); fi
env_files+=("--property=EnvironmentFile=-$config")
if systemctl is-active --quiet "$timetable"; then resume_timetable=1; fi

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
  for asset in index.html app.js styles.css; do
    path=$asset
    [[ "$asset" != index.html ]] || path=''
    expected=$(sha256sum "$app/$asset")
    actual=$(curl -fsS --max-time 15 --compressed --resolve "$domain:443:127.0.0.1" \
      -H 'Cache-Control: no-cache' "https://$domain/$path?release=$1" | sha256sum) || return 1
    [[ "${expected%% *}" == "${actual%% *}" ]] || return 1
  done
}

stop_sync() {
  if [[ -f "/etc/systemd/system/$timer" ]]; then systemctl disable --now "$timer"; fi
  if [[ -f "/etc/systemd/system/$worker" ]]; then systemctl stop "$worker"; fi
}

start_web() {
  systemctl start "$service" || return 1
  if ((resume_timetable)); then systemctl start "$timetable" || return 1; fi
  health
}

recover() {
  local rc=$?
  trap - ERR
  set +e
  printf 'Deployment failed. Backup: %s\n' "${backup:-not created}" >&2
  if ((repair)); then
    stop_sync
    systemctl stop "$service"
    if ((resume_timetable)); then systemctl stop "$timetable"; fi
    if ((!changed)) || { git_app switch --detach "$old" && public_build; }; then
      if start_web; then printf 'Previous application verified: %s\n' "$old" >&2; fi
    fi
  fi
  exit "$rc"
}

install_units() {
  install -d -m 0755 "/etc/systemd/system/$service.d"
  umask 022
  cat > "$dropin" <<EOF
[Service]
EnvironmentFile=-$config
EOF
  cat > "/etc/systemd/system/$worker" <<EOF
[Unit]
Description=Dongbo ERP JFWMS inventory reconciliation
After=network-online.target
Wants=network-online.target

[Service]
Type=oneshot
User=$service_user
WorkingDirectory=$app/backend
EnvironmentFile=$app/.env
EnvironmentFile=-/etc/dongbo/scheduling.env
EnvironmentFile=-$config
ExecStart=$python $app/backend/manage.py sync_wms_inventory
TimeoutStartSec=20min
EOF
  cat > "/etc/systemd/system/$timer" <<EOF
[Unit]
Description=Process inventory requests and refresh due WMS warehouses

[Timer]
OnBootSec=30s
OnUnitInactiveSec=60s
AccuracySec=5s
Unit=$worker

[Install]
WantedBy=timers.target
EOF
  umask 077
  systemctl daemon-reload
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
  stop_sync
  systemctl stop "$service"
  if ((resume_timetable)); then systemctl stop "$timetable"; fi
  git_app switch --detach "$previous"
  public_build
  start_web
  verify_assets "$previous"
  printf 'Restored application %s. WMS job stopped. Database backup retained in %s.\n' "$previous" "$backup"
}

if [[ "${1:-}" == rollback ]]; then
  rollback "${2:-}"
  exit
fi

target=${1:-}
[[ "$target" =~ ^[0-9a-f]{40}$ ]] || fail 'Pass the full reviewed commit SHA.'
git_app fetch origin "$branch"
[[ "$(git_app rev-parse FETCH_HEAD)" == "$target" ]] || fail 'Remote SHA differs from the specified SHA.'
old=$(git_app rev-parse HEAD)
git_app merge-base --is-ancestor "$old" "$target" || fail 'Server checkout has diverged. Reconcile branches before deploying.'
git_app merge-base --is-ancestor 4f725f5e41f0a6dbbdb562c615a980fd5a3cb5b6 "$old" || fail 'The server is outside the verified WMS release baseline.'
[[ -z "$(git_app diff --name-only "$old" "$target" -- backend/requirements.txt)" ]] || fail 'Dependencies changed. Prepare the virtualenv separately.'
nginx -t
health
manage_as "$service_user" "$python" manage.py migrate --check
db_info=$(manage_as "$service_user" "$python" manage.py shell -c \
  'from django.db import connection; d=connection.settings_dict; assert connection.vendor=="postgresql" and d.get("HOST","") in ("","localhost","127.0.0.1","/var/run/postgresql") and str(d.get("PORT") or "5432")=="5432"; c=connection.cursor(); c.execute("SELECT current_database(), current_user"); print(" ".join(c.fetchone()))')
read -r live_db db_role <<< "$(printf '%s\n' "$db_info" | tail -n 1)"
[[ "$live_db" == "$db" && "$db_role" =~ ^[A-Za-z0-9_-]+$ ]] || fail 'Application database or role does not match deployment settings.'

install -d -m 0700 "$backup_root"
backup=$(mktemp -d "$backup_root/jacstar-wms-XXXXXXXX")
printf '%s\n' "$old" > "$backup/previous-sha.txt"
printf '%s\n' "$target" > "$backup/target-sha.txt"
git_app archive "$old" > "$backup/previous-code.tar"
runuser -u postgres -- pg_dump --format=custom --dbname="$db" > "$backup/database.dump"
pg_restore --list "$backup/database.dump" >/dev/null
printf 'Backup verified: %s\n' "$backup"

trap recover ERR
repair=1
stop_sync
systemctl stop "$service"
if ((resume_timetable)); then systemctl stop "$timetable"; fi
changed=1
git_app switch --detach "$target"
public_build
manage_as "$service_user" "$python" manage.py check
manage_as "$service_user" "$python" manage.py makemigrations --check --dry-run
# Validate the upgrade plan before using the elevated local migration role.
manage_as "$service_user" "$python" manage.py shell -c 'from django.db import connection; from django.db.migrations.executor import MigrationExecutor; e=MigrationExecutor(connection); p=e.migration_plan(e.loader.graph.leaf_nodes()); assert all(m.app_label=="erp" and m.name=="0041_wms_inventory" and not backwards for m, backwards in p), "Unexpected pending migration"'
manage_as postgres env "DATABASE_URL=postgresql:///$db?host=/var/run/postgresql" "$python" manage.py migrate --noinput
runuser -u postgres -- psql --dbname="$db" --set=ON_ERROR_STOP=1 --set="app_role=$db_role" <<'SQL'
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
  erp_wmsinventorybatch, erp_wmsinventoryconnection, erp_wmsinventoryrow,
  erp_wmsskumapping, erp_wmswarehousebinding TO :"app_role";
SQL
manage_as "$service_user" "$python" manage.py migrate --check
install_units
start_web
verify_assets "$target"
systemctl enable --now "$timer"
systemctl is-active --quiet "$timer"
trap - ERR
printf 'Verified ERP release %s\nBackup: %s\nWMS timer: active\n' "$target" "$backup"
printf 'Authorize WMS and bind the warehouse in ERP, then verify a known SKU.\n'
