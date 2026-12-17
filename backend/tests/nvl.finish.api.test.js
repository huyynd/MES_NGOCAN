// T12: hoàn thành có điều kiện (lệnh nvl_strict) + POST /production-orders/:id/finish — TC7, ngưỡng 98% (setting), lệnh cũ.
process.env.TEST_PGDATABASE = process.env.TEST_PGDATABASE || 'mes_test_rolls';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { prepareTestDb, startServer } = require('./helpers/db');
const { makeUser, api } = require('./helpers/fixtures');
const { setupRollWorld } = require('./helpers/rolls');
const { nvlLoc, mkMaterial, mkNvlOrder, orderRow } = require('./helpers/nvl');
const db = require('../src/core/db');

let srv, editor, requestOnly, admin, w, loc;
before(async () => {
  await prepareTestDb();
  srv = await startServer();
  w = await setupRollWorld();
  loc = await nvlLoc();
  editor = await makeUser({ permissions: { production: { view: 'ALLOW', edit: 'ALLOW', request: 'ALLOW' } } });
  requestOnly = await makeUser({ permissions: { production: { view: 'ALLOW', request: 'ALLOW' } } });
  admin = await makeUser({ isAdmin: true });
  await db.query(`DELETE FROM app_settings WHERE key = 'nvl_shortfall_percent'`); // mặc định 2
});
after(async () => {
  await db.query(`DELETE FROM app_settings WHERE key = 'nvl_shortfall_percent'`);
  await srv?.close(); await db.pool.end();
});

const call = (who, method, path, body) => api(srv.base, who.token, method, path, body);
const finish = (po, who = editor) => call(who, 'POST', `/api/production-orders/${po.id}/finish`, {});
const blow = (extra = {}) => ({ stage: 'Thổi', quantity: 1000, machine_id: w.machine, assigned_worker: 'CN test', ...extra });
const taskOf = async (po) => (await db.query(`SELECT id, task_code FROM production_tasks WHERE production_order_id = $1 ORDER BY seq`, [po.id])).rows[0];

/** Lệnh 1000 KG (BTP, công đoạn cuối Thổi), NVL 1000 KG; strict thì đã Yêu cầu NVL. Hoàn thành 1 dòng Thổi SL `made`. */
async function produced(made, { strict = true } = {}) {
  const m = await mkMaterial(loc, 1000);
  const po = await mkNvlOrder({ strict, materials: [{ id: m, qty: 1000 }] });
  if (strict) assert.equal((await call(editor, 'POST', `/api/production-orders/${po.id}/request-materials`, {})).status, 200);
  assert.equal((await call(editor, 'PUT', `/api/production-orders/${po.id}/tasks`, { tasks: [blow()] })).status, 200);
  const t = await taskOf(po);
  assert.equal((await call(editor, 'PUT', `/api/production-orders/${po.id}/tasks`, { tasks: [blow({ task_code: t.task_code, actual_qty: made })] })).status, 200);
  const c = await call(editor, 'POST', `/api/production-orders/${po.id}/complete-tasks`, { tasks: [{ task_code: t.task_code }] });
  assert.equal(c.status, 200, JSON.stringify(c.body));
  return { m, po, task: t };
}
const returnAll = async (po, qty) => {
  const lines = (await call(editor, 'GET', `/api/production-orders/${po.id}/material-returns`)).body.data.lines;
  const r = await call(editor, 'POST', `/api/production-orders/${po.id}/material-returns`, { items: [{ trx_id: lines[0].trx_id, quantity: qty }] });
  assert.equal(r.status, 201, JSON.stringify(r.body));
};

test('Đạt ngưỡng 98% nhưng còn NVL → giữ Đang SX; trả đủ → tự Hoàn thành', async () => {
  const { po } = await produced(990);
  assert.equal((await orderRow(po.id)).status, 'Đang sản xuất');
  await returnAll(po, 10);
  assert.equal((await orderRow(po.id)).status, 'Hoàn thành');
});

test('Dưới ngưỡng 98% (970) → trả hết phần còn lại vẫn Đang SX (không tự Hoàn thành)', async () => {
  const { po } = await produced(970);
  await returnAll(po, 30);
  assert.equal((await orderRow(po.id)).status, 'Đang sản xuất');
});

test('Ngưỡng đọc từ setting: nvl_shortfall_percent = 0 → 990 + trả đủ vẫn Đang SX', async () => {
  await db.query(`INSERT INTO app_settings (key, value) VALUES ('nvl_shortfall_percent', to_jsonb(0))
                  ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`);
  try {
    const { po } = await produced(990);
    await returnAll(po, 10);
    assert.equal((await orderRow(po.id)).status, 'Đang sản xuất');
  } finally { await db.query(`DELETE FROM app_settings WHERE key = 'nvl_shortfall_percent'`); }
});

test('TC7 /finish: còn NVL → 400 liệt kê NVL + số còn lại; trả đủ → Hoàn thành', async () => {
  const { m, po } = await produced(600);
  const r = await finish(po);
  assert.equal(r.status, 400, JSON.stringify(r.body));
  const code = (await db.query(`SELECT product_code FROM products WHERE id = $1`, [m])).rows[0].product_code;
  assert.match(r.body.message, new RegExp(code));
  assert.match(r.body.message, /400/);
  assert.match(r.body.message, /trả NVL/);
  assert.equal(r.body.materials.length, 1);
  assert.equal(Math.round(r.body.materials[0].remaining), 400);
  assert.equal((await orderRow(po.id)).status, 'Đang sản xuất');
  await returnAll(po, 400);
  assert.equal((await orderRow(po.id)).status, 'Đang sản xuất'); // dưới ngưỡng → không tự Hoàn thành
  const ok = await finish(po);
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal((await orderRow(po.id)).status, 'Hoàn thành');
});

test('/finish: lệnh cũ → 400, trạng thái giữ', async () => {
  const { po } = await produced(600, { strict: false });
  const before = (await orderRow(po.id)).status;
  const r = await finish(po);
  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.equal((await orderRow(po.id)).status, before);
});

test('/finish: lệnh mới chưa Đang SX → 400', async () => {
  const m = await mkMaterial(loc, 10);
  const po = await mkNvlOrder({ materials: [{ id: m, qty: 10 }] });
  assert.equal((await finish(po)).status, 400);
  assert.equal((await orderRow(po.id)).status, 'Chờ duyệt');
});

test('/finish: vai trò thiếu production:edit → 403; id sai → 400/404 không 500', async () => {
  const { po } = await produced(600);
  await returnAll(po, 400);
  assert.equal((await finish(po, requestOnly)).status, 403);
  assert.equal((await orderRow(po.id)).status, 'Đang sản xuất');
  assert.ok([400, 404].includes((await call(editor, 'POST', '/api/production-orders/khong-phai-uuid/finish', {})).status));
});

test('Lệnh cũ giữ ngưỡng 100%: 990 → Đang SX', async () => {
  const { po } = await produced(990, { strict: false });
  assert.equal((await orderRow(po.id)).status, 'Đang sản xuất');
});

test('reopenTask: lệnh mới tự Hoàn thành → Admin hủy hoàn thành dòng → về Đang SX', async () => {
  const { po, task } = await produced(990);
  await returnAll(po, 10);
  assert.equal((await orderRow(po.id)).status, 'Hoàn thành');
  const r = await call(admin, 'POST', `/api/production/tasks/${task.id}/reopen`, {});
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal((await orderRow(po.id)).status, 'Đang sản xuất');
});
