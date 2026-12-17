// T10: lệnh nvl_strict chỉ ghi sản lượng khi "Đang sản xuất" và còn NVL đã xuất — TC5, DPX bị từ chối (T10b), 403 (TC10), TC9.
process.env.TEST_PGDATABASE = process.env.TEST_PGDATABASE || 'mes_test_rolls';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { prepareTestDb, startServer } = require('./helpers/db');
const { makeUser, api } = require('./helpers/fixtures');
const { setupRollWorld } = require('./helpers/rolls');
const { nvlLoc, mkMaterial, mkNvlOrder, mkTask, orderRow } = require('./helpers/nvl');
const db = require('../src/core/db');
const { gateMessage } = require('../src/modules/production/materialGate');

let srv, editor, requestOnly, admin, w, loc;
before(async () => {
  await prepareTestDb();
  srv = await startServer();
  w = await setupRollWorld();
  loc = await nvlLoc();
  editor = await makeUser({ permissions: { production: { view: 'ALLOW', edit: 'ALLOW', request: 'ALLOW' } } });
  requestOnly = await makeUser({ permissions: { production: { view: 'ALLOW', request: 'ALLOW' } } });
  admin = await makeUser({ isAdmin: true });
});
after(async () => { await srv?.close(); await db.pool.end(); });

const call = (who, method, path, body) => api(srv.base, who.token, method, path, body);
const blow = (extra = {}) => ({ stage: 'Thổi', quantity: 100, machine_id: w.machine, assigned_worker: 'CN test', ...extra });
const tasksOf = async (po) => (await db.query(`SELECT id, task_code, status, actual_qty FROM production_tasks WHERE production_order_id = $1 ORDER BY seq`, [po.id])).rows;
const saveTasks = (po, tasks, who = editor) => call(who, 'PUT', `/api/production-orders/${po.id}/tasks`, { tasks });
const complete = (po, codes, who = editor) => call(who, 'POST', `/api/production-orders/${po.id}/complete-tasks`, { tasks: codes.map((task_code) => ({ task_code })) });

/** Lệnh mới có 1 dòng Thổi (chưa SL thực); issued = true thì đã Yêu cầu NVL (→ Đang sản xuất). */
async function world({ strict = true, issued = false } = {}) {
  const m = await mkMaterial(loc, 100);
  const po = await mkNvlOrder({ strict, world: w, materials: [{ id: m, qty: 10 }] });
  if (issued) assert.equal((await call(editor, 'POST', `/api/production-orders/${po.id}/request-materials`, {})).status, 200);
  // Lệnh nvl_strict chưa xuất NVL: API lưu phân công nay CHẶN THÊM dòng (productionController.js:1402),
  // nên dựng dòng sẵn bằng SQL. Các trường hợp còn lại vẫn đi qua API như luồng thật.
  if (strict && !issued) await mkTask(po, { machine_id: w.machine });
  else assert.equal((await saveTasks(po, [blow()])).status, 200);
  return { po, task: (await tasksOf(po))[0] };
}

test('TC5 saveTasks: lệnh mới chưa xuất NVL ghi SL thực → 400 câu QT3', async () => {
  const { po, task } = await world();
  const r = await saveTasks(po, [blow({ task_code: task.task_code, actual_qty: 50 })]);
  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.equal(r.body.message, gateMessage(po.order_code));
  assert.equal((await tasksOf(po))[0].actual_qty, null);
});

test('TC5 completeTasks: lệnh mới chưa xuất NVL → 400 câu QT3, dòng không hoàn thành', async () => {
  const { po, task } = await world();
  await db.query(`UPDATE production_tasks SET actual_qty = 50 WHERE id = $1`, [task.id]); // dữ liệu dựng sẵn: đã có SL thực
  const r = await complete(po, [task.task_code]);
  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.equal(r.body.message, gateMessage(po.order_code));
  assert.equal((await tasksOf(po))[0].status, 'Chờ');
});

test('Đã xuất NVL (Đang sản xuất) → ghi SL thực + hoàn thành dòng được', async () => {
  const { po, task } = await world({ issued: true });
  assert.equal((await saveTasks(po, [blow({ task_code: task.task_code, actual_qty: 50 })])).status, 200);
  const r = await complete(po, [task.task_code]);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal((await tasksOf(po))[0].status, 'Hoàn thành');
});

test('T10b: đảo phiếu DPX lệnh mới bị từ chối → lệnh vẫn ghi SL bình thường (bớt NVL dùng phiếu trả)', async () => {
  const { po, task } = await world({ issued: true });
  const slip = (await db.query(`SELECT slip_code FROM outbound_slips WHERE prod_order_id = $1`, [po.id])).rows[0].slip_code;
  const rv = await call(admin, 'POST', '/api/outbound-slips/reverse', { slip_code: slip });
  assert.equal(rv.status, 400, JSON.stringify(rv.body));
  assert.equal((await orderRow(po.id)).status, 'Đang sản xuất');
  assert.equal((await saveTasks(po, [blow({ task_code: task.task_code, actual_qty: 50 })])).status, 200);
  assert.equal((await complete(po, [task.task_code])).status, 200);
});

test('TC10: vai trò không có production:edit gọi complete-tasks / lưu phân công → 403', async () => {
  const { po, task } = await world({ issued: true });
  await db.query(`UPDATE production_tasks SET actual_qty = 50 WHERE id = $1`, [task.id]);
  assert.equal((await complete(po, [task.task_code], requestOnly)).status, 403);
  assert.equal((await saveTasks(po, [blow({ task_code: task.task_code, actual_qty: 60 })], requestOnly)).status, 403);
  assert.equal((await tasksOf(po))[0].status, 'Chờ');
});

test('TC9: lệnh cũ — ghi SL thực + hoàn thành dòng như trước (không cần xuất NVL)', async () => {
  const { po, task } = await world({ strict: false });
  assert.equal((await saveTasks(po, [blow({ task_code: task.task_code, actual_qty: 50 })])).status, 200);
  const r = await complete(po, [task.task_code]);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal((await tasksOf(po))[0].status, 'Hoàn thành');
});
