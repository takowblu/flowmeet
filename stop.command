#!/bin/zsh

PROJECT_DIR="$(cd "$(dirname "$0")" && pwd)"
PID_FILE="$PROJECT_DIR/data/server.pid"

if [[ ! -f "$PID_FILE" ]]; then
  echo "找不到會流的本機服務程序。"
  echo "按 Return 關閉視窗。"
  read -r
  exit 0
fi

SERVER_PID="$(<"$PID_FILE")"
if [[ ! "$SERVER_PID" =~ '^[0-9]+$' ]] || ! kill -0 "$SERVER_PID" 2>/dev/null; then
  rm -f "$PID_FILE"
  echo "服務已停止，已清除過期程序紀錄。"
  echo "按 Return 關閉視窗。"
  read -r
  exit 0
fi

COMMAND_LINE="$(ps -p "$SERVER_PID" -o command= 2>/dev/null)"
if [[ "$COMMAND_LINE" != *"$PROJECT_DIR/server.js"* ]]; then
  echo "程序紀錄已不再指向會流服務；為保護其他程序，未執行停止。"
  rm -f "$PID_FILE"
  echo "按 Return 關閉視窗。"
  read -r
  exit 1
fi

kill -TERM "$SERVER_PID"
rm -f "$PID_FILE"
echo "會流本機服務已停止。"
