// Cân cuộn Thổi — T2: hàm dùng chung appendRollTask (thêm 1 dòng Thổi, đi qua đúng các chốt của Lưu phân công).
process.env.TEST_PGDATABASE = process.env.TEST_PGDATABASE || 'mes_test_scale';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { prepareTestDb, startServer } = require('./helpers/db');
const { makeUser, api } = require('./helpers/fixtures');
const { setupRollWorld, mkOrder } = require('./helpers/rolls');
const db = require('../src/core/db');
const { appendRollTask, RollTaskError, actualCapMessage, maxTaskSuffix } = require('../src/modules/production/rollTaskService');

let srv, admin, w;
before(async () => {
  await prepareTestDb();
  srv = await startServer();
  admin = await makeUser({ isAdmin: true });
  w = await setupRollWorld();
});
after(async () => { await srv?.close(); await db.pool.end(); });

async function append(poId, fields) {
  const c = await db.pool.connect();
  try {
    await c.query('BEGIN');
    const row = await appendRollTask(c, poId, fields);
    await c.query('COMMIT');
    return row;
  } catch (e) { await c.query('ROLLBACK'); throw e; } finally { c.release(); }
}
const base = () => ({ actual_qty: 34.5, machine_id: w.machine, assigned_worker: 'CN cân', planned_date: '2026-12-16', source: 'scale' });
const tasksOf = async (po) => (await db.query(
  `SELECT task_code, stage, quantity::float8 q, actual_qty::float8 a, status, roll_code, source, planned_date::text d, seq, machine_id, assigned_worker
     FROM production_tasks WHERE production_order_id = $1 ORDER BY seq`, [po.id])).rows;

test('T2: thêm dòng Thổi — mã dòng / mã cuộn kế tiếp, SL kế hoạch 0, trạng thái Chờ, nguồn cân', async () => {
  const po = await mkOrder(w);
  const r1 = await append(po.id, base());
  const r2 = await append(po.id, { ...base(), actual_qty: 33.9 });
  const rows = await tasksOf(po);
  assert.equal(rows.length, 2);
  assert.deepEqual(rows.map((t) => t.roll_code), [`${po.order_code}_1_001`, `${po.order_code}_1_002`]);
  assert.deepEqual(rows.map((t) => t.task_code), [`${po.order_code}-1`, `${po.order_code}-2`]);
  assert.deepEqual(rows.map((t) => t.seq), [1, 2]);
  for (const t of rows) {
    assert.equal(t.stage, 'Thổi'); assert.equal(t.q, 0); assert.equal(t.status, 'Chờ');
    assert.equal(t.source, 'scale'); assert.equal(t.d, '2026-12-16');
    assert.equal(t.machine_id, w.machine); assert.equal(t.assigned_worker, 'CN cân');
  }
  assert.deepEqual(rows.map((t) => t.a), [34.5, 33.9]);
  assert.equal(r1.roll_code, `${po.order_code}_1_001`);
  assert.equal(r2.task_code, `${po.order_code}-2`);
});

test('T2: nối tiếp sau dòng gõ tay — không trùng mã, dòng cũ giữ nguyên', async () => {
  const po = await mkOrder(w);
  const save = await api(srv.base, admin.token, 'PUT', `/api/production-orders/${po.id}/tasks`,
    { tasks: [{ stage: 'Thổi', quantity: 100, actual_qty: 30, machine_id: w.machine, assigned_worker: 'CN tay' }] });
  assert.equal(save.status, 200, JSON.stringify(save.body));
  await append(po.id, base());
  const rows = await tasksOf(po);
  assert.deepEqual(rows.map((t) => [t.task_code, t.roll_code, t.source]), [
    [`${po.order_code}-1`, `${po.order_code}_1_001`, 'manual'],
    [`${po.order_code}-2`, `${po.order_code}_1_002`, 'scale'],
  ]);
});

test('T2: lệnh Đã hủy → chặn, không thêm dòng', async () => {
  const po = await mkOrder(w);
  await db.query(`UPDATE production_orders SET status = 'Đã hủy' WHERE id = $1`, [po.id]);
  await assert.rejects(append(po.id, base()), (e) => e instanceof RollTaskError && /Hủy/.test(e.message));
  assert.equal((await tasksOf(po)).length, 0);
});

test('T2: vượt 150% SL thực cộng dồn Thổi → chặn', async () => {
  const po = await mkOrder(w); // SL lệnh 1000 → trần 1500
  await append(po.id, { ...base(), actual_qty: 1490 });
  await assert.rejects(append(po.id, { ...base(), actual_qty: 20 }), (e) => e instanceof RollTaskError && /150%/.test(e.message));
  assert.equal((await tasksOf(po)).length, 1);
});

test('T2: kg ≤ 0 hoặc không phải số → chặn', async () => {
  const po = await mkOrder(w);
  await assert.rejects(append(po.id, { ...base(), actual_qty: 0 }), RollTaskError);
  await assert.rejects(append(po.id, { ...base(), actual_qty: -1 }), RollTaskError);
  await assert.rejects(append(po.id, { ...base(), actual_qty: 'abc' }), RollTaskError);
});

test('T2: máy đang Bảo trì → chặn', async () => {
  const po = await mkOrder(w);
  const m = (await db.query(`INSERT INTO machines (machine_code, name, factory, status) VALUES ($1, 'Máy BT', 'Nhà máy thổi', 'Bảo trì') RETURNING id`, ['MBT' + Date.now()])).rows[0].id;
  await assert.rejects(append(po.id, { ...base(), machine_id: m }), (e) => e instanceof RollTaskError && /Bảo trì/.test(e.message));
});

test('T2: lệnh luồng NVL mới chưa xuất NVL → chặn (QT3)', async () => {
  const po = await mkOrder(w);
  await db.query(`UPDATE production_orders SET nvl_strict = TRUE, status = 'Đang sản xuất' WHERE id = $1`, [po.id]);
  await assert.rejects(append(po.id, base()), (e) => e.name === 'GateError' || e instanceof RollTaskError);
  assert.equal((await tasksOf(po)).length, 0);
});

test('T2: hàm dùng chung — trần 150% và số hậu tố mã dòng', () => {
  assert.equal(actualCapMessage(1000, { 'Thổi': 1500 }), null);
  assert.match(actualCapMessage(1000, { 'Thổi': 1500.5 }), /150%/);
  assert.equal(maxTaskSuffix([{ task_code: 'LSX1-3' }, { task_code: 'LSX1-12' }, { task_code: 'abc' }]), 12);
});
