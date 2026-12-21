# 會流 · Flowmeet

會議記錄與專案工作台。會議錄音、逐字稿、結論和待辦可連回同一個專案脈絡。此 repo 只維護「會流」目前版本；舊 release 不以多份 HTML 留在主線。

## 線上服務

GitHub Pages 由 `main` 分支的 `.github/workflows/deploy-pages.yml` 發布 `public/`。主線更新後會自動發布，不需要在開發電腦保存 GitHub PAT。

## 本機執行

需要 Node.js 22.5 或更新版本。執行 `node server.js`，再開啟 <http://127.0.0.1:4173>。本機 SQLite 和錄音放在 `data/`，不會提交到 Git。

## 專案結構

- `public/`：GitHub Pages 服務和 Agent 匯出提示詞。
- `server.js`、`db.js`：本機服務與資料存取。
- `scripts/`：部署或維護工具。
- `docs/`：產品與 repo 維護文件。

## 資料安全

`.env`、瀏覽器資料、SQLite 資料庫、錄音和本機執行資料不屬於原始碼，不要提交。請以 JSON 資料匯出和獨立錄音 ZIP 保存使用者資料。
