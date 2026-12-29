#!/usr/bin/env bash
set -euo pipefail

require_var() {
  local name="$1"
  if [[ -z "${!name:-}" ]]; then
    echo "ERROR: missing required environment variable: $name" >&2
    exit 1
  fi
}

# Only production may pull from the ERP. Its change feed hands each change out once,
# to whichever server asks first, so a staging deploy that pulled too silently took
# changes away from production (26-Sep-2026). Staging therefore defaults to 0 even
# when a workflow forgets to pass ERP_PULL_ENABLED.
default_erp_pull_enabled() {
  if [[ "${DEPLOY_ENVIRONMENT:-production}" == "staging" ]]; then echo 0; else echo 1; fi
}

# Traefik routing. Production owns router `jms` + jmsocean.cloud. Staging must NEVER
# register those names: two containers on one router make Traefik round-robin
# jmsocean.cloud across prod+staging (live users on the staging database). So a
# staging deploy always gets its own names, whatever the calling workflow passed.
resolve_traefik_settings() {
  if [[ "${DEPLOY_ENVIRONMENT:-production}" == "staging" ]]; then
    TRAEFIK_ROUTER=jms-staging
    TRAEFIK_HOST=staging.jmsocean.cloud
    TRAEFIK_WWW_HOST=staging.jmsocean.cloud
    TRAEFIK_WWW_PATH=/__no-www-on-staging__
    TRAEFIK_PGADMIN_ENABLE=false
  else
    TRAEFIK_ROUTER=${TRAEFIK_ROUTER:-jms}
    TRAEFIK_HOST=${TRAEFIK_HOST:-jmsocean.cloud}
    TRAEFIK_WWW_HOST=${TRAEFIK_WWW_HOST:-www.jmsocean.cloud}
    TRAEFIK_WWW_PATH=${TRAEFIK_WWW_PATH:-/}
    TRAEFIK_PGADMIN_ENABLE=${TRAEFIK_PGADMIN_ENABLE:-${TRAEFIK_ENABLE:-true}}
  fi
}

# Every release gets its OWN Traefik router (jms-r<time>) with a higher priority than
# the one before. While the old and new app run side by side, both routers match the
# domain and Traefik sends everyone to the higher one: the moment the new container is
# healthy, all users move to it together. One shared router name would instead mix both
# releases (new page + old script) until the old container is gone.
resolve_release_routing() {
  resolve_traefik_settings
  TRAEFIK_ROUTER="${TRAEFIK_ROUTER%-r[0-9]*}-r${RELEASE_ID}"
  TRAEFIK_PRIORITY="${RELEASE_ID}"
}

# Push keys (JMS Chat): taken from the workflow (GitHub secrets) when given, else kept
# from the current .env. write_env_file rewrites .env from scratch, so before this a key
# added by hand on the VPS was silently dropped by the next deploy.
keep_env_value() {
  local name="$1"
  if [[ -z "${!name:-}" && -f .env ]]; then
    local old
    old="$(grep -m1 "^${name}=" .env | cut -d= -f2- | tr -d '\r' || true)"
    if [[ -n "$old" ]]; then
      printf -v "$name" '%s' "$old"
      export "$name"
    fi
  fi
}

# .env holds one value per line, so every push key must be a single line. A multi-line
# value (the Firebase key pasted as raw JSON) broke .env: docker compose could not read
# it and the deploy stopped with "no running db container found" (21-Oct-2026).
#  - FCM_SERVICE_ACCOUNT: raw JSON is base64-encoded (the app reads JSON or base64);
#    a base64 value wrapped over several lines is joined; a lone "{" (the first line of
#    a JSON key that broke an older .env) is dropped with a warning.
#  - VAPID keys: line breaks and spaces removed.
normalize_push_keys() {
  local v
  v="$(printf '%s' "${FCM_SERVICE_ACCOUNT:-}" | tr -d '\r')"
  v="${v#"${v%%[![:space:]]*}"}"
  if [[ "$v" == "{"* ]]; then
    if [[ "$v" == *'"private_key"'* && "$v" == *"}" ]]; then
      v="$(printf '%s' "$v" | base64 -w0)"
    else
      echo "[deploy] WARNING: FCM_SERVICE_ACCOUNT is not a complete JSON key; leaving app push off" >&2
      v=""
    fi
  else
    v="$(printf '%s' "$v" | tr -d '[:space:]')"
  fi
  FCM_SERVICE_ACCOUNT="$v"
  export FCM_SERVICE_ACCOUNT
  local k
  for k in VAPID_PUBLIC_KEY VAPID_PRIVATE_KEY; do
    printf -v "$k" '%s' "$(printf '%s' "${!k:-}" | tr -d '[:space:]')"
    export "$k"
  done
  VAPID_SUBJECT="$(printf '%s' "${VAPID_SUBJECT:-}" | tr -d '\r\n')"
  export VAPID_SUBJECT
}

