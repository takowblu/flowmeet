# 會流 · Flowmeet

會議記錄與專案工作台。會議錄音、逐字稿、結論和待辦可連回同一個專案脈絡。此 repo 只維護「會流」目前版本；舊 release 不以多份 HTML 留在主線。

## 線上服務

GitHub Pages：<https://takowblu.github.io/flowmeet/current.html>

`node scripts/deploy_pages.js` 會將 `public/` 發布到此 repo 的 `gh-pages` 根目錄。部署設定讀取未提交的 `.env`；`GIT_REPO_URL` 和 `PAGES_REPOSITORY` 都指向 `takowblu/flowmeet`，`PAGES_PATH=/`。舊 repo 不再作為預設發布目標。

Pages 的自動部署 workflow 尚未啟用；目前透過本機發布腳本部署。Repository CI 和手動 macOS release workflow 會使用 GitHub Actions。發布憑證不會提交到 repo。

目前 Pages、Mac 本機 helper、Apple SpeechAnalyzer 與簽署安裝包的實際狀態，請看[開發與部署現況](docs/DEVELOPMENT_STATUS.md)。Pages 是瀏覽器版，首次使用會下載瀏覽器 Whisper 模型；它不會呼叫 Mac helper，也不提供跨裝置資料同步。
## 本機執行

需要 Node.js 22.5 或更新版本。執行 `node server.js`，再開啟 <http://127.0.0.1:4173>。本機 SQLite 和錄音放在 `data/`，不會提交到 Git。

### Optional native Whisper on macOS

Local Web Whisper remains available by default. To show the optional native Whisper action in the meeting review UI, install a compatible `whisper-cli` executable and a GGML model locally, then start Flowmeet with `FLOWMEET_WHISPER_CLI` and `FLOWMEET_WHISPER_MODEL` pointing to those files:

```sh
FLOWMEET_WHISPER_CLI=/absolute/path/to/whisper-cli FLOWMEET_WHISPER_MODEL=/absolute/path/to/ggml-model.bin node server.js
```

`FLOWMEET_WHISPER_BACKEND` optionally selects how the local CLI runs:

- `auto` (default) leaves backend selection to the installed whisper.cpp build.
- `cpu` disables GPU inference with whisper.cpp's `-ng` option.
- `metal` leaves GPU inference enabled. On Intel macOS, Flowmeet enables Metal shared buffers for the child process because the tested Radeon Pro 560 failed with private buffers.

The current five-repetition physical Intel CPU/Metal smoke results and their limits are recorded in [the benchmark report](docs/speech-benchmark-intel-physical-2026-12-26.md). They cover short single-language read speech, not bilingual meetings. Physical Apple Silicon remains untested; hosted arm64 CI is not a substitute.

Keep both files on the Mac. The server checks both paths at startup and only transcribes recordings already stored under its own data directory.

The optional CLI and its model are local Whisper components, not Apple's SpeechAnalyzer. If either setting is missing, the native action is hidden and Web Whisper remains available. Native transcription is local and does not fall back to a cloud service. Apple SpeechAnalyzer has no integrated provider yet; see [the current status](docs/DEVELOPMENT_STATUS.md).

### Optional native live transcription

For local live recognition, first build the persistent helper with `npm run build:live-whisper`, then set `FLOWMEET_WHISPER_LIVE_HELPER` to the built executable and `FLOWMEET_WHISPER_MODEL` to a local GGML model. Flowmeet checks the helper's protocol version and model readability before advertising native live availability; otherwise live capture stays on the existing browser provider. Native audio stays on the Mac. The browser recorder continues saving independently if recognition fails or its queue fills. See [the macOS speech notes](docs/MACOS_SPEECH.md) for the helper protocol, limits, and cancellation behavior.

Saved project vocabulary is sent as a bounded, local `--prompt` argument to whisper.cpp only. Whisper treats this as a soft textual bias, so spelling is not guaranteed. The browser Web Whisper path remains unchanged because the pinned Transformers.js API does not expose a supported prompt option.

## 專案結構

- `public/`：GitHub Pages 服務和 Agent 匯出提示詞。
- `server.js`、`db.js`：本機服務與資料存取。
- `scripts/`：部署或維護工具。
- `docs/`：產品與 repo 維護文件。

## 資料安全

`.env`、瀏覽器資料、SQLite 資料庫、錄音和本機執行資料不屬於原始碼，不要提交。請以 JSON 資料匯出和獨立錄音 ZIP 保存使用者資料。
