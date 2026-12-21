#!/bin/zsh

PROJECT_DIR="$(cd "$(dirname "$0")" && pwd)"
PORT="${PORT:-4173}"
URL="http://127.0.0.1:${PORT}"

if ! command -v node >/dev/null 2>&1; then
  echo "找不到 Node.js。請先安裝 Node.js 22.5 或更新版本，再重新開啟此檔案。"
  echo "按 Return 關閉視窗。"
  read -r
  exit 1
fi

if ! node -e "require('node:sqlite')" >/dev/null 2>&1; then
  echo "目前的 Node.js 不支援內建 SQLite。請使用 Node.js 22.5 或更新版本。"
  echo "按 Return 關閉視窗。"
  read -r
  exit 1
fi

mkdir -p "$PROJECT_DIR/data"
if curl --silent --fail "$URL/api/bootstrap" >/dev/null 2>&1; then
  open "$URL"
  echo "會流已經在執行：$URL"
  exit 0
fi

cd "$PROJECT_DIR" || exit 1
nohup node "$PROJECT_DIR/server.js" >>"$PROJECT_DIR/data/server.log" 2>&1 </dev/null &
SERVER_PID=$!
echo "$SERVER_PID" > "$PROJECT_DIR/data/server.pid"

for attempt in {1..30}; do
  if curl --silent --fail "$URL/api/bootstrap" >/dev/null 2>&1; then
    open "$URL"
    echo "會流已啟動：$URL"
    echo "如需停止，開啟 stop.command。"
    exit 0
  fi
  sleep 1
done

echo "會流未能啟動。啟動記錄：$PROJECT_DIR/data/server.log"
  echo "按 Return 關閉視窗。"
  read -r
exit 1
