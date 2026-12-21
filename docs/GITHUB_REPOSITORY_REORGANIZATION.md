# 會流 GitHub Repo 整理規劃

## 目前盤點

- 目前產品工作目錄 `會議記錄網站1217` 沒有 `.git`，內容沒有可延續的 Git commit history。
- `.env` 指向 `takowblu/stt_meeting_dashboard`。該 repo 的 `main` 是另一個「智慧會議即時看板與待確認追蹤系統」產品，不是目前這份「會流」專案。
- 相鄰的 `會議記錄網站1212` clone 正位於 issue 開發分支，存在大量未提交修改、未追蹤驗證資料和重複命名檔案。不能將它當成乾淨的發布來源，也不能在這份工作樹上做整理提交。
- 目前 Pages 發布腳本把 `public/` 複製到既有 repo 的 `gh-pages/meetroom/`，並產生 `current.html` 及多個歷史 release/alias HTML。這讓一個 repo 同時承載不同產品原始碼和發布入口。
- GitHub API 只讀查詢受到目前網路環境阻擋，因此尚未確認線上 `gh-pages` 的完整檔案清單、分支頭和 Pages 設定回應。

## 建議目標

建立一個專用的 `flowmeet` GitHub repository，讓「會流」成為該 repo 唯一產品與唯一主線。保留 `stt_meeting_dashboard` 給其現有主線產品，避免把兩套產品塞進同一個 repo 或改寫另一個產品的 `main`。

```text
flowmeet/
├── public/                 # GitHub Pages 靜態服務
├── server.js               # 選用的本機服務
├── db.js
├── scripts/                # 本機檢查與建置工具
├── docs/
├── .github/workflows/      # 從 main 發布 Pages
├── .gitignore
└── README.md
```

`.env`、`data/`、本機資料庫、錄音、瀏覽器資料和測試輸出不納入 Git。GitHub Pages 只發布 `public/`。

## 舊版保留方式

- 新 repo 的 `main` 只放目前維護的「會流」版本，不再放多份 `release-N.html`。
- 建立專用 repo 時，以乾淨的初始提交和第一個穩定版本 tag 作為新的維護起點。
- 舊的 release HTML 不放在新 repo 的目前目錄。既有發布 commit/history 留在舊 Pages repo 中，待確認遠端檔案清單後再建立可追溯的舊版 tag；不刪除舊 repo 歷史。
- 舊網址 `/stt_meeting_dashboard/meetroom/current.html` 保留為轉址頁，導向新 Pages URL，避免使用者重新尋找入口。

## 發布流程

1. 將 `會議記錄網站1217` 的目前產品檔案整理成新 repo 的乾淨工作樹，不複製 `1212` 的未提交 STT 實驗資料。
2. 在新 repo 設定 GitHub Actions：主線更新時發布 `public/` 到 GitHub Pages；使用 Pages 官方 artifact/deploy action，不在原始碼內保留長期 GitHub PAT。
3. 新網址驗證可用後，將舊 repo 的穩定入口改成轉址頁；移除舊發布樹當前版本中的 release HTML，但保留舊 commit 歷史供追溯。
4. 更新 README、服務提示詞下載網址和部署狀態說明，讓 repo、主線和正式服務 URL 指向一致。

## 不在本次直接執行的事項

- 不在 `會議記錄網站1212` 的髒工作樹切換分支、清除檔案、commit 或 push。
- 不改寫 `stt_meeting_dashboard` 的 `main`；它目前承載另一個產品和 94 項未提交/未追蹤變更。
- 不刪除歷史 release commit。只在完成遠端盤點、建立 tag 並確認新站可用後，移除舊 Pages 分支目前樹中的多餘 release 入口。
