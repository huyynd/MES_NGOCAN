// Cân cuộn Thổi — T3: "Lưu phân công" (thay thế toàn bộ) KHÔNG được xóa cuộn từ cân mà màn hình chưa từng thấy.
// Kịch bản lỗi: tổ trưởng mở màn phân công → cân thêm cuộn → tổ trưởng bấm Lưu → cuộn cân bị xóa mất.
process.env.TEST_PGDATABASE = process.env.TEST_PGDATABASE || 'mes_test_scale';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { prepareTestDb, startServer } = require('./helpers/db');
const { makeUser, api } = require('./helpers/fixtures');
const { setupRollWorld, mkOrder } = require('./helpers/rolls');
const db = require('../src/core/db');
const { appendRollTask } = require('../src/modules/production/rollTaskService');

let srv, admin, w;
before(async () => {
  await prepareTestDb();
  srv = await startServer();
  admin = await makeUser({ isAdmin: true });
  w = await setupRollWorld();
});
after(async () => { await srv?.close(); await db.pool.end(); });

async function scaleRoll(poId, kg) {
  const c = await db.pool.connect();
  try {
    await c.query('BEGIN');
    const r = await appendRollTask(c, poId, { actual_qty: kg, machine_id: w.machine, assigned_worker: 'CN', planned_date: '2026-12-16', source: 'scale' });
    await c.query('COMMIT'); return r;
  } catch (e) { await c.query('ROLLBACK'); throw e; } finally { c.release(); }
}
const getTasks = async (po) => (await api(srv.base, admin.token, 'GET', `/api/production-orders/${po.id}/tasks`)).body.data;
const strip = (rows) => rows.map(({ id, created_at, updated_at, machine_name, machine_factory, roll_code, ...t }) => t);
const save = (po, body) => api(srv.base, admin.token, 'PUT', `/api/production-orders/${po.id}/tasks`, body);
const codes = async (po) => (await db.query(`SELECT task_code, source FROM production_tasks WHERE production_order_id = $1 ORDER BY seq`, [po.id])).rows;

test('T3: màn hình tải trước, cân thêm cuộn, rồi Lưu (có known_codes) → cuộn cân còn nguyên', async () => {
  const po = await mkOrder(w);
  await scaleRoll(po.id, 30);
  const loaded = await getTasks(po);                         // màn hình thấy 1 cuộn
  await scaleRoll(po.id, 31);                                // cân thêm sau khi màn hình đã tải
  const r = await save(po, { tasks: strip(loaded).map((t) => ({ ...t, note: 'sửa' })), known_codes: loaded.map((t) => t.task_code) });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const rows = await codes(po);
  assert.equal(rows.length, 2, 'cuộn cân thứ 2 phải còn');
  assert.ok(rows.every((x) => x.source === 'scale'));
});

test('T3: payload kiểu cũ (không gửi known_codes) → mọi cuộn cân vắng mặt đều được giữ', async () => {
  const po = await mkOrder(w);
  await scaleRoll(po.id, 30);
  const r = await save(po, { tasks: [{ stage: 'Thổi', quantity: 100, actual_qty: 20, machine_id: w.machine, assigned_worker: 'CN tay' }] });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const rows = await codes(po);
  assert.deepEqual(rows.map((x) => x.source).sort(), ['manual', 'scale']);
});

test('T3: tổ trưởng CỐ Ý xóa cuộn cân (đã thấy trong known_codes, bỏ khỏi tasks) → xóa được', async () => {
  const po = await mkOrder(w);
  await scaleRoll(po.id, 30); await scaleRoll(po.id, 30); // bấm đúp → 2 cuộn
  const loaded = await getTasks(po);
  const r = await save(po, { tasks: strip(loaded.slice(0, 1)), known_codes: loaded.map((t) => t.task_code) });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal((await codes(po)).length, 1);
});

test('T3: cuộn cân được giữ vẫn tính vào trần 150%', async () => {
  const po = await mkOrder(w); // trần 1500
  await scaleRoll(po.id, 1400);
  const r = await save(po, { tasks: [{ stage: 'Thổi', quantity: 100, actual_qty: 200, machine_id: w.machine, assigned_worker: 'CN tay' }], known_codes: [] });
  assert.equal(r.status, 400);
  assert.match(r.body.message, /150%/);
});

test('T3: Lưu giữ nguyên nguồn "scale" của cuộn cân đã sửa kg', async () => {
  const po = await mkOrder(w);
  await scaleRoll(po.id, 30);
  const loaded = await getTasks(po);
  const r = await save(po, { tasks: strip(loaded).map((t) => ({ ...t, actual_qty: 29.5 })), known_codes: loaded.map((t) => t.task_code) });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const row = (await db.query(`SELECT actual_qty::float8 a, source FROM production_tasks WHERE production_order_id = $1`, [po.id])).rows[0];
  assert.deepEqual(row, { a: 29.5, source: 'scale' });
});
