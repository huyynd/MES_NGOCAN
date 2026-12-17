// NVL xuất ngay khi yêu cầu (plan 2026-11-25) — T1: 2 cột mới, migrate chạy lại được.
process.env.TEST_PGDATABASE = process.env.TEST_PGDATABASE || 'mes_test_rolls';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { execFileSync } = require('child_process');
const { prepareTestDb } = require('./helpers/db');
const db = require('../src/core/db');

before(async () => { await prepareTestDb(); });
after(async () => { await db.pool.end(); });

const col = async (table, name) => (await db.query(
  `SELECT data_type, is_nullable, column_default FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = $1 AND column_name = $2`, [table, name])).rows[0];

test('Migrate chạy lần 2 không lỗi', () => {
  execFileSync(process.execPath, [path.join(__dirname, '../scripts/migrate.js')], { env: process.env, stdio: 'pipe' });
});

test('production_orders.nvl_strict boolean NOT NULL DEFAULT false', async () => {
  const c = await col('production_orders', 'nvl_strict');
  assert.ok(c, 'thiếu cột nvl_strict');
  assert.equal(c.data_type, 'boolean');
  assert.equal(c.is_nullable, 'NO');
  assert.match(String(c.column_default), /false/);
});

test('production_order_materials.requested_initial numeric NULL', async () => {
  const c = await col('production_order_materials', 'requested_initial');
  assert.ok(c, 'thiếu cột requested_initial');
  assert.equal(c.data_type, 'numeric');
  assert.equal(c.is_nullable, 'YES');
});

test('Lệnh cũ (không đặt cờ) mặc định false — trong transaction, ROLLBACK', async () => {
  const c = await db.pool.connect();
  try {
    await c.query('BEGIN');
    const p = (await c.query(`INSERT INTO products (product_code, product_name, product_type, unit) VALUES ($1, 'SP cờ', 'Thành phẩm', 'KG') RETURNING id`, ['NS' + Date.now()])).rows[0].id;
    const po = (await c.query(`INSERT INTO production_orders (order_code, product_id, quantity) VALUES ($1, $2, 10) RETURNING nvl_strict`, ['NS' + Date.now(), p])).rows[0];
    assert.equal(po.nvl_strict, false);
  } finally { await c.query('ROLLBACK'); c.release(); }
});