write_env_file() {
  local image_ref="$1"
  resolve_release_routing
  local k
  for k in FCM_SERVICE_ACCOUNT VAPID_PUBLIC_KEY VAPID_PRIVATE_KEY VAPID_SUBJECT TURN_URLS TURN_SECRET SMARTOPS_URL SMARTOPS_USER SMARTOPS_PASS SMARTOPS_SYNC_MINUTES; do keep_env_value "$k"; done
  normalize_push_keys

  cat > .env <<EOF
APP_IMAGE=${image_ref}
DB_USER=${DB_USER}
DB_PASSWORD=${DB_PASSWORD}
DB_NAME=${DB_NAME}
V1_HTTP_PORT=${V1_HTTP_PORT}
V1_HTTP_BIND=${V1_HTTP_BIND:-127.0.0.1}
GEMINI_API_KEY=${GEMINI_API_KEY:-}
APP_GIT_SHA=${DEPLOY_GIT_SHA:-}
APP_BUILD_DATE=${RELEASE_BUILD_DATE}
SERVER_TYPE=${SERVER_TYPE:-MAIN}
ERP_PULL_ENABLED=${ERP_PULL_ENABLED:-$(default_erp_pull_enabled)}
MAIN_SERVER_URL=${MAIN_SERVER_URL:-}
LOCAL_FACTORY_ID=${LOCAL_FACTORY_ID:-}
SYNC_API_KEY=${SYNC_API_KEY:-}
JWT_SECRET=${JWT_SECRET:-}
LOCAL_SERVER_AGENT_ENABLED=${LOCAL_SERVER_AGENT_ENABLED:-}
LOCAL_SERVER_NODE_ID=${LOCAL_SERVER_NODE_ID:-}
LOCAL_SERVER_NODE_KEY=${LOCAL_SERVER_NODE_KEY:-}
LOCAL_SERVER_PUBLIC_IP=${LOCAL_SERVER_PUBLIC_IP:-}
LOCAL_SERVER_HEARTBEAT_INTERVAL_MS=${LOCAL_SERVER_HEARTBEAT_INTERVAL_MS:-}
AUTO_IMPORT_DB_PATH=${AUTO_IMPORT_DB_PATH:-}
AUTO_IMPORT_DB_FORCE=${AUTO_IMPORT_DB_FORCE:-0}
TRAEFIK_ENABLE=${TRAEFIK_ENABLE:-true}
TRAEFIK_ROUTER=${TRAEFIK_ROUTER}
TRAEFIK_PRIORITY=${TRAEFIK_PRIORITY}
TRAEFIK_HOST=${TRAEFIK_HOST}
TRAEFIK_WWW_HOST=${TRAEFIK_WWW_HOST}
TRAEFIK_WWW_PATH=${TRAEFIK_WWW_PATH}
TRAEFIK_PGADMIN_ENABLE=${TRAEFIK_PGADMIN_ENABLE}
PGADMIN_DEFAULT_EMAIL=${PGADMIN_DEFAULT_EMAIL:-}
PGADMIN_DEFAULT_PASSWORD=${PGADMIN_DEFAULT_PASSWORD:-}
FCM_SERVICE_ACCOUNT=${FCM_SERVICE_ACCOUNT:-}
TURN_URLS=${TURN_URLS:-}
TURN_SECRET=${TURN_SECRET:-}
VAPID_PUBLIC_KEY=${VAPID_PUBLIC_KEY:-}
VAPID_PRIVATE_KEY=${VAPID_PRIVATE_KEY:-}
VAPID_SUBJECT=${VAPID_SUBJECT:-}
SMARTOPS_URL=${SMARTOPS_URL:-}
SMARTOPS_USER=${SMARTOPS_USER:-}
SMARTOPS_PASS=${SMARTOPS_PASS:-}
SMARTOPS_SYNC_MINUTES=${SMARTOPS_SYNC_MINUTES:-}
EOF
}

