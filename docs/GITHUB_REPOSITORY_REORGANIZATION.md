# 會流 GitHub Repo 整理紀錄

## Repo 邊界

- 建立專用來源 repo：<https://github.com/takowblu/flowmeet>。
- `flowmeet/main` 是「會流」唯一原始碼主線；初始 commit 為 `060b12a`。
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
- GitHub Actions 尚未啟用。GitHub 拒絕目前 PAT 推送 workflow，明確回報該 PAT 缺少 `workflow` scope；workflow 檔尚未提交到 repo，也沒有假裝自動部署已完成。
- 啟用自動發布需提供具備 `workflow` scope 的 repo token，將其保存為 `flowmeet` repo 的 `PAGES_DEPLOY_TOKEN` Actions secret，再提交 Actions workflow。token 不應寫入 repo。

## 保護原則

- 不在 `stt_meeting_dashboard` 髒工作樹切分支、改寫或清理修改。
- `flowmeet` 是唯一預設來源與部署目標。舊 repo 不再參與新部署。
