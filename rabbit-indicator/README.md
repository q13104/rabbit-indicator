# 🐰 兔兔指標 — 部署說明

## 📁 資料夾結構
```
rabbit-indicator/
├── api/
│   └── stock.js        ← 後端 API（抓取證交所資料）
├── public/
│   └── index.html      ← 前端介面
├── vercel.json         ← Vercel 設定
└── README.md
```

---

## 🚀 部署步驟（完全免費，約 10 分鐘）

### 步驟 1：申請 GitHub 帳號
1. 前往 https://github.com
2. 點「Sign up」註冊帳號（免費）

### 步驟 2：建立 Repository
1. 登入 GitHub 後，點右上角 **+** → **New repository**
2. Repository name 填：`rabbit-indicator`
3. 選 **Public**
4. 點「Create repository」

### 步驟 3：上傳檔案
1. 進入新建的 repository 頁面
2. 點「uploading an existing file」
3. 把整個 `rabbit-indicator` 資料夾的**所有檔案**拖曳上去
   - 注意：要維持資料夾結構（api/ 和 public/ 子資料夾）
4. 點「Commit changes」

### 步驟 4：申請 Vercel 帳號
1. 前往 https://vercel.com
2. 點「Sign Up」→ 選「Continue with GitHub」
3. 授權 Vercel 讀取你的 GitHub

### 步驟 5：部署到 Vercel
1. 在 Vercel 控制台點「Add New Project」
2. 找到 `rabbit-indicator` repository，點「Import」
3. 設定保持預設，直接點「Deploy」
4. 等待約 1 分鐘...
5. 部署完成！你會得到一個網址，例如：
   `https://rabbit-indicator-xxx.vercel.app`

---

## ✅ 完成！
打開你的 Vercel 網址，就可以：
- 輸入台股代碼（如 2330）
- 自動抓取外資資料
- 看到兔兔指標分析結果

---

## 🔧 更新網站
如果想更新程式：
1. 在 GitHub 上直接編輯檔案
2. Vercel 會自動重新部署（約 1 分鐘）

---

## ⚠️ 注意事項
- 外資成本為**近 60 日加權估算值**，與坊間工具可能略有差異
- 資料來源：台灣證券交易所公開資訊（免費）
- 本工具僅供個人學習參考，不構成投資建議
