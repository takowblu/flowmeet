# 會流 GitHub Repo 整理紀錄

> Historical record of the initial repository/Pages setup. For the current source, deployment commit, browser behavior, and release readiness, see [DEVELOPMENT_STATUS.md](DEVELOPMENT_STATUS.md).

## Repo 邊界

- 建立專用來源 repo：<https://github.com/takowblu/flowmeet>。
- `takowblu/flowmeet` 是「會流」的原始碼 repository；初始匯入 commit 為 `060b12a`。目前功能 PR 以 `develop` 為 base；此歷史紀錄不代表現在的整合分支狀態。
- GitHub Pages 發布到 `flowmeet/gh-pages` 根目錄，正式入口為 `https://takowblu.github.io/flowmeet/current.html`。舊 repo 不再作為預設來源或發布目標。
- `stt_meeting_dashboard` 的 `main` 保持原狀；那個 repo 是另一個產品，旁邊的本機 clone 有大量未提交修改，本次沒有碰觸。

## Pages 發布樹清理

- 將 `public/` 發布到 Flowmeet repo 的 `gh-pages` 根目錄，穩定入口只保留 `index.html` 和 `current.html`。
- 舊 repo 不再是預設部署位置，也不再更新轉址入口。
- 先前曾在舊 repo 建立 tag `flowmeet-legacy-pages-2026-12-21` 固定清理前狀態；舊 repo 不再作為目前服務的依賴。

## Repo 結構

```text
flowmeet/
├── public/                 # Pages 靜態服務
├── server.js               # 本機服務
├── db.js
├── scripts/deploy_pages.js # 將 public 發布到 Flowmeet Pages 根目錄
├── docs/
└── README.md
```

`.env`、`data/`、SQLite、錄音和本機資料已由 `.gitignore` 排除，沒有提交。

## 部署現況與下一步

- `GIT_REPO_URL` 和 `PAGES_REPOSITORY` 都指向 `takowblu/flowmeet`；`PAGES_PATH=/`。`scripts/deploy_pages.js` 讀取這些設定和 `GIT_KEY`，也可由 `PAGES_DEPLOY_TOKEN` 環境變數覆寫。
- 當時 GitHub 拒絕以該 PAT 推送 Pages deployment workflow，原因是缺少 `workflow` scope。這是初始整理時的狀態；目前 repository CI 與 macOS release workflow 已使用 GitHub Actions。Pages 目前仍由本機腳本手動發布，詳見現況頁。
- 啟用自動發布需提供具備 `workflow` scope 的 repo token，將其保存為 `flowmeet` repo 的 `PAGES_DEPLOY_TOKEN` Actions secret，再提交 Actions workflow。token 不應寫入 repo。

## 保護原則

- 不在 `stt_meeting_dashboard` 髒工作樹切分支、改寫或清理修改。
- `flowmeet` 是唯一預設來源與部署目標。舊 repo 不再參與新部署。
