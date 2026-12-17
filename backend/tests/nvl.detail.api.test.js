// T13: GET /production-orders/:id trả materials_progress (QT4 — computeConsumption + producedQtyLastStage) và gate_message.
process.env.TEST_PGDATABASE = process.env.TEST_PGDATABASE || 'mes_test_rolls';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { prepareTestDb, startServer } = require('./helpers/db');
const { makeUser, api } = require('./helpers/fixtures');
const { setupRollWorld } = require('./helpers/rolls');
const { nvlLoc, mkMaterial, mkNvlOrder } = require('./helpers/nvl');
const db = require('../src/core/db');
const { gateMessage } = require('../src/modules/production/materialGate');

let srv, editor, w, loc;
before(async () => {
  await prepareTestDb();
  // Ca TC6 dùng NVL 1.100 kg cho lệnh 1.000 KG (110%) → nới trần NVL đầu vào (mặc định 105%) cho file này
  await db.query(`INSERT INTO app_settings (key, value) VALUES ('nvl_max_input_percent', to_jsonb(110)) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`);
  srv = await startServer();
  w = await setupRollWorld();
  loc = await nvlLoc();
  editor = await makeUser({ permissions: { production: { view: 'ALLOW', edit: 'ALLOW', request: 'ALLOW' } } });
});
after(async () => { await db.query(`DELETE FROM app_settings WHERE key = 'nvl_max_input_percent'`); await srv?.close(); await db.pool.end(); });

const call = (method, path, body) => api(srv.base, editor.token, method, path, body);
const detail = async (po) => { const r = await call('GET', `/api/production-orders/${po.id}`); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body; };
const blow = (extra = {}) => ({ stage: 'Thổi', quantity: 1000, machine_id: w.machine, assigned_worker: 'CN test', ...extra });

test('Lệnh mới chưa xuất NVL → gate_message = câu QT3, progress issued 0', async () => {
  const m = await mkMaterial(loc, 2000);
  const po = await mkNvlOrder({ materials: [{ id: m, qty: 1100 }] });
  const d = await detail(po);
  assert.equal(d.gate_message, gateMessage(po.order_code));
  assert.equal(d.materials_progress.length, 1);
  assert.equal(d.materials_progress[0].issued, 0);
});

test('TC6: 1.000 kg, NVL ban đầu 1.100, đã xuất 1.100, đã SX 600 → tiêu hao 660, còn lại 440; gate_message null', async () => {
  const m = await mkMaterial(loc, 2000);
  const po = await mkNvlOrder({ materials: [{ id: m, qty: 1100 }] });
  assert.equal((await call('POST', `/api/production-orders/${po.id}/request-materials`, {})).status, 200);
  assert.equal((await call('PUT', `/api/production-orders/${po.id}/tasks`, { tasks: [blow()] })).status, 200);
  const t = (await db.query(`SELECT task_code FROM production_tasks WHERE production_order_id = $1`, [po.id])).rows[0];
  assert.equal((await call('PUT', `/api/production-orders/${po.id}/tasks`, { tasks: [blow({ task_code: t.task_code, actual_qty: 600 })] })).status, 200);
  assert.equal((await call('POST', `/api/production-orders/${po.id}/complete-tasks`, { tasks: [{ task_code: t.task_code }] })).status, 200);
  const d = await detail(po);
  assert.equal(d.gate_message, null);
  const p = d.materials_progress[0];
  assert.equal(p.product_id, m);
  assert.equal(p.requested_initial, 1100);
  assert.equal(p.issued, 1100);
  assert.equal(p.returned, 0);
  assert.ok(Math.abs(p.consumed - 660) < 0.001, String(p.consumed));
  assert.ok(Math.abs(p.remaining - 440) < 0.001, String(p.remaining));
  assert.equal(p.over, false);
});

// SL lệnh 0 bị CHECK (quantity > 0) ở CSDL chặn sẵn — nhánh đó đã có test đơn vị T3 (nvl.gate.test.js).
test('TC12: lệnh mới không có NVL → materials_progress rỗng, không lỗi', async () => {
  const po = await mkNvlOrder({ materials: [] });
  const d = await detail(po);
  assert.deepEqual(d.materials_progress, []);
});

test('Lệnh cũ → materials_progress null, gate_message null', async () => {
  const m = await mkMaterial(loc, 10);
  const po = await mkNvlOrder({ strict: false, materials: [{ id: m, qty: 5 }] });
  const d = await detail(po);
  assert.equal(d.materials_progress, null);
  assert.equal(d.gate_message, null);
});
