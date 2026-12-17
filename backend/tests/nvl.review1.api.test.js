// Vòng sửa 1 sau review (docs/ai/reviews/2026-11-25-nvl-xuat-ngay-lsx.md) — R1, R2, R3, R4, R5, R9. Chỉ lệnh nvl_strict.
process.env.TEST_PGDATABASE = process.env.TEST_PGDATABASE || 'mes_test_rolls';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { prepareTestDb, startServer } = require('./helpers/db');
const { makeUser, api } = require('./helpers/fixtures');
const { setupRollWorld } = require('./helpers/rolls');
const { nvlLoc, mkMaterial, mkNvlOrder, mkTask, addRowBlockedMessage, orderRow } = require('./helpers/nvl');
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
const request = (po, body = {}) => call('POST', `/api/production-orders/${po.id}/request-materials`, body);
const blow = (extra = {}) => ({ stage: 'Thổi', quantity: 1000, machine_id: w.machine, assigned_worker: 'CN review', ...extra });
const rowsOf = async (po) => (await db.query(
  `SELECT material_id, qty, requested_initial FROM production_order_materials WHERE production_order_id = $1 ORDER BY created_at, id`, [po.id])).rows
  .map((r) => [r.material_id, Number(r.qty), r.requested_initial == null ? null : Number(r.requested_initial)]);
const returnQty = async (po, qty) => {
  const lines = (await call('GET', `/api/production-orders/${po.id}/material-returns`)).body.data.lines;
  const r = await call('POST', `/api/production-orders/${po.id}/material-returns`, { items: [{ trx_id: lines[0].trx_id, quantity: qty }] });
  assert.equal(r.status, 201, JSON.stringify(r.body));
};

// ---------- R1 ----------
test('R1: bỏ NVL đã xuất khỏi danh sách → giữ dòng qty 0 + requested_initial', async () => {
  const a = await mkMaterial(loc, 500); const b = await mkMaterial(loc, 500);
  const po = await mkNvlOrder({ materials: [{ id: a, qty: 100 }, { id: b, qty: 50 }] });
  assert.equal((await request(po)).status, 200);
  const r = await call('POST', `/api/production-orders/${po.id}/planned-materials`, { lines: [{ material_id: a, qty: 100, unit: 'KG' }] });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const rows = await rowsOf(po);
  assert.deepEqual(rows.find((x) => x[0] === b).slice(1), [0, 50]);
  assert.deepEqual(rows.find((x) => x[0] === a).slice(1), [100, 100]);
});

test('R1 lệnh cũ: bỏ NVL khỏi danh sách vẫn xóa dòng như trước', async () => {
  const a = await mkMaterial(loc, 500); const b = await mkMaterial(loc, 500);
  const po = await mkNvlOrder({ strict: false, materials: [{ id: a, qty: 100 }, { id: b, qty: 50 }] });
  const r = await call('POST', `/api/production-orders/${po.id}/planned-materials`, { lines: [{ material_id: a, qty: 100, unit: 'KG' }] });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual((await rowsOf(po)).map((x) => x[0]), [a]);
});

// ---------- R2 ----------
test('R2: xuất 100, trả 30, xin lại 30 → requested_initial vẫn 100', async () => {
  const m = await mkMaterial(loc, 500);
  const po = await mkNvlOrder({ materials: [{ id: m, qty: 100 }] });
  assert.equal((await request(po)).status, 200);
  await returnQty(po, 30);
  const r = await request(po, { lines: [{ material_id: m, qty: 100, unit: 'KG' }] });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual((await rowsOf(po)).map((x) => x.slice(1)), [[100, 100]]);
});

test('R2: tăng danh sách 100 → 150 rồi xin → requested_initial 150', async () => {
  const m = await mkMaterial(loc, 500);
  const po = await mkNvlOrder({ materials: [{ id: m, qty: 100 }] });
  assert.equal((await request(po)).status, 200);
  assert.equal((await request(po, { lines: [{ material_id: m, qty: 150, unit: 'KG' }] })).status, 200);
  assert.deepEqual((await rowsOf(po)).map((x) => x.slice(1)), [[150, 150]]);
});

