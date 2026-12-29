#!/usr/bin/env bash
# Runs the real scripts/vps-safe-deploy.sh + compose file against a real Traefik and
# Postgres, with a small stand-in app, and checks that users never notice a deploy:
#   1. first deploy after the previous script (BASE_DIR), 2. normal deploy,
#   3. a broken release (must leave the old app serving).
# Needs docker, node and free ports 80/443/5000. Meant for CI, NOT for the VPS.
set -euo pipefail
REPO="$(cd "$(dirname "$0")/../.." && pwd)"
BASE_DIR="${BASE_DIR:-$REPO}"
T="$(mktemp -d)"
export DEPLOY_PROJECT=jms-zdt DEPLOY_COMPOSE_FILE=docker-compose.vps-v1-isolated.yml DEPLOY_ENVIRONMENT=production
export DB_USER=jms_v1 DB_PASSWORD=ci-only DB_NAME=jms_v1 V1_HTTP_PORT=9092 PGADMIN_DEFAULT_PASSWORD=ci-only
export TRAEFIK_HOST=jms.test.localhost TRAEFIK_WWW_HOST=www.jms.test.localhost
IMG=localhost:5000/jms-stub
fail() {
  echo "FAIL: $*" >&2
  touch "$T/stop"; sleep 5; cat "$T/probe.json" >&2 || true
  docker ps -a >&2
  docker events --since 10m --until "$(date +%s)" --filter type=container --format '{{.TimeNano}} {{.Action}} {{.Actor.Attributes.name}}' 2>/dev/null | grep -v exec_ | tail -40 >&2 || true
  docker logs zdt-traefik 2>&1 | cut -c1-1500 | tail -80 >&2 || true
  exit 1
}

docker run -d --name zdt-registry -p 5000:5000 registry:2 >/dev/null
mkdir -p "$T/tls"
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj "/CN=$TRAEFIK_HOST" -addext "subjectAltName=DNS:$TRAEFIK_HOST" \
  -keyout "$T/tls/key.pem" -out "$T/tls/cert.pem" 2>/dev/null
printf 'tls:\n  stores:\n    default:\n      defaultCertificate:\n        certFile: /tls/cert.pem\n        keyFile: /tls/key.pem\n' > "$T/tls/tls.yml"
# 127.0.0.1 only: some GitHub runners have their own proxy on 127.0.0.2:443, and Traefik
# exits when it cannot take :443 on every address.
docker run -d --name zdt-traefik --network host -v "$T/tls:/tls:ro" -v /var/run/docker.sock:/var/run/docker.sock:ro traefik:v3.6 \
  --providers.file.filename=/tls/tls.yml --providers.docker=true --providers.docker.exposedbydefault=false \
  --log.level=DEBUG --entrypoints.web.address=127.0.0.1:80 --entrypoints.websecure.address=127.0.0.1:443 >/dev/null
