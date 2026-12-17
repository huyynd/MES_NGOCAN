// Tồn kho theo cuộn — mục 38 schema (bảng inventory_rolls, bộ đếm, cột roll_code).
process.env.TEST_PGDATABASE = process.env.TEST_PGDATABASE || 'mes_test_rolls';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { execFileSync } = require('child_process');
const { prepareTestDb } = require('./helpers/db');
const db = require('../src/core/db');

before(async () => { await prepareTestDb(); });
after(async () => { await db.pool.end(); });

const cols = async (table) => (await db.query(
  `SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1`, [table])).rows.map((r) => r.column_name);

test('Có bảng inventory_rolls, production_roll_counters và cột roll_code', async () => {
  const r = await cols('inventory_rolls');
  for (const c of ['product_id', 'location_id', 'spec_key', 'lot_code', 'roll_code', 'stage', 'qty_initial', 'qty_remaining', 'specs', 'task_code']) {
    assert.ok(r.includes(c), `inventory_rolls thiếu ${c}`);
  }
  assert.deepEqual((await cols('production_roll_counters')).sort(), ['last_no', 'production_order_id', 'stage']);
  assert.ok((await cols('production_tasks')).includes('roll_code'));
  assert.ok((await cols('production_roll_usage')).includes('roll_code'));
  // Cổng B câu 3: sổ cuộn bị trừ / được trả theo từng giao dịch kho
  const m = await cols('inventory_roll_moves');
  for (const c of ['trx_id', 'product_id', 'location_id', 'spec_key', 'lot_code', 'roll_code', 'qty', 'source_move_id', 'trx_type', 'ref_code']) {
    assert.ok(m.includes(c), `inventory_roll_moves thiếu ${c}`);
  }
});

test('CHECK chặn cuộn còn âm (trong transaction, ROLLBACK)', async () => {
  const c = await db.pool.connect();
  try {
    await c.query('BEGIN');
    const p = (await c.query(`INSERT INTO products (product_code, product_name, product_type, unit) VALUES ($1, 'SP cuộn', 'Bán thành phẩm', 'KG') RETURNING id`, ['RS' + Date.now()])).rows[0].id;
    await assert.rejects(
      c.query(`INSERT INTO inventory_rolls (product_id, spec_key, lot_code, roll_code, stage, qty_initial, qty_remaining) VALUES ($1, '||||', 'L', 'L_1_001', 1, 10, -1)`, [p]),
      (e) => e.code === '23514');
  } finally { await c.query('ROLLBACK'); c.release(); }
});

test('Migrate chạy lại 2 lần không lỗi', () => {
  const run = () => execFileSync(process.execPath, [path.join(__dirname, '../scripts/migrate.js')], { env: process.env, stdio: 'pipe' }).toString();
  for (let i = 0; i < 2; i++) assert.doesNotMatch(run(), /Migrate lỗi/);
});
