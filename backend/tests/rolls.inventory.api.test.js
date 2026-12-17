// Tồn kho theo cuộn — xuất / điều chỉnh / kiểm kê / chuyển kho trên lô có cuộn (T11–T13, TC13).
process.env.TEST_PGDATABASE = process.env.TEST_PGDATABASE || 'mes_test_rolls';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { prepareTestDb, startServer } = require('./helpers/db');
const { makeUser, api } = require('./helpers/fixtures');
const { setupRollWorld, mkOrder, rollMap, lotQty } = require('./helpers/rolls');
const db = require('../src/core/db');
const { applyStock } = require('../src/core/lib/stock');
const rolls = require('../src/core/lib/rolls');

let srv, admin, w;
before(async () => { await prepareTestDb(); srv = await startServer(); admin = await makeUser({ isAdmin: true }); w = await setupRollWorld(); });
after(async () => { await srv?.close(); await db.pool.end(); });

/** Lô 180 kg ở BTP = cuộn 001 (100) + 002 (80), lô = mã một LSX mới. */
async function rollLot() {
  const po = await mkOrder(w);
  const lot = { product_id: w.roll, location_id: w.btpLoc, spec_key: w.specKey, lot_code: po.order_code };
  const c = await db.pool.connect();
  try {
    await c.query('BEGIN');
    await applyStock(c, { ...lot, specs: w.specs, delta: 180, unit: 'kg', trx_type: 'Nhập' });
    await rolls.addRoll(c, lot, { roll_code: `${po.order_code}_1_001`, stage: 1, qty: 100 });
    await rolls.addRoll(c, lot, { roll_code: `${po.order_code}_1_002`, stage: 1, qty: 80 });
    await c.query('COMMIT');
  } finally { c.release(); }
  return { lot, c: po.order_code };
}
async function balanced(lot) {
  const l = await rolls.listRolls(db, lot);
  const sum = l.rolls.reduce((s, r) => s + r.qty_remaining, 0) + l.unknown_qty;
  assert.equal(Math.round(sum * 100) / 100, await lotQty(lot), 'tổng cuộn + không rõ cuộn phải = số lô');
}
const line = (lot, quantity) => ({ product_id: lot.product_id, spec_key: lot.spec_key, lot_code: lot.lot_code, quantity, unit: 'KG' });

test('T11/TC13: Xuất kho 120 → trừ 001 rồi 002; tổng cuộn = lô', async () => {
  const { lot, c } = await rollLot();
  const r = await api(srv.base, admin.token, 'POST', '/api/inventory/adjust', { trx_type: 'Xuất', location_id: lot.location_id, lines: [line(lot, 120)] });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.deepEqual(await rollMap(lot), { [`${c}_1_001`]: [0, 'Hết'], [`${c}_1_002`]: [60, 'Đang cắt dở'] });
  await balanced(lot);
});

test('T13/Q4: Điều chỉnh tăng → vào "Không rõ cuộn"; giảm → trừ không rõ cuộn trước rồi 001→n', async () => {
  const { lot, c } = await rollLot();
  let r = await api(srv.base, admin.token, 'POST', '/api/inventory/adjust', { trx_type: 'Điều chỉnh', location_id: lot.location_id, lines: [line(lot, 20)] });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal((await rolls.listRolls(db, lot)).unknown_qty, 20);
  r = await api(srv.base, admin.token, 'POST', '/api/inventory/adjust', { trx_type: 'Điều chỉnh', location_id: lot.location_id, lines: [line(lot, -50)] });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.deepEqual(await rollMap(lot), { [`${c}_1_001`]: [70, 'Đang cắt dở'], [`${c}_1_002`]: [80, 'Còn'] });
  await balanced(lot);
});

test('T13/TC13: Kiểm kê về 90 (giảm) rồi 100 (tăng) → tổng cuộn = lô', async () => {
  const { lot, c } = await rollLot();
  const count = (quantity) => api(srv.base, admin.token, 'POST', '/api/inventory/stock', { ...line(lot, quantity), location_id: lot.location_id });
  assert.equal((await count(90)).status, 201);
  assert.deepEqual(await rollMap(lot), { [`${c}_1_001`]: [10, 'Đang cắt dở'], [`${c}_1_002`]: [80, 'Còn'] });
  assert.equal((await count(100)).status, 201);
  assert.equal((await rolls.listRolls(db, lot)).unknown_qty, 10);
  await balanced(lot);
});

