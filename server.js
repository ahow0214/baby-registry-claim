require('dotenv').config();
const express = require('express');
const { Pool } = require('pg');
const path = require('path');

// 檢查環境變數中的 DATABASE_URL 是否存在
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  console.error('錯誤：未設定 DATABASE_URL 環境變數。');
  process.exit(1);
}

// 建立 PostgreSQL 連線池 (Pool)
const poolConfig = {
  connectionString: databaseUrl,
  max: 5,
  connectionTimeoutMillis: 10000,
  idleTimeoutMillis: 30000,
};

// 若連線字串包含 neon.tech 則啟用 SSL 憑證忽略驗證
if (databaseUrl.includes('neon.tech')) {
  poolConfig.ssl = { rejectUnauthorized: false };
}

const pool = new Pool(poolConfig);

const app = express();

// 設定 Port 及監聽位址 (Render 規定 0.0.0.0)
const PORT = process.env.PORT || 3000;
const HOST = '0.0.0.0';

// 中介軟體 (Middleware) 設定
app.use(express.json());

// 允許所有來源的 CORS 並處理 OPTIONS 預檢請求
app.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') {
    return res.sendStatus(200);
  }
  next();
});

// 通用的回應標頭設定 (JSON + 禁止快取)
app.use('/api', (req, res, next) => {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  next();
});

// 健康檢查路由
app.get('/health', (req, res) => {
  res.status(200).json({ ok: true });
});

// 靜態檔案路由 (提供 public/ 目錄)
app.use(express.static(path.join(__dirname, 'public')));

// 取得目前系統狀態 (用品清單與認領紀錄)
app.get('/api/state', async (req, res, next) => {
  try {
    const itemsResult = await pool.query(
      'SELECT id, name, price_min, price_max, need_before_birth, joint, note FROM items ORDER BY sort_order ASC'
    );
    const claimsResult = await pool.query(
      'SELECT id, item_id, name, blessing, created_at FROM claim_logs ORDER BY created_at ASC'
    );

    // 轉換資料庫底線欄位為前端駝峰格式
    const items = itemsResult.rows.map(row => ({
      id: row.id,
      name: row.name,
      priceMin: row.price_min,
      priceMax: row.price_max,
      needBeforeBirth: row.need_before_birth,
      joint: row.joint,
      note: row.note
    }));

    const claims = claimsResult.rows.map(row => ({
      id: row.id,
      itemId: row.item_id,
      name: row.name,
      blessing: row.blessing,
      createdAt: row.created_at
    }));

    // 計算 updatedAt：取最後一筆認領的時間，若無則使用目前時間
    let updatedAt = new Date().toISOString();
    if (claims.length > 0) {
      const latestClaim = claims[claims.length - 1];
      updatedAt = new Date(latestClaim.createdAt).toISOString();
    }

    res.status(200).json({ items, claims, updatedAt });
  } catch (err) {
    next(err);
  }
});

// 認領用品路由 (使用交易與 FOR UPDATE 避免並行衝突)
app.post('/api/claim', async (req, res, next) => {
  const { itemId, name, blessing } = req.body;

  // 驗證名字欄位
  const trimmedName = typeof name === 'string' ? name.trim() : '';
  if (!trimmedName) {
    return res.status(400).json({ ok: false, error: '請填寫名字。' });
  }

  // 截斷字串長度
  const finalName = trimmedName.slice(0, 30);
  const finalBlessing = typeof blessing === 'string' ? blessing.trim().slice(0, 200) : '';

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // 鎖定該品項資料列以防同時搶奪
    const itemResult = await client.query(
      'SELECT id, joint FROM items WHERE id = $1 FOR UPDATE',
      [itemId]
    );

    if (itemResult.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ ok: false, error: '找不到這個品項。' });
    }

    const item = itemResult.rows[0];

    // 若該品項為單獨認領 (joint = false)，檢查是否已經被認領過
    if (!item.joint) {
      const existingClaim = await client.query(
        'SELECT id FROM claim_logs WHERE item_id = $1 LIMIT 1',
        [itemId]
      );
      if (existingClaim.rows.length > 0) {
        await client.query('ROLLBACK');
        return res.status(409).json({ ok: false, error: '這個品項已經有人認領了。' });
      }
    }

    // 產生唯一的認領 ID
    const claimId = Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

    const insertResult = await client.query(
      'INSERT INTO claim_logs (id, item_id, name, blessing) VALUES ($1, $2, $3, $4) RETURNING id, item_id, name, blessing, created_at',
      [claimId, itemId, finalName, finalBlessing]
    );

    await client.query('COMMIT');

    const newRow = insertResult.rows[0];
    const claim = {
      id: newRow.id,
      itemId: newRow.item_id,
      name: newRow.name,
      blessing: newRow.blessing,
      createdAt: newRow.created_at
    };

    res.status(200).json({ ok: true, claim });
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch (e) { /* 交易已結束或連線已斷，忽略 */ }
    next(err);
  } finally {
    client.release();
  }
});

