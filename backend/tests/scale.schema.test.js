// Cân cuộn Thổi (plan docs/ai/plans/2026-12-16-can-cuon-thoi.md, T1) — mục 50 schema.
process.env.TEST_PGDATABASE = process.env.TEST_PGDATABASE || 'mes_test_scale';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { prepareTestDb } = require('./helpers/db');
const db = require('../src/core/db');

before(async () => { await prepareTestDb(); });
after(async () => { await db.pool.end(); });

const cols = async (table) => (await db.query(
  `SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1`, [table])).rows.map((r) => r.column_name);
const has = async (table, list) => { const c = await cols(table); for (const x of list) assert.ok(c.includes(x), `${table} thiếu ${x}`); };

test('T1: có 3 bảng cân và cột production_tasks.source', async () => {
  await has('scale_stations', ['id', 'code', 'name', 'is_active', 'device_key_hash', 'parser_config', 'min_weight_kg', 'last_packet_at']);
  await has('scale_bindings', ['id', 'station_id', 'production_order_id', 'machine_id', 'assigned_worker', 'assigned_worker_id',
    'status', 'bound_by', 'bound_at', 'released_by', 'released_at', 'release_reason', 'release_note']);
  await has('scale_readings', ['id', 'station_id', 'binding_id', 'weight_kg', 'raw_frame', 'result', 'reject_reason', 'task_id',
    'received_at', 'assigned_by', 'assigned_at']);
  await has('production_tasks', ['source']);
});

test('T1: dòng phân công cũ mặc định source = manual', async () => {
  const r = (await db.query(`SELECT column_default FROM information_schema.columns
    WHERE table_name = 'production_tasks' AND column_name = 'source'`)).rows[0];
  assert.match(r.column_default, /manual/);
});

async function inTx(fn) {
  const c = await db.pool.connect();
  try { await c.query('BEGIN'); await fn(c); } finally { await c.query('ROLLBACK'); c.release(); }
}
async function mkStationAndOrder(c) {
  const st = (await c.query(`INSERT INTO scale_stations (code, name) VALUES ($1, 'Trạm test') RETURNING id`, ['SC-' + Date.now()])).rows[0].id;
  const p = (await c.query(`INSERT INTO products (product_code, product_name, product_type, unit) VALUES ($1, 'SP', 'Bán thành phẩm', 'KG') RETURNING id`, ['SS-' + Date.now()])).rows[0].id;
  const po = (await c.query(`INSERT INTO production_orders (order_code, product_id, quantity, unit) VALUES ($1, $2, 100, 'KG') RETURNING id`, ['SO-' + Date.now(), p])).rows[0].id;
  return { st, po };
}

test('T1: một trạm chỉ có MỘT lần gắn ACTIVE (UNIQUE từng phần) — ROLLBACK', async () => {
  await inTx(async (c) => {
    const { st, po } = await mkStationAndOrder(c);
    await c.query(`INSERT INTO scale_bindings (station_id, production_order_id) VALUES ($1, $2)`, [st, po]);
    await c.query('SAVEPOINT s');
    await assert.rejects(c.query(`INSERT INTO scale_bindings (station_id, production_order_id) VALUES ($1, $2)`, [st, po]),
      (e) => e.code === '23505');
    await c.query('ROLLBACK TO SAVEPOINT s');
    // Bản ghi đã nhả thì không vướng
    await c.query(`UPDATE scale_bindings SET status = 'RELEASED' WHERE station_id = $1`, [st]);
    await c.query(`INSERT INTO scale_bindings (station_id, production_order_id) VALUES ($1, $2)`, [st, po]);
  });
});

test('T1: CHECK trạng thái gắn / kết quả lần cân / nguồn dòng — ROLLBACK', async () => {
  await inTx(async (c) => {
    const { st, po } = await mkStationAndOrder(c);
    await c.query('SAVEPOINT a');
    await assert.rejects(c.query(`INSERT INTO scale_bindings (station_id, production_order_id, status) VALUES ($1, $2, 'XYZ')`, [st, po]), (e) => e.code === '23514');
    await c.query('ROLLBACK TO SAVEPOINT a');
    await assert.rejects(c.query(`INSERT INTO scale_readings (station_id, raw_frame, result) VALUES ($1, 'x', 'XYZ')`, [st]), (e) => e.code === '23514');
    await c.query('ROLLBACK TO SAVEPOINT a');
    await assert.rejects(c.query(`INSERT INTO production_tasks (production_order_id, task_code, stage, source) VALUES ($1, 'X-1', 'Thổi', 'abc')`, [po]), (e) => e.code === '23514');
  });
});