// ---------- R3 ----------
test('R3: /finish khi còn dòng Đang SX → 400 nêu công đoạn + công nhân, lệnh giữ Đang SX', async () => {
  const m = await mkMaterial(loc, 500);
  const po = await mkNvlOrder({ materials: [{ id: m, qty: 100 }] });
  assert.equal((await request(po)).status, 200);
  assert.equal((await call('PUT', `/api/production-orders/${po.id}/tasks`, { tasks: [blow()] })).status, 200);
  await db.query(`UPDATE production_tasks SET status = 'Dừng sản xuất' WHERE production_order_id = $1`, [po.id]);
  await returnQty(po, 100);
  const r = await call('POST', `/api/production-orders/${po.id}/finish`, {});
  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.match(r.body.message, /Thổi/);
  assert.match(r.body.message, /CN review/);
  assert.match(r.body.message, /Dừng sản xuất/);
  assert.match(r.body.message, /hủy/i);
  assert.equal((await orderRow(po.id)).status, 'Đang sản xuất');
});

// ---------- R4 ----------
test('R4: lệnh mới Hoàn thành → PUT đổi status bị chặn, hướng dẫn Hủy hoàn thành', async () => {
  const m = await mkMaterial(loc, 500);
  const po = await mkNvlOrder({ materials: [{ id: m, qty: 100 }] });
  assert.equal((await request(po)).status, 200);
  await returnQty(po, 100);
  assert.equal((await call('POST', `/api/production-orders/${po.id}/finish`, {})).status, 200);
  const r = await call('PUT', `/api/production-orders/${po.id}`, { status: 'Đang sản xuất' });
  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.match(r.body.message, /Hủy hoàn thành/);
  assert.equal((await orderRow(po.id)).status, 'Hoàn thành');
});

// ---------- R5 ----------
test('R5: lệnh mới đã xuất NVL → không sửa số lượng (câu spec 10.10); chưa xuất thì sửa được', async () => {
  const m = await mkMaterial(loc, 500);
  const po = await mkNvlOrder({ materials: [{ id: m, qty: 100 }] });
  const ok = await call('PUT', `/api/production-orders/${po.id}`, { quantity: 1200 });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal((await request(po)).status, 200);
  const r = await call('PUT', `/api/production-orders/${po.id}`, { quantity: 1500 });
  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.equal(r.body.message, `Lệnh ${po.order_code} đã xuất NVL nên không sửa số lượng được. Muốn làm thêm, hãy tạo lệnh sản xuất mới.`);
  assert.equal(Number((await orderRow(po.id)).quantity), 1200);
  // gửi lại đúng số cũ (form lưu đủ trường) không bị chặn
  assert.equal((await call('PUT', `/api/production-orders/${po.id}`, { quantity: 1200, note: 'x' })).status, 200);
});

// ---------- R9 ----------
test('R9: lệnh mới đã Hoàn thành → ghi SL trên dòng CÓ SẴN báo "đã hoàn thành", không nói "chưa xuất NVL"', async () => {
  const m = await mkMaterial(loc, 500);
  const po = await mkNvlOrder({ materials: [{ id: m, qty: 100 }] });
  const t = await mkTask(po, { machine_id: w.machine, quantity: 1000 });
  assert.equal((await request(po)).status, 200);
  await returnQty(po, 100);
  assert.equal((await call('POST', `/api/production-orders/${po.id}/finish`, {})).status, 200);
  const r = await call('PUT', `/api/production-orders/${po.id}/tasks`, { tasks: [blow({ task_code: t.task_code, actual_qty: 10 })] });
  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.match(r.body.message, new RegExp(`Lệnh ${po.order_code} đã hoàn thành`));
  assert.doesNotMatch(r.body.message, /chưa xuất NVL/);
});

// Dòng MỚI thì chốt chặn thêm dòng (productionController.js:1402) chạy trước, nên câu báo là
// "chưa thêm dòng Thổi/Cắt được" — kể cả khi lệnh đã Hoàn thành và đã trả hết NVL.
test('R9b: lệnh mới đã Hoàn thành → gửi dòng MỚI nhận câu chặn thêm dòng', async () => {
  const m = await mkMaterial(loc, 500);
  const po = await mkNvlOrder({ materials: [{ id: m, qty: 100 }] });
  assert.equal((await request(po)).status, 200);
  await returnQty(po, 100);
  assert.equal((await call('POST', `/api/production-orders/${po.id}/finish`, {})).status, 200);
  const r = await call('PUT', `/api/production-orders/${po.id}/tasks`, { tasks: [blow({ actual_qty: 10 })] });
  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.equal(r.body.message, addRowBlockedMessage(po.order_code));
});