gateway_up() { curl -sk -o /dev/null --max-time 2 https://127.0.0.1/; }
for _ in {1..20}; do gateway_up && break; sleep 1; done
gateway_up || fail "the test gateway did not start (not a deploy problem)"

cat > "$T/server.js" <<'JS'
if (process.env.VERSION === 'broken') { console.error('broken release'); process.exit(1); }
// Like the real app: 80 database connections (4 workers x 20) from the start.
const { Pool } = require('pg');
const db = new Pool({ host: process.env.DB_HOST, user: process.env.DB_USER, password: process.env.DB_PASSWORD, database: process.env.DB_NAME, max: 80, idleTimeoutMillis: 0, connectionTimeoutMillis: 3000 });
db.on('error', (e) => console.error('db', e.message));
for (let i = 0; i < 80; i++) db.query('select pg_sleep(1)').catch((e) => console.error('db', e.message));
const s = require('http').createServer((q, r) => {
  if (q.url === '/api/health') {
    db.query('select 1').then(() => r.end('{"ok":true}'), (e) => { r.statusCode = 503; r.end(e.message); });
    return;
  }
  const send = () => r.end(JSON.stringify({ ok: true, version: process.env.VERSION, buildDate: process.env.APP_BUILD_DATE }));
  if (q.url === '/slow') setTimeout(send, 4000); else send();
});
setTimeout(() => s.listen(3000), 4000); // like the real app: starting is not instant
process.on('SIGTERM', () => { s.close(() => process.exit(0)); s.closeIdleConnections(); });
JS
for v in v1 v2 v3 broken; do
  printf 'FROM node:24-alpine\nENV VERSION=%s\nWORKDIR /app\nRUN npm init -y >/dev/null && npm i --silent pg@8\nCOPY server.js /app/server.js\nCMD ["node","server.js"]\n' "$v" > "$T/Dockerfile"
  docker build -q -t "$IMG:$v" "$T" >/dev/null && docker push -q "$IMG:$v" >/dev/null
done

W="$T/deploy"; mkdir -p "$W/scripts" "$W/seed"; cd "$W"
use_files() { cp "$1/docker-compose.vps-v1-isolated.yml" . && cp "$1/scripts/vps-safe-deploy.sh" scripts/; }
deploy() { APP_IMAGE="$IMG:$1" DEPLOY_GIT_SHA="$1" bash scripts/vps-safe-deploy.sh; }
db_started() { docker inspect --format '{{.Id}} {{.State.StartedAt}}' "$DEPLOY_PROJECT-db-1"; }
probe_start() { rm -f "$T/stop"; node "$REPO/scripts/tests/deploy-probe.js" "$TRAEFIK_HOST" "$T/stop" "$T/tls/cert.pem" > "$T/probe.json" & PROBE=$!; sleep 2; }
probe_stop() { sleep 3; touch "$T/stop"; wait "$PROBE"; cat "$T/probe.json"; }
field() { node -p "JSON.parse(require('fs').readFileSync('$T/probe.json')).$1"; }
refused() { docker logs "$DEPLOY_PROJECT-db-1" 2>&1 | grep -cE "too many clients|remaining connection slots" || true; }
one_app() {
  [[ "$(docker ps -aq --filter label=com.docker.compose.project=$DEPLOY_PROJECT --filter label=com.docker.compose.service=app | wc -l)" == 1 ]] || fail "expected exactly one app container"
  docker inspect "$DEPLOY_PROJECT-app-1" >/dev/null || fail "the app container lost its usual name"
}

echo "=== v1 with the previous deploy script"
use_files "$BASE_DIR"; deploy v1; sleep 5
DB="$(db_started)"
# A release that changes the database's own settings must restart it once, so only the
# first step may pause for a moment. Every later one must be seamless.
db_settings() { sed -n '/^  db:/,/^  app:/p' "$1/docker-compose.vps-v1-isolated.yml" | grep -v '^ *#'; }
DB_CHANGED=0
[[ "$(db_settings "$BASE_DIR")" == "$(db_settings "$REPO")" ]] || DB_CHANGED=1
use_files "$REPO"

for step in "v1 v2" "v2 v3"; do
  read -r from to <<<"$step"
  echo "=== $from -> $to"
  probe_start; deploy "$to" || fail "$from -> $to: the deploy failed"; probe_stop
  if [[ "$from" == v1 && "$DB_CHANGED" == 1 ]]; then
    echo "database settings changed: one restart is expected in this step"
    DB="$(db_started)"
  else
    [[ "$(field bad)" == 0 ]] || fail "$from -> $to: $(field bad) failed requests"
  fi
  [[ "$(refused)" == 0 ]] || fail "$from -> $to: the database refused $(refused) connections"
  # Exactly one change, never back to the old release.
  [[ "$(field 'versions.join()')" == "$from,$to" ]] || fail "versions seen: $(field 'versions.join()')"
  [[ "$(db_started)" == "$DB" ]] || fail "the database was restarted"
  one_app
done

echo "=== broken release"
cp .env "$T/env.before"
probe_start
if deploy broken; then fail "a broken release was reported as deployed"; fi
probe_stop
[[ "$(field bad)" == 0 && "$(field 'versions.join()')" == v3 ]] || fail "users noticed the broken release"
cmp -s .env "$T/env.before" || fail ".env does not describe the running app"
one_app

echo "=== self-check: the probe does notice an outage"
probe_start; docker rm -f "$DEPLOY_PROJECT-app-1" >/dev/null; probe_stop
(($(field bad) > 0)) || fail "the probe missed an outage"
echo "PASS"