# Containers of this stack's app service. Exact labels, not a name filter: Docker's name
# filter is a substring match, so "jms-enterprise-v1" would also hit staging.
app_containers() {
  docker ps "$@" --no-trunc -q \
    --filter "label=com.docker.compose.project=${DEPLOY_PROJECT}" \
    --filter "label=com.docker.compose.service=app"
}

# Waits up to 6 minutes for one container to report healthy.
wait_for_container_health() {
  local id="$1" i status restarts
  for ((i = 1; i <= 180; i++)); do
    status="$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$id" 2>/dev/null || echo missing)"
    restarts="$(docker inspect --format '{{.RestartCount}}' "$id" 2>/dev/null || echo 0)"
    if ((i % 5 == 1)) || [[ "$status" != "starting" ]]; then
      echo "[deploy] new app container: ${status} (${i}/180)"
    fi
    [[ "$status" == "healthy" ]] && return 0
    case "$status" in unhealthy | exited | dead | missing) return 1 ;; esac
    if ((restarts >= 3)); then
      echo "[deploy] new app container keeps crashing (${restarts} restarts)" >&2
      return 1
    fi
    sleep 2
  done
  return 1
}

# True once the public address (through Traefik on this host) answers with this release
# and that release can use the database (/api/health is 503 when it cannot).
# /api/version returns the build date written to .env for this deploy only.
wait_for_traffic_switch() {
  [[ "${TRAEFIK_ENABLE:-true}" == "true" ]] || return 0
  local i answer seen=0 site="https://${TRAEFIK_HOST}"
  local -a ask=(curl -fsSk --max-time 5 --resolve "${TRAEFIK_HOST}:443:127.0.0.1")
  for ((i = 1; i <= 60; i++)); do
    # Read the whole answer first: with pipefail, "curl | grep -q" can fail on a match,
    # because grep closes the pipe while curl is still writing.
    answer="$("${ask[@]}" "$site/api/version" 2>/dev/null || true)"
    if [[ "$answer" == *"$RELEASE_BUILD_DATE"* ]] && "${ask[@]}" -o /dev/null "$site/api/health" 2>/dev/null; then
      seen=$((seen + 1))
      ((seen >= 3)) && return 0
    else
      seen=0
    fi
    sleep 1
  done
  return 1
}

choose_compose() {
  if docker compose version >/dev/null 2>&1; then
    echo "docker compose"
    return
  fi

  if docker-compose version >/dev/null 2>&1; then
    echo "docker-compose"
    return
  fi

  echo "ERROR: docker compose not found on VPS." >&2
  exit 1
}

require_var DEPLOY_PROJECT
require_var DEPLOY_COMPOSE_FILE
require_var APP_IMAGE
require_var DB_USER
require_var DB_PASSWORD
require_var DB_NAME
require_var V1_HTTP_PORT

DC="$(choose_compose)"
DEPLOY_META_DIR=".deploy"
mkdir -p "$DEPLOY_META_DIR"

# One deploy at a time: two would each see the other's new container as "old".
exec 9>"$DEPLOY_META_DIR/lock"
if ! flock -w 1800 9; then
  echo "[deploy] another deploy is still running; stopping" >&2
  exit 1
fi

RELEASE_ID="$(date -u +%s)"
RELEASE_BUILD_DATE="$(date -u +%Y-%m-%dT%H:%M:%SZ)"

PREVIOUS_IMAGE=""
if [[ -f "$DEPLOY_META_DIR/last_successful_app_image" ]]; then
  PREVIOUS_IMAGE="$(tr -d '\r' < "$DEPLOY_META_DIR/last_successful_app_image")"
elif [[ -f .env ]]; then
  PREVIOUS_IMAGE="$(sed -n 's/^APP_IMAGE=//p' .env | tail -n 1 | tr -d '\r')"
fi

