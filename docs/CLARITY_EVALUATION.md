# 逐字稿與決策明確度評估

本評估只驗證兩種不同的「需要確認」訊號。它不會產生產品提示、不會修改逐字稿，也不代表模型已具備可靠的判斷能力。評估案例均為合成文字，不得將私人會議逐字稿或錄音放進版本庫。

## 標註規則

### 逐字稿明確度（`transcriptClarity`）

- `clear`：只看目前的逐字稿就能理解主要語意；口語、不完整標點或文法不順，若不影響意思，仍標為清楚。
- `unclear`：辨識錯字、缺字、破碎語句或互相矛盾的內容會改變主要意思；回聽原始音訊可能解決問題。
- `insufficient`：片段或上下文太少，無法判斷文字是否忠實表達原意。這不是「清楚」的反面證據，評分時排除。

### 決策明確度（`decisionClarity`）

- `clear`：可從文字辨認出已定案的結果或明確的暫定處置。負責人或期限有助於行動，但不是每項決策都必須具備兩者才算清楚。
- `unclear`：文字本身可讀，但結論、方案指涉或後續處置模糊，讀者無法可靠回答「決定了什麼？」。
- `not_stated`：內容只在分享資訊，或明確表示這次沒有做決策。沒有決策不等於決策模糊，不應因此提示。
- `insufficient`：逐字稿或必要脈絡不足以判定決策。評分時排除。

同一案例的兩個維度獨立標註。逐字稿不清楚時，決策常應標為 `insufficient`，而不是假裝已知決策；決策明確度的 `not_stated` 僅用於能看出沒有提出待決問題的內容。

## 評估方式

固定基準集位於 `test/fixtures/clarity-evaluation-cases.json`。每筆案例都附有標籤和理由。評估器分別計算逐字稿與決策的 `unclear` 及 `insufficient` 正例之 TP、FP、FN、TN、precision 和 recall。金標籤為 `insufficient` 的案例不計入該維度的 `unclear` 分數；`not_stated` 是決策 `unclear` 的負例。

準備一個 JSON 陣列，對每個案例提供同一個 ID 及兩個預測標籤：

```json
[
  {
    "id": "synthetic-01",
    "transcriptClarity": "clear",
    "decisionClarity": "clear"
  }
]
```

每次必須提供全部案例，避免只回報容易的樣本：

```sh
node scripts/evaluate-clarity.js /path/to/predictions.json
```

輸出欄位 `excluded` 表示有幾筆金標籤 `insufficient` 的案例未納入該維度的 `unclear` 分數。預測 `insufficient` 不算正向的 `unclear` 提示；若金標籤是 `unclear`，就會被算為 `unclear` 漏報。`insufficient` 的另一組指標則檢查系統是否能標出資訊不足。兩組指標要分開閱讀，不能把「沒有提示」一概視為正確判斷。

## 後續提示設計的方向

- 逐字稿 `unclear`：若進入原型，提示核對錄音，並提供來源位置。
- 決策 `unclear` 而逐字稿 `clear`：提示回看文字脈絡並由使用者補充或確認，不要直接推定要重聽錄音。
- 決策 `not_stated`：不提示。
- 金標籤 `insufficient`：不納入清晰度模型成效結論；原型需避免把不確定偽裝成確定。

目前沒有校準過的誤報／漏報門檻，也沒有代表真實使用情境的標註資料。`source: synthetic` 只驗證案例宣告的來源類型，不能偵測有人是否把私人文字貼進案例。團隊須先檢視混淆案例和標註歧異，再決定是否進入提示原型；不可只因總分或模型自評就上線自動提示。
