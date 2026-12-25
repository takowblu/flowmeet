#!/bin/bash
set -euo pipefail

APP_PATH="${1:?Usage: smoke-test-macos-companion.sh /path/to/Flowmeet.app}"
EXECUTABLE="$APP_PATH/Contents/MacOS/Flowmeet"
WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/flowmeet-companion-smoke.XXXXXX")"
READY_FILE="$WORK_DIR/ready-url"
APP_LOG="$WORK_DIR/app.log"
APP_PID=""

cleanup() {
  if [[ -n "$APP_PID" ]] && kill -0 "$APP_PID" 2>/dev/null; then
    kill -USR1 "$APP_PID" 2>/dev/null || true
    wait "$APP_PID" 2>/dev/null || true
  fi
  rm -rf "$WORK_DIR"
}
trap cleanup EXIT

FLOWMEET_COMPANION_NO_OPEN=1 \
FLOWMEET_COMPANION_READY_FILE="$READY_FILE" \
  "$EXECUTABLE" --smoke-test >"$APP_LOG" 2>&1 &
APP_PID=$!

for _ in $(seq 1 80); do
  if [[ -s "$READY_FILE" ]]; then break; fi
  if ! kill -0 "$APP_PID" 2>/dev/null; then
    cat "$APP_LOG" >&2
    echo "Companion exited before becoming ready." >&2
    exit 1
  fi
  sleep 0.25
done

if [[ ! -s "$READY_FILE" ]]; then
  cat "$APP_LOG" >&2
  echo "Companion did not become ready in 20 seconds." >&2
  exit 1
fi

ENTRY_URL="$(cat "$READY_FILE")"
case "$ENTRY_URL" in
  http://127.0.0.1:*) ;;
  *) echo "Companion returned a non-loopback URL." >&2; exit 1 ;;
esac
BASE_URL="${ENTRY_URL%%/__local/bootstrap*}"
curl --fail --silent --show-error --location --cookie-jar "$WORK_DIR/cookies" "$ENTRY_URL" >/dev/null
curl --fail --silent --show-error --cookie "$WORK_DIR/cookies" "$BASE_URL/api/bootstrap" >/dev/null
curl --fail --silent --show-error --cookie "$WORK_DIR/cookies" "$BASE_URL/AGENT_EXPORT_PROMPT.txt?v=3" >/dev/null

kill -USR1 "$APP_PID"
wait "$APP_PID"
APP_PID=""
if curl --fail --silent --max-time 1 --cookie "$WORK_DIR/cookies" "$BASE_URL/api/bootstrap" >/dev/null 2>&1; then
  echo "Server is still running after the companion stopped." >&2
  exit 1
fi

echo "Companion startup, loopback readiness, and owned-service shutdown passed."