backup_before_deploy() {
  local backup_enabled="${DB_BACKUP_BEFORE_DEPLOY:-1}"
  if [[ "$backup_enabled" != "1" ]]; then
    echo "[deploy] database backup skipped because DB_BACKUP_BEFORE_DEPLOY=$backup_enabled"
    return 0
  fi

  local db_container_id
  db_container_id="$($DC -p "$DEPLOY_PROJECT" -f "$DEPLOY_COMPOSE_FILE" ps -q db 2>/dev/null || true)"
  if [[ -z "$db_container_id" ]]; then
    if [[ -n "$PREVIOUS_IMAGE" ]]; then
      echo "[deploy] no running db container found; refusing deploy without backup" >&2
      echo "[deploy] set DB_BACKUP_BEFORE_DEPLOY=0 to bypass explicitly" >&2
      return 1
    fi

    echo "[deploy] no existing db container found; treating this as first deploy and skipping backup"
    return 0
  fi

  # Guard: a previous interrupted deploy may have left the db container in a stopped/exited
  # state. docker compose ps -q returns it even when not running, causing docker exec to fail.
  # If the container exists but is not running, restart it and wait for it to become healthy.
  local db_state
  db_state="$(docker inspect --format '{{.State.Status}}' "$db_container_id" 2>/dev/null || echo 'unknown')"
  if [[ "$db_state" != "running" ]]; then
    echo "[deploy] db container is in state '$db_state'; restarting before backup..."
    $DC -p "$DEPLOY_PROJECT" -f "$DEPLOY_COMPOSE_FILE" up -d db 2>/dev/null || true
    local wait_i
    for wait_i in $(seq 1 12); do
      sleep 5
      db_container_id="$($DC -p "$DEPLOY_PROJECT" -f "$DEPLOY_COMPOSE_FILE" ps -q db 2>/dev/null || true)"
      db_state="$(docker inspect --format '{{.State.Status}}' "$db_container_id" 2>/dev/null || echo 'unknown')"
      echo "[deploy] db container state after restart attempt $wait_i: $db_state"
      if [[ "$db_state" == "running" ]]; then break; fi
    done
    if [[ "$db_state" != "running" ]]; then
      echo "[deploy] db container still not running after restart; skipping backup" >&2
      return 0
    fi
  fi

  local backup_dir="$DEPLOY_META_DIR/backups"
  local timestamp
  timestamp="$(date +%Y%m%d-%H%M%S)"
  local backup_name="${DEPLOY_ENVIRONMENT:-production}-${timestamp}-${DEPLOY_GIT_SHA:-manual}.dump"
  local container_backup="/tmp/${backup_name}"
  mkdir -p "$backup_dir"

  echo "[deploy] creating database backup $backup_name"
  docker exec \
    "$db_container_id" \
    sh -eu -c '
      export PGPASSWORD="$POSTGRES_PASSWORD"
      exec pg_dump \
        -U "$POSTGRES_USER" \
        -d "${POSTGRES_DB:-$POSTGRES_USER}" \
        -Fc \
        -f "$1"
    ' sh "$container_backup"
  docker cp "${db_container_id}:${container_backup}" "${backup_dir}/${backup_name}"
  docker exec "$db_container_id" rm -f "$container_backup"

  printf '%s\n' "${backup_dir}/${backup_name}" > "$DEPLOY_META_DIR/last_database_backup"
  echo "[deploy] database backup saved to ${backup_dir}/${backup_name}"

  # Every deploy adds a ~130 MB dump and nothing removed them (94 dumps = 12 GB
  # on 14-Oct-2026). Keep the newest KEEP_DEPLOY_BACKUPS for this environment;
  # the 30-minute dumps in /opt/jms-backups cover anything older.
  local keep="${KEEP_DEPLOY_BACKUPS:-5}"
  ls -1t "$backup_dir/${DEPLOY_ENVIRONMENT:-production}-"*.dump 2>/dev/null     | tail -n +"$((keep + 1))"     | while read -r old; do rm -f "$old" && echo "[deploy] pruned old backup $(basename "$old")"; done
}

# .env must always describe the app that is really running (a later manual
# "docker compose up" reads it). Until the new app has taken over, any exit puts the
# old .env back.
DEPLOY_DONE=0
PREVIOUS_ENV=""
[[ -f .env ]] && PREVIOUS_ENV="$(cat .env)"
restore_env_if_failed() {
  if [[ "$DEPLOY_DONE" != 1 && -n "$PREVIOUS_ENV" ]]; then
    printf '%s\n' "$PREVIOUS_ENV" > .env
  fi
}
trap restore_env_if_failed EXIT

