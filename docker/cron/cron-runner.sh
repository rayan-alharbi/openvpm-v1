#!/bin/sh
# OpenVPM Local Cron Runner with file locking and error recovery
set -eu

JOB_NAME="${1:-}"
if [ -z "$JOB_NAME" ]; then
  echo "[$(date -Iseconds)] [cron] Error: Missing job name argument." >&2
  exit 1
fi

WEB_URL="${WEB_URL:-http://web:3000}"
CRON_SECRET="${CRON_SECRET:-}"
LOCK_FILE="/var/lock/cron-${JOB_NAME}.lock"

if [ -z "$CRON_SECRET" ]; then
  echo "[$(date -Iseconds)] [cron] Skipped ${JOB_NAME}: CRON_SECRET is not set."
  exit 0
fi

# Acquire non-blocking advisory file lock to prevent concurrent overlapping executions
exec 200>"$LOCK_FILE"
if ! flock -n 200; then
  echo "[$(date -Iseconds)] [cron] Job ${JOB_NAME} is already running. Skipping this tick."
  exit 0
fi

echo "[$(date -Iseconds)] [cron] Starting background task: ${JOB_NAME}..."

# Execute HTTP call to local internal Next.js endpoint with bearer token
HTTP_STATUS=$(curl -s -o /tmp/cron_response.json -w "%{http_code}" \
  -H "Authorization: Bearer ${CRON_SECRET}" \
  --connect-timeout 10 \
  --max-time 120 \
  "${WEB_URL}/api/cron/${JOB_NAME}" || echo "000")

if [ "$HTTP_STATUS" -ge 200 ] && [ "$HTTP_STATUS" -lt 300 ]; then
  echo "[$(date -Iseconds)] [cron] Job ${JOB_NAME} succeeded with HTTP ${HTTP_STATUS}."
else
  echo "[$(date -Iseconds)] [cron] Job ${JOB_NAME} failed with HTTP ${HTTP_STATUS}. Response: $(cat /tmp/cron_response.json 2>/dev/null || echo 'none')" >&2
fi