// 取消認領路由
app.post('/api/unclaim', async (req, res, next) => {
  const { claimId } = req.body;

  if (!claimId) {
    return res.status(400).json({ ok: false, error: '缺少認領 ID。' });
  }

  try {
    const result = await pool.query(
      'DELETE FROM claim_logs WHERE id = $1 RETURNING id',
      [claimId]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ ok: false, error: '找不到這筆認領。' });
    }

    res.status(200).json({ ok: true });
  } catch (err) {
    next(err);
  }
});

// ---- 後台管理 API（給 Muse 空間後台用）----
// 所有 /api/admin/* 都要帶 x-admin-token，值等於 Render 環境變數 ADMIN_TOKEN。
// 若未設定 ADMIN_TOKEN，管理功能停用。
function requireAdmin(req, res, next) {
  const token = process.env.ADMIN_TOKEN;
  if (!token) {
    return res.status(503).json({ ok: false, error: '管理功能尚未啟用。' });
  }
  if (req.get('x-admin-token') !== token) {
    return res.status(401).json({ ok: false, error: '管理密碼不正確。' });
  }
  next();
}

// 新增品項
app.post('/api/admin/items', requireAdmin, async (req, res, next) => {
  try {
    const { id, name, priceMin, priceMax, needBeforeBirth, joint, note } = req.body;
    const trimmedName = typeof name === 'string' ? name.trim() : '';
    if (!trimmedName) return res.status(400).json({ ok: false, error: '請填寫品項名稱。' });
    const itemId = (typeof id === 'string' && id.trim())
      ? id.trim()
      : 'item-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    const sortResult = await pool.query('SELECT COALESCE(MAX(sort_order), -1) + 1 AS next_order FROM items');
    const sortOrder = sortResult.rows[0].next_order;
    const result = await pool.query(
      `INSERT INTO items (id, name, price_min, price_max, need_before_birth, joint, note, sort_order)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING id, name, price_min, price_max, need_before_birth, joint, note, sort_order`,
      [itemId, trimmedName, Number(priceMin) || 0, Number(priceMax) || 0, !!needBeforeBirth, !!joint, (typeof note === 'string' ? note.trim() : ''), sortOrder]
    );
    const row = result.rows[0];
    res.status(200).json({ ok: true, item: { id: row.id, name: row.name, priceMin: row.price_min, priceMax: row.price_max, needBeforeBirth: row.need_before_birth, joint: row.joint, note: row.note } });
  } catch (err) {
    if (err && err.code === '23505') return res.status(409).json({ ok: false, error: '這個品項 ID 已經存在。' });
    next(err);
  }
});

// 修改品項
app.put('/api/admin/items/:id', requireAdmin, async (req, res, next) => {
  try {
    const { name, priceMin, priceMax, needBeforeBirth, joint, note } = req.body;
    const trimmedName = typeof name === 'string' ? name.trim() : '';
    if (!trimmedName) return res.status(400).json({ ok: false, error: '請填寫品項名稱。' });
    const result = await pool.query(
      `UPDATE items SET name = $2, price_min = $3, price_max = $4, need_before_birth = $5, joint = $6, note = $7
       WHERE id = $1
       RETURNING id, name, price_min, price_max, need_before_birth, joint, note`,
      [req.params.id, trimmedName, Number(priceMin) || 0, Number(priceMax) || 0, !!needBeforeBirth, !!joint, (typeof note === 'string' ? note.trim() : '')]
    );
    if (result.rows.length === 0) return res.status(404).json({ ok: false, error: '找不到這個品項。' });
    const row = result.rows[0];
    res.status(200).json({ ok: true, item: { id: row.id, name: row.name, priceMin: row.price_min, priceMax: row.price_max, needBeforeBirth: row.need_before_birth, joint: row.joint, note: row.note } });
  } catch (err) {
    next(err);
  }
});

