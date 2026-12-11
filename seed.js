require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { Pool } = require('pg');

// 檢查環境變數中是否存在 DATABASE_URL
if (!process.env.DATABASE_URL) {
  console.error('錯誤：未設定 DATABASE_URL 環境變數，請檢查 .env 檔案。');
  process.exit(1);
}

// 判斷是否為 Neon 資料庫連線，以決定是否啟用 SSL
const isNeon = process.env.DATABASE_URL.includes('neon.tech');

// 建立 PostgreSQL 連線池
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: isNeon ? { rejectUnauthorized: false } : undefined,
  max: 3,
});

// data.json 用駝峰欄位（priceMin、needBeforeBirth、itemId、createdAt），
// 資料庫用底線欄位；這裡兩種寫法都接受，駝峰優先。
function pick(obj, camel, snake, fallback) {
  if (obj == null) return fallback;
  if (obj[camel] !== undefined) return obj[camel];
  if (obj[snake] !== undefined) return obj[snake];
  return fallback;
}

async function runSeed() {
  const client = await pool.connect();
  try {
    // 開始交易
    await client.query('BEGIN');

    // 1. 建立 items 資料表（若不存在）
    await client.query(`
      CREATE TABLE IF NOT EXISTS items (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        price_min INT NOT NULL,
        price_max INT NOT NULL,
        need_before_birth BOOLEAN NOT NULL DEFAULT false,
        joint BOOLEAN NOT NULL DEFAULT false,
        note TEXT NOT NULL DEFAULT '',
        sort_order INT NOT NULL DEFAULT 0
      )
    `);

    // 2. 建立 claim_logs 資料表（若不存在）
    await client.query(`
      CREATE TABLE IF NOT EXISTS claim_logs (
        id TEXT PRIMARY KEY,
        item_id TEXT NOT NULL REFERENCES items(id),
        name TEXT NOT NULL,
        blessing TEXT NOT NULL DEFAULT '',
        created_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `);

    // 3. 讀取同目錄下的 data.json 檔案
    const dataFilePath = path.join(__dirname, 'data.json');
    if (!fs.existsSync(dataFilePath)) {
      throw new Error(`找不到資料檔案：${dataFilePath}`);
    }

    const rawData = fs.readFileSync(dataFilePath, 'utf8');
    const seedData = JSON.parse(rawData);

    const items = seedData.items || [];
    const claims = seedData.claims || [];

    let importedItemsCount = 0;
    let importedClaimsCount = 0;

    // 4. 匯入 items（用品資料）
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      const sortOrder = i; // 依陣列順序給予排序值

      await client.query(
        `
        INSERT INTO items (
          id, name, price_min, price_max, need_before_birth, joint, note, sort_order
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
        ON CONFLICT (id) DO UPDATE SET
          name = EXCLUDED.name,
          price_min = EXCLUDED.price_min,
          price_max = EXCLUDED.price_max,
          need_before_birth = EXCLUDED.need_before_birth,
          joint = EXCLUDED.joint,
          note = EXCLUDED.note,
          sort_order = EXCLUDED.sort_order
      `,
        [
          item.id,
          item.name,
          pick(item, 'priceMin', 'price_min', 0),
          pick(item, 'priceMax', 'price_max', 0),
          pick(item, 'needBeforeBirth', 'need_before_birth', false) ?? false,
          item.joint ?? false,
          item.note ?? '',
          sortOrder,
        ]
      );
      importedItemsCount++;
    }

    // 5. 匯入 claims（認領紀錄），必須在 items 之後以滿足外鍵約束
    for (const claim of claims) {
      const createdAtRaw = pick(claim, 'createdAt', 'created_at', null);
      const createdAt = createdAtRaw ? new Date(createdAtRaw) : new Date();

      await client.query(
        `
        INSERT INTO claim_logs (
          id, item_id, name, blessing, created_at
        ) VALUES ($1, $2, $3, $4, $5)
        ON CONFLICT (id) DO UPDATE SET
          item_id = EXCLUDED.item_id,
          name = EXCLUDED.name,
          blessing = EXCLUDED.blessing,
          created_at = EXCLUDED.created_at
      `,
        [
          claim.id,
          pick(claim, 'itemId', 'item_id', null),
          claim.name,
          claim.blessing ?? '',
          createdAt,
        ]
      );
      importedClaimsCount++;
    }

    // 提交交易
    await client.query('COMMIT');

    console.log(`Seed 完成：用品 ${importedItemsCount} 筆，認領 ${importedClaimsCount} 筆。`);
  } catch (error) {
    // 發生錯誤時復原交易（復原本身失敗也不影響離開流程）
    try { await client.query('ROLLBACK'); } catch (e) { /* 忽略 */ }
    console.error('Seed 執行失敗：', error);
    process.exit(1);
  } finally {
    // 釋放客戶端連線並關閉連線池
    client.release();
    await pool.end();
  }
}

// 執行主程式
runSeed();
