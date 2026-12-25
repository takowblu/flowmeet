#!/bin/bash
set -euo pipefail

APP_PATH="${1:?Usage: smoke-test-macos-companion.sh /path/to/Flowmeet.app}"
EXECUTABLE="$APP_PATH/Contents/MacOS/Flowmeet"
WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/flowmeet-companion-smoke.XXXXXX")"
DATA_DIR="$WORK_DIR/ApplicationSupport"
NODE="$APP_PATH/Contents/Resources/Runtime/node"
APP_PID=""
BASE_URL=""
SESSION_TOKEN=""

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
  FLOWMEET_COMPANION_INSTALL_MODEL=1 \
  FLOWMEET_COMPANION_DATA_DIR="$DATA_DIR" \
    "$EXECUTABLE" --smoke-test >"$app_log" 2>&1 &
  APP_PID=$!

  for _ in $(seq 1 960); do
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
    echo "Companion did not finish first-run model setup and become ready in 4 minutes." >&2
    exit 1
  fi

  local entry_url
  entry_url="$(cat "$ready_file")"
  case "$entry_url" in
    http://127.0.0.1:*) ;;
    *) echo "Companion returned a non-loopback URL." >&2; exit 1 ;;
  esac
  BASE_URL="${entry_url%%/__local/bootstrap*}"
  LAUNCH_TOKEN="${entry_url##*#}"
  if [[ ! "$LAUNCH_TOKEN" =~ ^[a-f0-9]{64}$ ]]; then
    echo "Companion returned an invalid one-time launch token." >&2
    exit 1
  fi
  BOOTSTRAP_HTML="$(curl --fail --silent --show-error "$BASE_URL/__local/bootstrap")"
  if [[ "$BOOTSTRAP_HTML" == *"$LAUNCH_TOKEN"* ]]; then
    echo "Bootstrap page exposed the one-time launch token." >&2
    exit 1
  fi
  SESSION_JSON="$(curl --fail --silent --show-error \
    --header "Origin: $BASE_URL" \
    --header 'Content-Type: application/json' \
    --data "{\"token\":\"$LAUNCH_TOKEN\"}" \
    "$BASE_URL/__local/session")"
  SESSION_TOKEN="$(printf '%s' "$SESSION_JSON" | "$NODE" -e 'let data="";process.stdin.setEncoding("utf8");process.stdin.on("data",chunk=>data+=chunk);process.stdin.on("end",()=>process.stdout.write(JSON.parse(data).sessionToken));')"
  if [[ ! "$SESSION_TOKEN" =~ ^[a-f0-9]{64}$ ]]; then
    echo "Companion returned an invalid session token." >&2
    exit 1
  fi
  curl --fail --silent --show-error --header "Authorization: Bearer $SESSION_TOKEN" "$BASE_URL/api/bootstrap" >/dev/null
  curl --fail --silent --show-error --header "Authorization: Bearer $SESSION_TOKEN" "$BASE_URL/AGENT_EXPORT_PROMPT.txt?v=3" >/dev/null
  local speech_capabilities
  speech_capabilities="$(curl --fail --silent --show-error --header "Authorization: Bearer $SESSION_TOKEN" "$BASE_URL/api/speech/capabilities")"
  if ! printf '%s' "$speech_capabilities" | "$NODE" -e '
    let body = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", chunk => body += chunk);
    process.stdin.on("end", () => {
      const capability = JSON.parse(body).speech?.engines?.whisperNative?.liveStreaming;
      if (!capability?.available || capability.protocol !== "flowmeet-whisper-framed-v1") {
        console.error("Packaged live Whisper helper is unavailable or failed its protocol probe.");
        process.exitCode = 1;
      }
    });
  '; then
    printf '%s\n' "$speech_capabilities" >&2
    cat "$app_log" >&2
    return 1
  fi
  if [[ "$suffix" == "first" ]]; then
    FLOWMEET_PACKAGED_HELPER="$APP_PATH/Contents/Resources/Bin/flowmeet-whisper-live" \
    FLOWMEET_PACKAGED_MODEL="$DATA_DIR/models/ggml-base-q5_1.bin" \
    FLOWMEET_APP_LIB="$(cd "$APP_PATH/Contents/Resources/app/lib" && pwd)" \
      "$NODE" -e '
      const { spawn } = require("node:child_process");
      const { encodeFrame, decodeFrames } = require(process.env.FLOWMEET_APP_LIB + "/live-whisper-protocol.js");
      const child = spawn(process.env.FLOWMEET_PACKAGED_HELPER, [process.env.FLOWMEET_PACKAGED_MODEL, "cpu"], { stdio: ["pipe", "pipe", "pipe"] });
      const startedAt = Date.now();
      let output = Buffer.alloc(0), stderr = "", sentStop = false, sawComplete = false, settled = false;
      const timeout = setTimeout(() => finish(new Error("Bundled helper did not start and stop within 300 seconds (elapsed " + (Date.now() - startedAt) + " ms).")), 300000);
      function finish(error) {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        if (error) { child.kill("SIGKILL"); console.error(error.message + (stderr ? "\nFull helper stderr:\n" + stderr : "")); process.exitCode = 1; }
      }
      child.stderr.setEncoding("utf8");
      child.stderr.on("data", chunk => { stderr += chunk; });
      child.stdout.on("data", chunk => {
        try {
          const decoded = decodeFrames(Buffer.concat([output, chunk]));
          output = decoded.remainder;
          for (const event of decoded.frames) {
            if (event.type === "error") return finish(new Error("Bundled helper reported " + event.code + "."));
            if (event.type === "ready" && !sentStop) { sentStop = true; console.log("Bundled helper loaded verified model in " + (Date.now() - startedAt) + " ms."); child.stdin.write(encodeFrame("stop")); }
            if (event.type === "complete") { sawComplete = true; child.stdin.end(); }
          }
        } catch (error) { finish(error); }
      });
      child.once("error", error => finish(error));
      child.once("close", code => {
        if (settled) return;
        if (code === 0 && sentStop && sawComplete) { console.log("Bundled helper ready/stop exchange completed in " + (Date.now() - startedAt) + " ms."); finish(); }
        else finish(new Error("Bundled helper exited before a complete ready/stop exchange (exit " + code + ")."));
      });
      child.stdin.on("error", error => finish(error));
      child.once("spawn", () => child.stdin.write(encodeFrame("start", { language: "auto" })));
      '
  fi
}

