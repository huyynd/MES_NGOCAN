// T9: lệnh nvl_strict chưa xuất NVL không vào "Đang sản xuất" ở 4 cửa (PUT, recomputeOrder, updateTask, saveTasks) — TC4, TC9.
process.env.TEST_PGDATABASE = process.env.TEST_PGDATABASE || 'mes_test_rolls';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { prepareTestDb, startServer } = require('./helpers/db');
const { makeUser, api } = require('./helpers/fixtures');
const { setupRollWorld } = require('./helpers/rolls');
const { nvlLoc, mkMaterial, mkNvlOrder, mkTask, addRowBlockedMessage, orderRow } = require('./helpers/nvl');
const db = require('../src/core/db');
const { gateMessage } = require('../src/modules/production/materialGate');

let srv, editor, w, loc;
before(async () => {
  await prepareTestDb();
  srv = await startServer();
  w = await setupRollWorld();
  loc = await nvlLoc();
  editor = await makeUser({ permissions: { production: { view: 'ALLOW', edit: 'ALLOW', request: 'ALLOW' } } });
});
after(async () => { await srv?.close(); await db.pool.end(); });

const call = (method, path, body) => api(srv.base, editor.token, method, path, body);
const blow = (extra = {}) => ({ stage: 'Thổi', quantity: 100, machine_id: w.machine, assigned_worker: 'CN test', ...extra });
const tasksOf = async (po) => (await db.query(`SELECT id, task_code, status FROM production_tasks WHERE production_order_id = $1 ORDER BY seq`, [po.id])).rows;
const order = (strict) => mkNvlOrder({ strict, world: w });

test('TC4 PUT: đặt tay "Đang sản xuất" khi chưa xuất NVL → 400 câu QT3', async () => {
  const po = await order(true);
  const r = await call('PUT', `/api/production-orders/${po.id}`, { status: 'Đang sản xuất' });
  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.equal(r.body.message, gateMessage(po.order_code));
  assert.equal((await orderRow(po.id)).status, 'Chờ duyệt');
});

// Chốt chặn THÊM dòng (productionController.js:1402) chạy TRƯỚC QT2, nên lệnh chưa xuất NVL mà gửi
// dòng MỚI thì nhận câu "chưa thêm dòng Thổi/Cắt được", không phải câu QT3. Kết quả vẫn là 400 + không ghi dòng.
test('TC4 saveTasks: lưu phân công có dòng "Đang sản xuất" → 400 câu chặn thêm dòng, không ghi dòng', async () => {
  const po = await order(true);
  const r = await call('PUT', `/api/production-orders/${po.id}/tasks`, { tasks: [blow({ status: 'Đang sản xuất' })] });
  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.equal(r.body.message, addRowBlockedMessage(po.order_code));
  assert.equal((await tasksOf(po)).length, 0);
});

test('TC4 updateTask (web/mobile): chuyển dòng sang "Đang sản xuất" → 400 câu QT3', async () => {
  const po = await order(true);
  await mkTask(po, { machine_id: w.machine }); // dòng dựng sẵn: API không cho thêm dòng khi chưa xuất NVL
  const [t] = await tasksOf(po);
  const r = await call('PUT', `/api/production/tasks/${t.id}`, { status: 'Đang sản xuất' });
  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.equal(r.body.message, gateMessage(po.order_code));
  assert.equal((await tasksOf(po))[0].status, 'Chờ');
});

test('TC4 recomputeOrder: dòng đã chạy sẵn (dữ liệu cũ) + lưu lại → lệnh KHÔNG tự lên "Đang sản xuất"', async () => {
  const po = await order(true);
  await mkTask(po, { machine_id: w.machine });
  const [t] = await tasksOf(po);
  await db.query(`UPDATE production_tasks SET status = 'Dừng sản xuất' WHERE id = $1`, [t.id]);
  const r = await call('PUT', `/api/production-orders/${po.id}/tasks`, { tasks: [blow({ task_code: t.task_code, status: 'Dừng sản xuất' })] });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal((await orderRow(po.id)).status, 'Chờ duyệt');
});

test('Đã xuất NVL → cả 3 cửa cho chạy', async () => {
  const m = await mkMaterial(loc, 100);
  const po = await mkNvlOrder({ world: w, materials: [{ id: m, qty: 10 }] });
  assert.equal((await call('POST', `/api/production-orders/${po.id}/request-materials`, {})).status, 200);
  assert.equal((await call('PUT', `/api/production-orders/${po.id}/tasks`, { tasks: [blow({ status: 'Đang sản xuất' }), blow()] })).status, 200);
  const t = (await tasksOf(po))[1];
  assert.equal((await call('PUT', `/api/production/tasks/${t.id}`, { status: 'Đang sản xuất' })).status, 200);
  assert.equal((await orderRow(po.id)).status, 'Đang sản xuất');
});

test('TC9: lệnh cũ (nvl_strict FALSE) — PUT, saveTasks, updateTask "Đang sản xuất" như trước', async () => {
  const a = await order(false);
  assert.equal((await call('PUT', `/api/production-orders/${a.id}`, { status: 'Đang sản xuất' })).status, 200);
  assert.equal((await orderRow(a.id)).status, 'Đang sản xuất');
  const b = await order(false);
  assert.equal((await call('PUT', `/api/production-orders/${b.id}/tasks`, { tasks: [blow({ status: 'Đang sản xuất' }), blow()] })).status, 200);
  assert.equal((await orderRow(b.id)).status, 'Đang sản xuất');
  const t = (await tasksOf(b))[1];
  assert.equal((await call('PUT', `/api/production/tasks/${t.id}`, { status: 'Đang sản xuất' })).status, 200);
});
