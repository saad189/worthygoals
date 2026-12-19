#!/usr/bin/env bash
# Local production smoke test for the backend image. No cloud account, no .env.
#
#   scripts/smoke-deploy.sh            # from anywhere in the repo
#
# Builds worthygoals-backend/Dockerfile, runs it with NODE_ENV=prod against
# throwaway Postgres (pgvector) + Redis containers, and asserts boot, health,
# migrations, the mentor seed, restart, auth, the migration advisory lock,
# signal handling and readiness. Prints a PASS/FAIL summary; exits 1 on any FAIL.
#
# Hygiene: every container, network and image it creates is named wg-smoke-*,
# ports bind to 127.0.0.1 only, and the EXIT trap removes exactly what this run
# created — nothing else on the machine is touched.
set -uo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
BACKEND="$ROOT/worthygoals-backend"
RUN="wg-smoke-$$"
IMAGE="wg-smoke-api:$$"
NET="$RUN-net"
PG="$RUN-pg"
REDIS="$RUN-redis"
PORT1=38471 PORT2=38472 PORT3=38473
LOCK_ID=4919231          # TypeOrmDatabaseModule.MIGRATION_LOCK_ID
LOCK_HOLD_SECONDS=45     # > the pool's 30 s statement_timeout
MIGRATIONS=$(ls "$BACKEND"/src/database/migrations-pg/*.ts | wc -l | tr -d ' ')
PGPASS=$(LC_ALL=C tr -dc 'A-Za-z0-9' </dev/urandom | head -c 24)

CREATED_CONTAINERS=()
CREATED_NETWORK=""
CREATED_IMAGE=""
RESULTS=()
FAILED=0
STARTED_AT=$(date +%s)

cleanup() {
  local c
  for c in "${CREATED_CONTAINERS[@]+"${CREATED_CONTAINERS[@]}"}"; do
    docker rm -f "$c" >/dev/null 2>&1
  done
  [ -n "$CREATED_NETWORK" ] && docker network rm "$CREATED_NETWORK" >/dev/null 2>&1
  [ -n "$CREATED_IMAGE" ] && docker rmi "$CREATED_IMAGE" >/dev/null 2>&1
}
trap cleanup EXIT
trap 'exit 130' INT TERM

log() { printf '\n── %s\n' "$*"; }
pass() { RESULTS+=("PASS  $1"); echo "  ✓ $1"; }
fail() { RESULTS+=("FAIL  $1 — $2"); FAILED=1; echo "  ✗ $1 — $2" >&2; }
check() { # check <name> <failure message> <command...>
  local name="$1" msg="$2"; shift 2
  if "$@"; then pass "$name"; else fail "$name" "$msg"; fi
}

summary() {
  echo
  echo "════════ smoke-deploy summary ($(( $(date +%s) - STARTED_AT )) s) ════════"
  printf '%s\n' "${RESULTS[@]+"${RESULTS[@]}"}"
  if [ "$FAILED" -eq 0 ]; then echo "RESULT: PASS"; else echo "RESULT: FAIL"; fi
}
abort() { fail "$1" "$2"; summary; exit 1; }

psql_q() { # psql_q <db> <sql> — one unaligned value per line
  docker exec "$PG" psql -U postgres -d "$1" -tA -v ON_ERROR_STOP=1 -c "$2"
}
http_code() { curl -s -o /dev/null -w '%{http_code}' --max-time 10 "$1"; }

run_app() { # run_app <name> <host port> <db name>
  CREATED_CONTAINERS+=("$1")
  docker run -d --name "$1" --network "$NET" -p "127.0.0.1:$2:3000" \
    --health-interval 2s --health-start-period 120s --health-retries 3 \
    -e NODE_ENV=prod -e PORT=3000 \
    -e DB_HOST="$PG" -e DB_PORT=5432 -e DB_USERNAME=postgres \
    -e DB_PASSWORD="$PGPASS" -e DB_NAME="$3" \
    -e REDIS_URL="redis://$REDIS:6379" \
    -e AWS_REGION=eu-north-1 \
    -e AWS_ACCESS_KEY_ID=FAKE-SMOKE-NOT-A-KEY \
    -e AWS_SECRET_ACCESS_KEY=FAKE-SMOKE-NOT-A-SECRET \
    -e AWS_COGNITO_USER_POOL_ID=eu-north-1_FAKESMOKE \
    -e AWS_COGNITO_APP_CLIENT_ID=fake-smoke-client \
    -e OPENAI_API_KEY=sk-FAKE-SMOKE-NOT-A-KEY \
    "$IMAGE" >/dev/null
}

wait_healthy() { # wait_healthy <container> <timeout s>
  local deadline=$(( $(date +%s) + $2 )) status
  while [ "$(date +%s)" -lt "$deadline" ]; do
    status=$(docker inspect -f '{{.State.Status}}/{{.State.Health.Status}}' "$1" 2>/dev/null)
    case "$status" in
      running/healthy) return 0 ;;
      running/unhealthy|exited/*|dead/*)
        echo "    $1 is $status; last log lines:" >&2
        docker logs --tail 25 "$1" 2>&1 | sed 's/^/    | /' >&2
        return 1 ;;
    esac
    sleep 2
  done
  echo "    $1 not healthy after $2 s (status $status)" >&2
  docker logs --tail 25 "$1" 2>&1 | sed 's/^/    | /' >&2
  return 1
}

# Not grep -q: an early match closes the pipe, docker logs dies of SIGPIPE and
# pipefail turns a found line into a failure.
logs_have() { docker logs "$1" 2>&1 | grep -F "$2" >/dev/null; }
count_in_logs() { # count_in_logs <needle> <container...>
  local needle="$1" c n=0; shift
  for c in "$@"; do n=$(( n + $(docker logs "$c" 2>&1 | grep -cF "$needle") )); done
  echo "$n"
}

# ── Preflight ──────────────────────────────────────────────────────────────
log "Preflight"
command -v docker >/dev/null || abort "preflight" "docker not found"
command -v curl >/dev/null || abort "preflight" "curl not found"
docker info >/dev/null 2>&1 || abort "preflight" "Docker daemon not reachable — start Docker Desktop"
docker image inspect pgvector/pgvector:pg16 >/dev/null 2>&1 \
  || echo "  (pgvector/pgvector:pg16 not cached — docker will pull it)"

# ── Build ──────────────────────────────────────────────────────────────────
log "Build $IMAGE from worthygoals-backend/Dockerfile"
build_start=$(date +%s)
CREATED_IMAGE="$IMAGE"
if ! build_log=$(docker build -t "$IMAGE" -f "$BACKEND/Dockerfile" "$BACKEND" 2>&1); then
  tail -25 <<<"$build_log" | sed 's/^/    | /' >&2
  abort "image build" "docker build failed (see above; npm ci / base image need network)"
fi
size_mb=$(( $(docker image inspect -f '{{.Size}}' "$IMAGE") / 1000000 ))
pass "image build ($(( $(date +%s) - build_start )) s, ${size_mb} MB)"

# ── Infrastructure ─────────────────────────────────────────────────────────
log "Network, Postgres (pgvector) and Redis"
CREATED_NETWORK="$NET"
docker network create "$NET" >/dev/null || abort "network" "could not create $NET"
CREATED_CONTAINERS+=("$PG")
docker run -d --name "$PG" --network "$NET" -e POSTGRES_PASSWORD="$PGPASS" \
  pgvector/pgvector:pg16 >/dev/null || abort "postgres" "could not start $PG"
CREATED_CONTAINERS+=("$REDIS")
docker run -d --name "$REDIS" --network "$NET" redis:7-alpine >/dev/null \
  || abort "redis" "could not start $REDIS"
# TCP, not the socket: the image's init phase runs a socket-only temp server.
for _ in $(seq 1 60); do
  docker exec "$PG" pg_isready -q -h 127.0.0.1 -U postgres && break
  sleep 1
done
docker exec "$PG" pg_isready -q -h 127.0.0.1 -U postgres || abort "postgres" "not ready after 60 s"
pass "postgres + redis up"

# ── 1. Fresh boot ──────────────────────────────────────────────────────────
log "Boot on a fresh database (DB_NAME is created by ensureDatabase)"
APP1="$RUN-app1"
run_app "$APP1" "$PORT1" worthygoals || abort "app boot" "docker run failed"
wait_healthy "$APP1" 150 || abort "container healthy" "$APP1 never reported healthy"
pass "container reports healthy"
code=$(http_code "http://127.0.0.1:$PORT1/health")
check "/health 200" "got $code" test "$code" = 200
code=$(http_code "http://127.0.0.1:$PORT1/ready")
check "/ready 200" "got $code" test "$code" = 200
check "all $MIGRATIONS migrations applied" "no 'Applied $MIGRATIONS migration(s)' in logs" \
  logs_have "$APP1" "Applied $MIGRATIONS migration(s)"
check "empty-roster warning at boot" "no 'No active mentors' warning in logs" \
  logs_have "$APP1" "No active mentors"
code=$(http_code "http://127.0.0.1:$PORT1/users/profile")
check "protected endpoint 401 without token" "GET /users/profile gave $code" test "$code" = 401

# ── 2. Seed from inside the image ──────────────────────────────────────────
log "Seed mentors with npm run seed:dist (twice — must be idempotent)"
counts() {
  psql_q worthygoals "SELECT (SELECT count(*) FROM mentors) || '/' ||
    (SELECT count(*) FROM roles) || '/' || (SELECT count(*) FROM permissions) || '/' ||
    (SELECT count(*) FROM \"role-permissions\")"
}
check "seed:dist runs in the container" "seed exited non-zero" \
  docker exec "$APP1" npm run --silent seed:dist
active=$(psql_q worthygoals "SELECT string_agg(slug, ',' ORDER BY slug) FROM mentors WHERE \"isActive\"")
check "mentors exist after seed" "active mentors: '${active}'" test "$active" = "goggs,lyra,marcus"
first=$(counts)
docker exec "$APP1" npm run --silent seed:dist >/dev/null 2>&1
second=$(counts)
check "seed idempotent (mentors/roles/perms/links $first → $second)" "counts changed" \
  test "$first" = "$second"

# ── 3. Restart ─────────────────────────────────────────────────────────────
log "Restart: schema must be reported up to date, roster no longer empty"
since=$(date -u +%Y-%m-%dT%H:%M:%SZ)
sleep 1
docker restart "$APP1" >/dev/null
wait_healthy "$APP1" 120 || fail "healthy after restart" "$APP1 not healthy"
restart_logs=$(docker logs --since "$since" "$APP1" 2>&1)
check "restart reports schema up to date" "no 'Schema up to date' after restart" \
  grep -qF "Schema up to date" <<<"$restart_logs"
check "no empty-roster warning once seeded" "warning still logged after seeding" \
  test "$(grep -cF 'No active mentors' <<<"$restart_logs")" = 0

# ── 4. Signals ─────────────────────────────────────────────────────────────
log "docker stop must exit promptly (SIGTERM reaches node through tini)"
stop_start=$(date +%s)
docker stop -t 30 "$APP1" >/dev/null
stop_secs=$(( $(date +%s) - stop_start ))
exit_code=$(docker inspect -f '{{.State.ExitCode}}' "$APP1")
check "docker stop exits promptly (${stop_secs} s, exit ${exit_code})" \
  "took ${stop_secs} s / exit ${exit_code} — 137 means it was SIGKILLed" \
  test "$stop_secs" -lt 10 -a "$exit_code" != 137

# ── 5. Two replicas on one fresh database ──────────────────────────────────
log "Two app containers started together on a fresh database"
psql_q postgres "CREATE DATABASE wg_concurrent" >/dev/null
APP2A="$RUN-app2a" APP2B="$RUN-app2b"
run_app "$APP2A" "$PORT2" wg_concurrent
run_app "$APP2B" "$PORT3" wg_concurrent
ok=1
wait_healthy "$APP2A" 150 || ok=0
wait_healthy "$APP2B" 150 || ok=0
check "both replicas healthy" "one or both failed to boot" test "$ok" = 1
applied=$(count_in_logs "Applied $MIGRATIONS migration(s)" "$APP2A" "$APP2B")
uptodate=$(count_in_logs "Schema up to date" "$APP2A" "$APP2B")
check "advisory lock: one migrated, the other found it done" \
  "applied=$applied up-to-date=$uptodate (want 1/1)" \
  test "$applied" = 1 -a "$uptodate" = 1
docker rm -f "$APP2A" "$APP2B" >/dev/null

# ── 6. Lock wait outlives statement_timeout (M4) ───────────────────────────
log "A replica waits ~${LOCK_HOLD_SECONDS} s for a held migration lock, then boots"
psql_q postgres "CREATE DATABASE wg_lockwait" >/dev/null
# Advisory locks are per database, so hold it in the app's database.
docker exec -d "$PG" psql -U postgres -d wg_lockwait \
  -c "SELECT pg_advisory_lock($LOCK_ID); SELECT pg_sleep($LOCK_HOLD_SECONDS);"
hold_start=$(date +%s)
for _ in $(seq 1 20); do
  held=$(psql_q wg_lockwait "SELECT count(*) FROM pg_locks WHERE locktype='advisory' AND objid=$LOCK_ID AND granted")
  [ "$held" = 1 ] && break
  sleep 0.5
done
check "lock held by another session" "pg_locks shows no granted advisory lock" test "$held" = 1
# Which setting bounds a pg_advisory_lock wait? Probe both while it is held.
probe() { # probe <setting>: wait for the held lock with only <setting> = 1 s
  docker exec "$PG" psql -U postgres -d wg_lockwait -tA \
    -c "SET $1 = '1s'" -c "SELECT pg_advisory_lock($LOCK_ID)" 2>&1
}
out=$(probe lock_timeout)
check "lock_timeout bounds a pg_advisory_lock wait" "got: $out" \
  grep -q "canceling statement due to lock timeout" <<<"$out"
out=$(probe statement_timeout)
check "statement_timeout also bounds it (the 30 s trap)" "got: $out" \
  grep -q "canceling statement due to statement timeout" <<<"$out"
APP3="$RUN-app3"
run_app "$APP3" "$PORT2" wg_lockwait
wait_healthy "$APP3" 180 || fail "waiting replica boots" "$APP3 not healthy"
waited=$(( $(date +%s) - hold_start ))
check "waiting replica booted after the lock freed (${waited} s > 30 s)" \
  "booted after ${waited} s; restarts=$(docker inspect -f '{{.RestartCount}}' "$APP3")" \
  test "$waited" -ge 30 -a "$(count_in_logs "Applied $MIGRATIONS migration(s)" "$APP3")" = 1
check "no timeout error while waiting" "logs show a canceled statement" \
  test "$(count_in_logs "canceling statement" "$APP3")" = 0

# ── 7. Readiness follows Postgres ──────────────────────────────────────────
log "Stopping Postgres: /ready must turn 503, /health stays 200"
docker stop "$PG" >/dev/null
code=$(http_code "http://127.0.0.1:$PORT2/ready")
check "/ready 503 with Postgres down" "got $code" test "$code" = 503
code=$(http_code "http://127.0.0.1:$PORT2/health")
check "/health 200 with Postgres down (liveness)" "got $code" test "$code" = 200

summary
exit "$FAILED"
