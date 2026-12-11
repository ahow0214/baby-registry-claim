# 皮卡丘嬰兒用品認領系統 — VM 實體網站

## 網址（公開連結，朋友可直接開）
- https://guzgk-2606-54c1-1-6f--4fa-4.free.pinggy.net
- 備用：https://gscok-2606-54c1-1-6f--4fa-4.run.pinggy-free.link

## 運作方式
- Node.js 伺服器在 VM 本機跑在 127.0.0.1:3000（`~/workspace/baby-claim-website/server.js`，nohup 執行）。
- 資料存在 `~/workspace/baby-claim-website/data.json`（home 目錄，VM 更換後仍保留）。
- 對外用 Pinggy 免費隧道：SSH 走 443 連到 a.pinggy.io，經 egress proxy（nc ProxyCommand）。指令在 `pinggy.log` 旁，見下方。
- 前端每 5 秒輪詢 `/api/state`，即時同步認領狀態與祝福牆。
- 品項：10 樣高單價（推車、成長型汽座、床邊床、雙邊電動擠乳器、UV 消毒鍋、嬰兒監視器、空氣清淨機、成長餐椅、揹帶、電動安撫搖椅），每樣有參考價位、出生前必備／可晚點買、合資標記與挑選重點。
- 認領：朋友按「我要認領」留名字＋祝福；適合合資的品項可多人認領，其餘一人認領後即顯示已認領；可取消認領。

## 限制（重要）
- Pinggy 免費未認證隧道 **60 分鐘到期**，到期後網址失效；重開隧道會拿到新的隨機網址，舊連結就不能用了。
- 要長期穩定的固定網址，需要免費帳號：Pinggy 免費帳號（較長隧道）或 ngrok 免費帳號（固定網域），需使用者自行註冊並提供 token，再由助理設定。
- VM 更換會停掉 nohup 行程；重開後需重啟 server.js 與隧道（資料檔 data.json 還在）。

## 啟動指令（重開時用）
```bash
cd ~/workspace/baby-claim-website
# 1. 啟動網站伺服器
(nohup node server.js > server.log 2>&1 &)
# 2. 啟動 Pinggy 隧道（網址會印在 pinggy.log）
(nohup ssh -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o ProxyCommand="nc -X connect -x hatch-egress-proxy:3128 %h %p" -o ServerAliveInterval=30 -p 443 -R0:localhost:3000 a.pinggy.io > pinggy.log 2>&1 &)
# 3. 從 pinggy.log 抓新網址
grep -oE "https://[a-zA-Z0-9.-]+\.free\.pinggy\.net" pinggy.log | head -1
```

## 驗證（2026-12-11 11:12）
- 公開網址可開首頁，/api/state 回 10 項、0 筆認領。
- 經公開網址認領／取消認領端到端測試通過，測試資料已清除。

---

## Render 免費版部署（Neon Postgres）

### 檔案
- `server.js`：Express + pg 後端，讀 `process.env.PORT`（預設 3000）監聽 0.0.0.0，`process.env.DATABASE_URL` 連 Neon Postgres；啟動時自動建 `items`、`claim_logs` 兩表並寫入 10 樣種子用品；`GET /health` 回 `{ ok: true }`；`GET /api/state`、`POST /api/claim`（交易 + `SELECT ... FOR UPDATE` 防搶認領）、`POST /api/unclaim`；靜態檔由 `public/` 提供。
- `public/index.html`：前端。輪詢失敗且尚未成功載入過時，顯示「正在連線同步中，首次開啟可能需要幾十秒喚醒主機…」。
- `seed.js`：讀 `data.json` 匯入 Neon（`ON CONFLICT DO UPDATE`，可重複執行），印出匯入筆數。
- `package.json`：name `baby-registry-claim`，`start` 為 `node server.js`，`seed` 為 `node seed.js`，dependencies 為 express、pg、dotenv，engines node >= 20。
- `render.yaml`：Render Web Service（name `baby-registry-claim`，runtime node，plan free，build `npm install`，start `npm start`，envVars 含 `DATABASE_URL`（`sync: false`，在儀表板設定）與 `NODE_ENV=production`）。
- `.gitignore`：忽略 `node_modules/`、`.env`、`.DS_Store`、log 與本機隧道工具；`data.json` 保留當種子來源。

### 部署步驟（Render 儀表板）
1. 在 Neon 建立 Postgres 資料庫，取得連線字串（`DATABASE_URL`）。
2. 把此目錄推到 GitHub，於 Render 用 `render.yaml` 建立 Web Service（或手動建立，build `npm install`、start `npm start`）。
3. 在 Render Environment 設定 `DATABASE_URL`（Neon 連線字串）與 `NODE_ENV=production`。
4. 部署完成後，在本機跑一次 `DATABASE_URL=<Neon 連線字串> npm run seed` 匯入 10 樣用品與認領紀錄（可重複執行）。
5. 開啟 Render 給的網址，確認首頁與認領功能正常；`GET /health` 應回 `{ ok: true }`。

### 本機測試方式
- 語法檢查：`node --check server.js`、`node --check seed.js`（已通過）。
- 安裝相依：`npm install`（已安裝，83 個套件）。
- 缺 `DATABASE_URL` 時：`node server.js` 與 `node seed.js` 皆會立即印出清楚錯誤並以 exit 1 離開（已驗證）。
- 假的／連不到的 `DATABASE_URL`：`node server.js` 會在連線失敗時印出錯誤並 exit 1（已驗證，ECONNREFUSED）。
- 完整端到端測試（建表、寫入種子、認領／取消認領 API）尚未完成，因為本機沒有安裝 Postgres，且尚未取得 Neon 的 `DATABASE_URL`。要完整驗證，請用下列任一方式：
  - 本機 Postgres：安裝後建立資料庫，執行 `DATABASE_URL=postgres://<user>:<pass>@127.0.0.1:5432/<db> npm run seed` 再 `DATABASE_URL=... npm start`，然後 `curl localhost:3000/health`、`curl localhost:3000/api/state`，並用 `POST /api/claim` 測試認領。
  - Neon：取得 `DATABASE_URL` 後，執行 `DATABASE_URL=<Neon 連線字串> npm run seed`，再 `DATABASE_URL=<Neon 連線字串> npm start`，同上驗證。