write_env_file "$APP_IMAGE"

if [[ -n "${GHCR_PULL_TOKEN:-}" ]]; then
  echo "[deploy] authenticating to ghcr.io as ${GHCR_USERNAME:-${GITHUB_REPOSITORY%%/*}}"
  echo "$GHCR_PULL_TOKEN" | docker login ghcr.io -u "${GHCR_USERNAME:-${GITHUB_REPOSITORY%%/*}}" --password-stdin
else
  echo "[deploy] WARNING: GHCR_PULL_TOKEN not set — relying on cached docker credentials on the VPS." >&2
  echo "[deploy] Set the GHCR_PULL_TOKEN secret (a PAT with read:packages) to authenticate pulls of the private image." >&2
fi

backup_before_deploy

# Pull the target image. A failed pull is FATAL — never fall back to whatever
# image is cached locally. APP_IMAGE can be a mutable tag (reused sha / latest),
# so a stale image under the same tag could otherwise be started silently,
# deploying old code. A broken or absent GHCR auth surfaces here.
if ! $DC -p "$DEPLOY_PROJECT" -f "$DEPLOY_COMPOSE_FILE" pull app; then
  echo "[deploy] ERROR: failed to pull app image: $APP_IMAGE" >&2
  echo "[deploy] Check GHCR authentication — set the GHCR_PULL_TOKEN secret (PAT with read:packages)." >&2
  exit 1
fi

# Old app images piled up (12 x 827 MB on 24-Sep-2026): every staging and prod
# deploy pulls a new tag and nothing removed them. After a healthy deploy, remove
# app images of the same repository that no container uses, keeping the image
# just deployed and this stack's previous one (the rollback target). Images the
# other stack (staging/prod) is running are in use, so they are never touched.
# Never fatal.
prune_old_app_images() {
  local current="$1" previous="$2" repo in_use
  repo="${current%:*}"
  [[ -n "$repo" && "$repo" != "$current" ]] || return 0
  in_use="$(docker ps -a --format '{{.Image}}' | sort -u)"
  docker images "$repo" --format '{{.Repository}}:{{.Tag}}' | while read -r img; do
    [[ "$img" == *":<none>" ]] && continue
    [[ "$img" == "$current" || "$img" == "$previous" ]] && continue
    grep -Fxq "$img" <<<"$in_use" && continue
    echo "[deploy] removing old app image $img"
    docker rmi "$img" >/dev/null 2>&1 || true
  done
  docker image prune -f >/dev/null 2>&1 || true
}

# The database is started only if it is not running, and recreated only if its own
# settings changed. It used to be force-removed with the app on every deploy, which
# killed Postgres mid-write (crash recovery on each start) and took the site down.
$DC -p "$DEPLOY_PROJECT" -f "$DEPLOY_COMPOSE_FILE" up -d --wait --wait-timeout 180 db

# Leftovers of an earlier failed deploy (stopped or crash-looping) are not serving anyone.
mapfile -t OLD_APPS < <(app_containers --filter status=running)
while read -r id; do
  [[ -z "$id" || " ${OLD_APPS[*]} " == *" $id "* ]] && continue
  echo "[deploy] removing leftover app container ${id:0:12}"
  docker rm -f "$id" >/dev/null || true
done < <(app_containers -a)

# Says in the deploy log when old + new app together ran out of database connections.
# The site can look fine from outside while requests that need the database fail.
SWAP_STARTED="$(date +%s)"
report_refused_connections() {
  local db refused
  db="$($DC -p "$DEPLOY_PROJECT" -f "$DEPLOY_COMPOSE_FILE" ps -q db 2>/dev/null || true)"
  [[ -n "$db" ]] || return 0
  refused="$(docker logs --since "$SWAP_STARTED" "$db" 2>&1 | grep -cE "too many clients|remaining connection slots" || true)"
  if ((refused > 0)); then
    echo "::warning::[deploy] the database refused ${refused} connection(s) during this update; raise PG_MAX_CONNECTIONS" >&2
  fi
}

# Start the new app NEXT TO the old one. The old one keeps serving everyone.
start_new_app() {
  local running
  running="$(app_containers)"
  $DC -p "$DEPLOY_PROJECT" -f "$DEPLOY_COMPOSE_FILE" up -d --no-deps --no-recreate \
    --scale "app=$(($(grep -c . <<<"$running" || true) + 1))" app
  NEW_APP="$(app_containers | grep -vxF "${running:-none}" | head -n 1 || true)"
}

