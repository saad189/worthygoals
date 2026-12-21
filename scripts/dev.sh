#!/usr/bin/env bash
set -e

ROOT="$(cd "$(dirname "$0")/.." && pwd)"

echo ""
echo "Worthy Goals — local dev"
echo "─────────────────────────"

if ! docker info > /dev/null 2>&1; then
  echo "  ✗ Docker is not running — open Docker Desktop first"
  exit 1
fi

# Postgres and Redis, defined in docker-compose.yml.
docker compose -f "$ROOT/docker-compose.yml" up -d --wait

echo ""
echo "  Starting backend (NODE_ENV=local)…"
echo ""

cd "$ROOT/worthygoals-backend"
npm run start:local