stop_companion() {
  local stopped_url="$BASE_URL"
  kill -USR1 "$APP_PID"
  wait "$APP_PID"
  APP_PID=""
  if curl --fail --silent --max-time 1 --header "Authorization: Bearer $SESSION_TOKEN" "$stopped_url/api/bootstrap" >/dev/null 2>&1; then
    echo "Server is still running after the companion stopped." >&2
    exit 1
  fi
}

start_companion first
curl --fail --silent --show-error --header "Authorization: Bearer $SESSION_TOKEN" \
  --header "Origin: $BASE_URL" \
  --header 'Content-Type: application/json' \
  --data '{"name":"Companion smoke persisted","description":"Smoke test"}' \
  "$BASE_URL/api/projects" >/dev/null
stop_companion

test -s "$DATA_DIR/app.sqlite"
start_companion second
BOOTSTRAP="$(curl --fail --silent --show-error --header "Authorization: Bearer $SESSION_TOKEN" "$BASE_URL/api/bootstrap")"
if [[ "$BOOTSTRAP" != *'Companion smoke persisted'* ]]; then
  echo "Saved data was not available after companion relaunch." >&2
  exit 1
fi
stop_companion

echo "Model download/hash verification, bundled helper/model ready-stop exchange, authenticated loopback, data persistence, and owned-service shutdown passed."