// 刪除品項（同時刪除該品項的認領）
app.delete('/api/admin/items/:id', requireAdmin, async (req, res, next) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('DELETE FROM claim_logs WHERE item_id = $1', [req.params.id]);
    const result = await client.query('DELETE FROM items WHERE id = $1 RETURNING id', [req.params.id]);
    if (result.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ ok: false, error: '找不到這個品項。' });
    }
    await client.query('COMMIT');
    res.status(200).json({ ok: true });
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch (e) {}
    next(err);
  } finally {
    client.release();
  }
});

// 刪除一筆認領（後台用，需管理密碼）
app.delete('/api/admin/claims/:id', requireAdmin, async (req, res, next) => {
  try {
    const result = await pool.query('DELETE FROM claim_logs WHERE id = $1 RETURNING id', [req.params.id]);
    if (result.rows.length === 0) return res.status(404).json({ ok: false, error: '找不到這筆認領。' });
    res.status(200).json({ ok: true });
  } catch (err) {
    next(err);
  }
});

// 未對應到的 API 路徑回傳 404
app.use('/api', (req, res) => {
  res.status(404).json({ ok: false, error: 'not found' });
});

// 統一錯誤處理 Middleware
app.use((err, req, res, next) => {
  console.error('伺服器錯誤：', err);
  res.status(500).json({ ok: false, error: err.message || '伺服器發生未預期的錯誤' });
});

// 資料庫初始化與伺服器啟動流程
async function startServer() {
  try {
    // 建立 items 資料表
    await pool.query(`
      CREATE TABLE IF NOT EXISTS items (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        price_min INT NOT NULL,
        price_max INT NOT NULL,
        need_before_birth BOOLEAN NOT NULL DEFAULT false,
        joint BOOLEAN NOT NULL DEFAULT false,
        note TEXT NOT NULL DEFAULT '',
        sort_order INT NOT NULL DEFAULT 0
      );
    `);

    // 建立 claim_logs 資料表
    await pool.query(`
      CREATE TABLE IF NOT EXISTS claim_logs (
        id TEXT PRIMARY KEY,
        item_id TEXT NOT NULL REFERENCES items(id),
        name TEXT NOT NULL,
        blessing TEXT NOT NULL DEFAULT '',
        created_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );
    `);

    // 定義 10 樣種子用品資料
    const seedItems = [
      ['stroller', '嬰兒推車', 15000, 32000, true, true, '可近全平躺（新生兒適用），車身穩、遮陽棚大、椅背透氣。', 0],
      ['carseat', '成長型汽座', 9000, 20000, true, true, '出院第一趟車就要用，選 ISOFIX、可 360 度旋轉。', 1],
      ['crib', '床邊床', 10000, 22000, true, true, '床墊支撐度夠（偏硬）、高透氣、可水洗，5 月出生怕熱。', 2],
      ['pump', '雙邊電動擠乳器', 7000, 13000, false, false, '先在醫院或月中試用，確認奶量並量好喇叭罩口徑再買。', 3],
      ['sterilizer', 'UV 消毒鍋', 5000, 9000, true, false, '可消毒奶瓶、玩具與固齒器，注意部分奶嘴可能霧化。', 4],
      ['monitor', '嬰兒監視器', 4000, 9000, true, false, '夜視清晰、具哭聲偵測與溫度顯示。', 5],
      ['purifier', '空氣清淨機', 6000, 16000, false, true, '放嬰兒房，維持空氣品質；新竹濕度高，搭配除濕留意。', 6],
      ['highchair', '成長餐椅', 4000, 9000, false, false, '寶寶 4 個月開始吃副食品時用，可晚點買。', 7],
      ['carrier', '揹帶', 3500, 8000, false, false, '滿月後帶寶寶去實體店試揹再買，每個大人身型不同。', 8],
      ['rocker', '電動安撫搖椅', 6000, 13000, false, false, '安撫哄睡用，視寶寶氣質決定，可晚點買。', 9]
    ];

    // 寫入種子資料 (若已存在則略過)
    for (const item of seedItems) {
      await pool.query(
        `INSERT INTO items (id, name, price_min, price_max, need_before_birth, joint, note, sort_order)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         ON CONFLICT (id) DO NOTHING;`,
        item
      );
    }

    // 啟動 Express 伺服器
    app.listen(PORT, HOST, () => {
      console.log(`伺服器已成功啟動，正聆聽於 http://${HOST}:${PORT}`);
    });
  } catch (err) {
    console.error('資料庫初始化或啟動失敗：', err);
    process.exit(1);
  }
}

startServer();
