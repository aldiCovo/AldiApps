#!/usr/bin/env bash
# Runs the eval on this computer with Docker only: pgvector, the service indexed with the
# fixture catalog, then the 40 questions against it. Needs GEMINI_API_KEY in the environment
# or in ~/.config/assistant/gemini.env.
# Results in target/eval-reports: eval-report.md (readable), eval-summary.json,
# TEST-assistant-eval.xml (JUnit) and eval-metrics.prom (Prometheus; not pushed from here).
set -euo pipefail
cd "$(dirname "$0")/.."

# The key comes from the environment, or from a private file outside the repo.
KEY_FILE=${ASSISTANT_ENV_FILE:-$HOME/.config/assistant/gemini.env}
if [ -z "${GEMINI_API_KEY:-}" ] && [ -f "$KEY_FILE" ]; then
  set -a; . "$KEY_FILE"; set +a
fi
if [ -z "${GEMINI_API_KEY:-}" ]; then
  echo "Set GEMINI_API_KEY, or put GEMINI_API_KEY=... in $KEY_FILE (chmod 600)." >&2
  exit 1
fi
TOKEN=$(openssl rand -hex 32)
NAME=assistant-eval

cleanup() { docker rm -f "$NAME" >/dev/null 2>&1 || true; docker compose down >/dev/null 2>&1 || true; }
trap cleanup EXIT

docker compose up -d
# A fresh index each run, so earlier runs can't change the result.
# Over TCP: on a new volume, PostgreSQL first runs a temporary server that only has the socket.
docker compose exec -T pgvector sh -c 'until pg_isready -h 127.0.0.1 -U assistant -q; do sleep 1; done'
docker compose exec -T pgvector psql -U assistant -d assistant -q -c 'DROP TABLE IF EXISTS vector_store, index_state, flyway_schema_history'
docker build -q -t assistant-service:eval . >/dev/null
docker run -d --name "$NAME" -p 18080:8080 -v "$PWD/eval":/app/eval:ro \
  -e GEMINI_API_KEY -e INTERNAL_TOKEN="$TOKEN" \
  -e DATABASE_URL=jdbc:postgresql://host.docker.internal:5433/assistant \
  -e DATABASE_USER=assistant -e DATABASE_PASSWORD=assistant \
  -e ASSISTANT_CATALOG_FIXTURE=eval/fixtures/catalog.json \
  ${ASSISTANT_MIN_SCORE:+-e ASSISTANT_MIN_SCORE} ${ASSISTANT_CHAT_MODEL:+-e ASSISTANT_CHAT_MODEL} \
  assistant-service:eval >/dev/null

docker run --rm -v "$PWD":/src -v "$HOME/.m2":/root/.m2 -w /src \
  -e EVAL_BASE_URL=http://host.docker.internal:18080 -e EVAL_TOKEN="$TOKEN" -e EVAL_DELAY_MS="${EVAL_DELAY_MS:-4000}" \
  -e GEMINI_API_KEY -e EVAL_COMMIT="$(git describe --always --dirty --abbrev=7 --exclude='*')" \
  maven:3.9-eclipse-temurin-25 mvn -B -q -Peval test || STATUS=$?

echo
cat target/eval-reports/eval-report.md 2>/dev/null | head -26 || true
exit "${STATUS:-0}"