remove_new_app() {
  [[ -n "${NEW_APP:-}" ]] || return 0
  docker logs --tail=200 "$NEW_APP" 2>&1 || true
  docker rm -f "$NEW_APP" >/dev/null 2>&1 || true
}

echo "[deploy] starting the new app next to ${#OLD_APPS[@]} running one(s)"
NEW_APP=""
start_new_app

FAILED=""
if [[ -z "$NEW_APP" ]] || ! wait_for_container_health "$NEW_APP"; then
  FAILED="new image failed health checks: $APP_IMAGE"
elif ! wait_for_traffic_switch; then
  if ((${#OLD_APPS[@]} > 0)); then
    FAILED="the new app is healthy but https://${TRAEFIK_HOST} does not reach it, or it cannot use the database"
  else
    echo "[deploy] WARNING: https://${TRAEFIK_HOST} does not answer with the new release yet" >&2
  fi
fi

if [[ -z "$FAILED" ]]; then
  DEPLOY_DONE=1
  if ((${#OLD_APPS[@]} > 0)); then
    echo "[deploy] users are on the new app; letting the old one finish open requests"
    sleep 10
    docker stop -t 20 "${OLD_APPS[@]}" >/dev/null || true
    docker rm -f "${OLD_APPS[@]}" >/dev/null || true
  fi
  # Backups (vps-cron-setup.sh, vps-backup-to-cloud.sh) and docs/RECOVERY.md use this name.
  [[ "$(docker inspect --format '{{.Name}}' "$NEW_APP")" == "/${DEPLOY_PROJECT}-app-1" ]] \
    || docker rename "$NEW_APP" "${DEPLOY_PROJECT}-app-1" \
    || echo "[deploy] WARNING: could not rename the app container to ${DEPLOY_PROJECT}-app-1" >&2

  report_refused_connections || true

  # Web pgAdmin. Non-fatal: it must never fail the app deploy.
  $DC -p "$DEPLOY_PROJECT" -f "$DEPLOY_COMPOSE_FILE" up -d --no-deps pgadmin || true

  printf '%s\n' "$APP_IMAGE" > "$DEPLOY_META_DIR/last_successful_app_image"
  printf '%s\n' "${DEPLOY_GIT_SHA:-unknown}" > "$DEPLOY_META_DIR/last_successful_git_sha"
  printf '%s\n' "${DEPLOY_ENVIRONMENT:-production}" > "$DEPLOY_META_DIR/last_successful_environment"
  echo "[deploy] deploy succeeded with image $APP_IMAGE"
  prune_old_app_images "$APP_IMAGE" "$PREVIOUS_IMAGE" || true
  exit 0
fi

echo "[deploy] $FAILED" >&2
remove_new_app

if ((${#OLD_APPS[@]} > 0)); then
  echo "[deploy] the old app was never stopped and keeps serving; nothing to roll back" >&2
elif [[ -n "$PREVIOUS_IMAGE" && "$PREVIOUS_IMAGE" != "$APP_IMAGE" ]]; then
  # No app was running before this deploy: bring the last good image up.
  echo "[deploy] attempting rollback to $PREVIOUS_IMAGE"
  # The workflow exports APP_IMAGE, and compose prefers the environment over .env, so
  # writing .env alone would start the failed image again.
  export APP_IMAGE="$PREVIOUS_IMAGE"
  write_env_file "$APP_IMAGE"
  $DC -p "$DEPLOY_PROJECT" -f "$DEPLOY_COMPOSE_FILE" pull app || true
  start_new_app
  if [[ -n "$NEW_APP" ]] && wait_for_container_health "$NEW_APP"; then
    DEPLOY_DONE=1 # .env now describes the rolled-back app
    docker rename "$NEW_APP" "${DEPLOY_PROJECT}-app-1" 2>/dev/null || true
    echo "[deploy] rollback succeeded"
  else
    echo "[deploy] rollback failed" >&2
    [[ -z "$NEW_APP" ]] || docker logs --tail=200 "$NEW_APP" 2>&1 || true
  fi
else
  echo "[deploy] no previous successful image recorded; rollback skipped" >&2
fi

exit 1
