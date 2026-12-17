// Vòng sửa 2 sau review — R10 (spec 10.11), R11 (code RUNNING_TASKS). Chỉ lệnh nvl_strict.
process.env.TEST_PGDATABASE = process.env.TEST_PGDATABASE || 'mes_test_rolls';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { prepareTestDb, startServer } = require('./helpers/db');
const { makeUser, api } = require('./helpers/fixtures');
const { setupRollWorld } = require('./helpers/rolls');
const { nvlLoc, mkMaterial, mkNvlOrder, orderRow } = require('./helpers/nvl');
const db = require('../src/core/db');

let srv, editor, w, loc;
before(async () => {
  await prepareTestDb();
  srv = await startServer();
  w = await setupRollWorld();
  loc = await nvlLoc();
  editor = await makeUser({ permissions: { production: { view: 'ALLOW', edit: 'ALLOW', request: 'ALLOW' } } });
  await db.query(`DELETE FROM app_settings WHERE key = 'nvl_shortfall_percent'`);
});
after(async () => { await srv?.close(); await db.pool.end(); });

const call = (method, path, body) => api(srv.base, editor.token, method, path, body);
const blow = (extra = {}) => ({ stage: 'Thổi', quantity: 1000, machine_id: w.machine, assigned_worker: 'CN r2', ...extra });
const returnAll = async (po, qty) => {
  const lines = (await call('GET', `/api/production-orders/${po.id}/material-returns`)).body.data.lines;
  const r = await call('POST', `/api/production-orders/${po.id}/material-returns`, { items: [{ trx_id: lines[0].trx_id, quantity: qty }] });
  assert.equal(r.status, 201, JSON.stringify(r.body));
};
const tasksOf = async (po) => (await db.query(
  `SELECT id, task_code, stage, quantity, machine_id, assigned_worker, status FROM production_tasks WHERE production_order_id = $1 ORDER BY seq, id`, [po.id])).rows;

async function finishedWithWaiting() {
  const m = await mkMaterial(loc, 500);
  const po = await mkNvlOrder({ materials: [{ id: m, qty: 100 }] });
  assert.equal((await call('POST', `/api/production-orders/${po.id}/request-materials`, {})).status, 200);
  const s = await call('PUT', `/api/production-orders/${po.id}/tasks`, { tasks: [blow({ status: 'Chờ' })] });
  assert.equal(s.status, 200, JSON.stringify(s.body));
  await returnAll(po, 100);
  const f = await call('POST', `/api/production-orders/${po.id}/finish`, {});
  assert.equal(f.status, 200, JSON.stringify(f.body));
  assert.equal((await orderRow(po.id)).status, 'Hoàn thành');
  const [task] = await tasksOf(po);
  assert.equal(task.status, 'Chờ');
  return { po, task };
}

test('R10: lệnh mới Hoàn thành → updateTask đổi dòng Chờ sang Đang SX bị 400 "đã hoàn thành"', async () => {
  const { po, task } = await finishedWithWaiting();
  const r = await call('PUT', `/api/production/tasks/${task.id}`, { status: 'Đang sản xuất' });
  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.match(r.body.message, new RegExp(`Lệnh ${po.order_code} đã hoàn thành`));
  assert.doesNotMatch(r.body.message, /chưa xuất NVL/);
  assert.equal((await tasksOf(po))[0].status, 'Chờ');
  assert.equal((await orderRow(po.id)).status, 'Hoàn thành');
});

test('R10: lệnh mới Hoàn thành → saveTasks đổi dòng sang Đang SX hoặc thêm dòng chạy mới bị 400', async () => {
  const { po, task } = await finishedWithWaiting();
  const keep = { task_code: task.task_code, stage: task.stage, quantity: Number(task.quantity), machine_id: task.machine_id, assigned_worker: task.assigned_worker };
  const r = await call('PUT', `/api/production-orders/${po.id}/tasks`, { tasks: [{ ...keep, status: 'Đang sản xuất' }] });
  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.match(r.body.message, /đã hoàn thành/);
  const r2 = await call('PUT', `/api/production-orders/${po.id}/tasks`, { tasks: [{ ...keep, status: 'Chờ' }, blow({ status: 'Đang sản xuất' })] });
  assert.equal(r2.status, 400, JSON.stringify(r2.body));
  assert.equal((await tasksOf(po)).length, 1);
  assert.equal((await orderRow(po.id)).status, 'Hoàn thành');
});

test('R11: /finish còn dòng đang chạy → 400 kèm code RUNNING_TASKS', async () => {
  const m = await mkMaterial(loc, 500);
  const po = await mkNvlOrder({ materials: [{ id: m, qty: 100 }] });
  assert.equal((await call('POST', `/api/production-orders/${po.id}/request-materials`, {})).status, 200);
  assert.equal((await call('PUT', `/api/production-orders/${po.id}/tasks`, { tasks: [blow({ status: 'Đang sản xuất' })] })).status, 200);
  const r = await call('POST', `/api/production-orders/${po.id}/finish`, {});
  assert.equal(r.status, 400);
  assert.equal(r.body.code, 'RUNNING_TASKS');
  assert.match(r.body.message, /còn dòng phân công đang chạy/);
});
