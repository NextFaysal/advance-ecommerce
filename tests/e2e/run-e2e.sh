#!/usr/bin/env bash
# Single-command E2E run (first real run: 2026-10-31, Wave 4D).
#
#   bash tests/e2e/run-e2e.sh
#
# What it does:
#   1. Loads apps/web/.env.local (DATABASE_URL + E2E_ADMIN_EMAIL /
#      E2E_ADMIN_PASSWORD / E2E_SEED_PRODUCT_SLUG — local test creds,
#      never committed anywhere else).
#   2. Seeds E2E fixtures (tests/e2e/seed-e2e.ts) and captures a FRESH
#      PENDING order id into E2E_SEED_ORDER_ID.
#   3. Builds the web app if .next is missing, starts the PRODUCTION
#      server on :3000 (reuses one already running), runs the full
#      Playwright suite headless, and kills the server it started.
#
# Prereqs (one-time): base seed (`pnpm db:seed`), first Owner created
# with the E2E credentials, `npx playwright install chromium`,
# local Postgres/Redis/Meilisearch up.
set -uo pipefail
cd "$(dirname "$0")/../.."

set -a
# NODE_ENV in .env.local is "development": NEVER export it into
# next build/start — a pre-set NODE_ENV makes the build compile with
# development React and static generation fails ("useContext null"
# prerender errors, Wave 4D first run). Production is forced below;
# Next still loads the rest of .env.local itself at runtime.
. <(grep -v '^NODE_ENV=' apps/web/.env.local)
set +a
export NODE_ENV=production
export PRISMA_ENGINES_MIRROR="${PRISMA_ENGINES_MIRROR:-https://cdn.npmmirror.com/binaries/prisma}"
PNPM="npx --yes pnpm@10.0.0"

echo "== Seeding E2E fixtures =="
SEED_OUT="$(npx tsx tests/e2e/seed-e2e.ts)" || { echo "$SEED_OUT"; echo "SEED FAILED"; exit 1; }
echo "$SEED_OUT"
export E2E_SEED_ORDER_ID_MOBILE="$(printf '%s\n' "$SEED_OUT" | sed -n 's/^E2E_SEED_ORDER_ID_MOBILE=//p' | tail -1)"
export E2E_SEED_ORDER_ID_DESKTOP="$(printf '%s\n' "$SEED_OUT" | sed -n 's/^E2E_SEED_ORDER_ID_DESKTOP=//p' | tail -1)"
if [ -z "$E2E_SEED_ORDER_ID_MOBILE" ] || [ -z "$E2E_SEED_ORDER_ID_DESKTOP" ]; then
  echo "Could not capture fixture order ids"; exit 1
fi

# Always start from a FRESH server: the login rate limiter is
# per-process memory when REDIS_URL is unset, and a leftover server
# would carry an exhausted budget (and possibly a stale build) into
# the run. This runner owns port 3000 for the duration of the run.
if curl -sf -o /dev/null --max-time 3 http://localhost:3000; then
  echo "== Port 3000 busy — stopping the leftover server =="
  fuser -k 3000/tcp 2>/dev/null || pkill -f "next-server" || true
  sleep 2
fi

STARTED_SERVER=""
if curl -sf -o /dev/null --max-time 3 http://localhost:3000; then
  echo "== Reusing server already on :3000 =="
else
  if [ ! -f apps/web/.next/BUILD_ID ]; then
    echo "== Building web app (no .next found) =="
    $PNPM --filter web build || { echo "BUILD FAILED"; exit 1; }
  fi
  echo "== Starting production server on :3000 =="
  $PNPM --filter web start > /tmp/e2e-server.log 2>&1 &
  STARTED_SERVER=$!
  for i in $(seq 1 60); do
    curl -sf -o /dev/null --max-time 2 http://localhost:3000 && break
    sleep 2
  done
fi

cleanup() {
  if [ -n "$STARTED_SERVER" ]; then
    kill "$STARTED_SERVER" 2>/dev/null || true
    # `pnpm start` wraps `next start`, whose real process renames
    # itself "next-server (v…)" — killing the wrapper alone leaves
    # the server (and its rate-limit state) alive. Kill by port.
    sleep 1
    fuser -k 3000/tcp 2>/dev/null || true
  fi
}
trap cleanup EXIT

echo "== Running Playwright suite =="
npx playwright test "$@"
STATUS=$?
echo "== Playwright exit code: $STATUS =="
exit $STATUS
