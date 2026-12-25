#!/bin/bash
set -euo pipefail

APP_PATH="${1:?Usage: smoke-test-macos-companion.sh /path/to/Flowmeet.app}"
EXECUTABLE="$APP_PATH/Contents/MacOS/Flowmeet"
WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/flowmeet-companion-smoke.XXXXXX")"
DATA_DIR="$WORK_DIR/ApplicationSupport"
COOKIE_JAR="$WORK_DIR/cookies"
APP_PID=""
BASE_URL=""

cleanup() {
  if [[ -n "$APP_PID" ]] && kill -0 "$APP_PID" 2>/dev/null; then
    kill -USR1 "$APP_PID" 2>/dev/null || true
    wait "$APP_PID" 2>/dev/null || true
  fi
  rm -rf "$WORK_DIR"
}
trap cleanup EXIT

start_companion() {
  local suffix="$1"
  local ready_file="$WORK_DIR/ready-url-$suffix"
  local app_log="$WORK_DIR/app-$suffix.log"

  FLOWMEET_COMPANION_NO_OPEN=1 \
  FLOWMEET_COMPANION_READY_FILE="$ready_file" \
  FLOWMEET_COMPANION_DATA_DIR="$DATA_DIR" \
    "$EXECUTABLE" --smoke-test >"$app_log" 2>&1 &
  APP_PID=$!

  for _ in $(seq 1 80); do
    if [[ -s "$ready_file" ]]; then break; fi
    if ! kill -0 "$APP_PID" 2>/dev/null; then
      cat "$app_log" >&2
      echo "Companion exited before becoming ready." >&2
      exit 1
    fi
    sleep 0.25
  done

  if [[ ! -s "$ready_file" ]]; then
    cat "$app_log" >&2
    echo "Companion did not become ready in 20 seconds." >&2
    exit 1
  fi

  local entry_url
  entry_url="$(cat "$ready_file")"
  case "$entry_url" in
    http://127.0.0.1:*) ;;
    *) echo "Companion returned a non-loopback URL." >&2; exit 1 ;;
  esac
  BASE_URL="${entry_url%%/__local/bootstrap*}"
  curl --fail --silent --show-error --location --cookie-jar "$COOKIE_JAR" "$entry_url" >/dev/null
  curl --fail --silent --show-error --cookie "$COOKIE_JAR" "$BASE_URL/api/bootstrap" >/dev/null
  curl --fail --silent --show-error --cookie "$COOKIE_JAR" "$BASE_URL/AGENT_EXPORT_PROMPT.txt?v=3" >/dev/null
}

stop_companion() {
  local stopped_url="$BASE_URL"
  kill -USR1 "$APP_PID"
  wait "$APP_PID"
  APP_PID=""
  if curl --fail --silent --max-time 1 --cookie "$COOKIE_JAR" "$stopped_url/api/bootstrap" >/dev/null 2>&1; then
    echo "Server is still running after the companion stopped." >&2
    exit 1
  fi
}

start_companion first
curl --fail --silent --show-error --cookie "$COOKIE_JAR" \
  --header "Origin: $BASE_URL" \
  --header 'Content-Type: application/json' \
  --data '{"name":"Companion smoke persisted","description":"Smoke test"}' \
  "$BASE_URL/api/projects" >/dev/null
stop_companion

test -s "$DATA_DIR/app.sqlite"
start_companion second
BOOTSTRAP="$(curl --fail --silent --show-error --cookie "$COOKIE_JAR" "$BASE_URL/api/bootstrap")"
if [[ "$BOOTSTRAP" != *'Companion smoke persisted'* ]]; then
  echo "Saved data was not available after companion relaunch." >&2
  exit 1
fi
stop_companion

echo "Companion startup, authenticated loopback, data persistence, and owned-service shutdown passed."
