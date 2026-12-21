# 會流 GitHub Repo 整理紀錄

## Repo 邊界

- 建立專用來源 repo：<https://github.com/takowblu/flowmeet>。
- `flowmeet/main` 是「會流」唯一原始碼主線；初始 commit 為 `060b12a`。
- 保留既有 Pages 網址 `https://takowblu.github.io/stt_meeting_dashboard/meetroom/current.html`，避免換 origin 後令使用者無法讀取原瀏覽器的 IndexedDB 資料。
- `stt_meeting_dashboard` 的 `main` 保持原狀；那個 repo 是另一個產品，旁邊的本機 clone 有大量未提交修改，本次沒有碰觸。

## Pages 發布樹清理

- 以 `flowmeet` 的 `public/` 更新既有 Pages repo 的 `gh-pages/meetroom/` 子目錄。
- 穩定入口只保留 `index.html` 和 `current.html`；從目前發布樹移除舊 release 與別名 HTML。
- Pages 根目錄及 `meetroom/` 以外內容保留不動。
- 清理前 Pages commit 以 `flowmeet-legacy-pages-2026-12-21` tag 封存，tag 指向 `fbc163d9b02c94aa0530a4808b267bb5185be904`。舊 commit history 仍可追溯。
- 本次發布 commit：`581afece590ebed03689dbed8c7866e6c8adff68`。

## Repo 結構

```text
flowmeet/
├── public/                 # Pages 靜態服務
├── server.js               # 本機服務
├── db.js
├── scripts/deploy_pages.js # 保留 Pages 根目錄，只發布 /meetroom/
├── docs/
└── README.md
```

`.env`、`data/`、SQLite、錄音和本機資料已由 `.gitignore` 排除，沒有提交。

## 部署現況與下一步

- `GIT_REPO_URL` 現在指向 `takowblu/flowmeet`；`PAGES_REPOSITORY` 指向 `takowblu/stt_meeting_dashboard`，保留 Pages host。`scripts/deploy_pages.js` 讀取這兩項設定和 `GIT_KEY`，也可由 `PAGES_DEPLOY_TOKEN` / `PAGES_REPOSITORY` 環境變數覆寫。這次已由設定憑證成功發布。
- GitHub Actions 尚未啟用。GitHub 拒絕目前 PAT 推送 workflow，明確回報該 PAT 缺少 `workflow` scope；workflow 檔尚未提交到 repo，也沒有假裝自動部署已完成。
- 啟用自動發布需提供具備 `workflow` scope 的 repo token，將其保存為 `flowmeet` repo 的 `PAGES_DEPLOY_TOKEN` Actions secret，再提交 Actions workflow。token 不應寫入 repo。

## 保護原則

- 不在 `stt_meeting_dashboard` 髒工作樹切分支、改寫或清理修改。
- 不刪除 Pages 歷史 commit；只移除目前樹的舊入口，並以 tag 固定清理前狀態。
- 不更換服務 origin，除非先設計與驗證使用者瀏覽器資料搬遷流程。