test('T12/Q3: Chuyển kho 130/180 → cuộn đi theo phần chuyển (tách 002); tổng 2 kho = số lô', async () => {
  const { lot, c } = await rollLot();
  const r = await api(srv.base, admin.token, 'POST', '/api/inventory/transfer', {
    product_id: lot.product_id, from_location_id: lot.location_id, to_location_id: w.btpLoc2,
    quantity: 130, unit: 'KG', lot_code: lot.lot_code, spec_key: lot.spec_key });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const dst = { ...lot, location_id: w.btpLoc2 };
  assert.deepEqual(await rollMap(lot), { [`${c}_1_002`]: [50, 'Còn'] });
  assert.deepEqual(await rollMap(dst), { [`${c}_1_001`]: [100, 'Còn'], [`${c}_1_002`]: [30, 'Còn'] });
  await balanced(lot); await balanced(dst);
});

test('T14: GET /inventory/rolls trả cuộn + trạng thái + không rõ cuộn; thiếu quyền 403; tham số sai 400', async () => {
  const { lot, c } = await rollLot();
  await api(srv.base, admin.token, 'POST', '/api/inventory/adjust', { trx_type: 'Xuất', location_id: lot.location_id, lines: [line(lot, 120)] });
  const qs = new URLSearchParams({ product_id: lot.product_id, location_id: lot.location_id, spec_key: lot.spec_key, lot_code: lot.lot_code });
  const r = await api(srv.base, admin.token, 'GET', `/api/inventory/rolls?${qs}`);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.data.lot_qty, 60);
  assert.equal(r.body.data.unknown_qty, 0);
  assert.deepEqual(r.body.data.rolls.map((x) => [x.roll_code, x.qty_initial, x.qty_remaining, x.status]),
    [[`${c}_1_001`, 100, 0, 'Hết'], [`${c}_1_002`, 80, 60, 'Đang cắt dở']]);
  const noPerm = await makeUser({ permissions: { production: { view: 'ALLOW' } } });
  assert.equal((await api(srv.base, noPerm.token, 'GET', `/api/inventory/rolls?${qs}`)).status, 403);
  assert.equal((await api(srv.base, admin.token, 'GET', `/api/inventory/rolls?product_id=abc&lot_code=x`)).status, 400);
  assert.equal((await api(srv.base, admin.token, 'GET', `/api/inventory/rolls?product_id=${lot.product_id}&location_id=${lot.location_id}`)).status, 400);
});

test('T14: roll-availability giữ trường cũ + thêm danh sách cuộn từng lô', async () => {
  const { lot, c } = await rollLot();
  const po = (await db.query(`SELECT id FROM production_orders WHERE order_code = $1`, [lot.lot_code])).rows[0];
  const r = await api(srv.base, admin.token, 'GET', `/api/production-orders/${po.id}/roll-availability`);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const own = r.body.data.lots.find((x) => x.lot_code === lot.lot_code);
  for (const k of ['lot_code', 'location', 'qty', 'created_at', 'is_own']) assert.ok(k in own, k);
  assert.equal(own.qty, 180);
  assert.deepEqual(own.rolls.map((x) => [x.roll_code, x.qty_remaining, x.status]), [[`${c}_1_001`, 100, 'Còn'], [`${c}_1_002`, 80, 'Còn']]);
  assert.equal(own.unknown_qty, 0);
});

test('NN-1: GET /inventory/rolls với tham số dạng mảng (?x[]=) → 400, không 500', async () => {
  const { lot } = await rollLot();
  const base = { product_id: lot.product_id, location_id: lot.location_id, spec_key: lot.spec_key, lot_code: lot.lot_code };
  for (const k of Object.keys(base)) {
    const qs = Object.entries(base).map(([kk, v]) => `${encodeURIComponent(kk === k ? `${kk}[]` : kk)}=${encodeURIComponent(v)}`).join('&');
    const r = await api(srv.base, admin.token, 'GET', `/api/inventory/rolls?${qs}`);
    assert.equal(r.status, 400, `${k}[] → ${r.status} ${JSON.stringify(r.body)}`);
  }
});
