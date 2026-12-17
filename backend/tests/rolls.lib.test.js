// Tồn kho theo cuộn — hàm dùng chung rolls.js + nối vào applyStock (T2–T4).
// Mỗi test chạy trong BEGIN … ROLLBACK, không để lại dữ liệu.
process.env.TEST_PGDATABASE = process.env.TEST_PGDATABASE || 'mes_test_rolls';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { prepareTestDb } = require('./helpers/db');
const db = require('../src/core/db');
const rolls = require('../src/core/lib/rolls');
const { applyStock, StockShortageError } = require('../src/core/lib/stock');

before(async () => { await prepareTestDb(); });
after(async () => { await db.pool.end(); });

let seq = 0;
async function inTx(fn) {
  const c = await db.pool.connect();
  try { await c.query('BEGIN'); await fn(c); } finally { await c.query('ROLLBACK'); c.release(); }
}
async function mkProduct(c) {
  return (await c.query(`INSERT INTO products (product_code, product_name, product_type, unit) VALUES ($1, 'Cuộn test', 'Bán thành phẩm', 'KG') RETURNING id`,
    [`RL${Date.now()}${seq++}`])).rows[0].id;
}
async function mkOrder(c, product, code) {
  return (await c.query(`INSERT INTO production_orders (order_code, product_id, quantity, unit) VALUES ($1, $2, 500, 'KG') RETURNING id, order_code`,
    [code || `RLSX${Date.now()}${seq++}`, product])).rows[0];
}
const lotOf = (product, lot) => ({ product_id: product, location_id: null, spec_key: '||||', lot_code: lot });
const stockIn = (c, lot, q) => applyStock(c, { ...lot, delta: q, unit: 'kg', trx_type: 'Nhập' });
const stockOut = (c, lot, q, extra = {}) => applyStock(c, { ...lot, delta: -q, unit: 'kg', trx_type: 'Xuất', ...extra });
const remaining = async (c, lot) => Object.fromEntries((await rolls.listRolls(c, lot)).rolls.map((r) => [r.roll_code, [Number(r.qty_remaining), r.status]]));
const lotQty = async (c, lot) => Number((await c.query(
  `SELECT quantity FROM inventory_stock WHERE product_id = $1 AND location_id IS NULL AND spec_key = $2 AND lot_code = $3`,
  [lot.product_id, lot.spec_key, lot.lot_code])).rows[0]?.quantity ?? 0);

test('T2/TC1: mã cuộn đếm riêng theo LSX + công đoạn, pad 3', () => inTx(async (c) => {
  const p = await mkProduct(c);
  const a = await mkOrder(c, p), b = await mkOrder(c, p);
  assert.equal(await rolls.allocRollCode(c, a.id, 'Thổi'), `${a.order_code}_1_001`);
  assert.equal(await rolls.allocRollCode(c, a.id, 'Thổi'), `${a.order_code}_1_002`);
  assert.equal(await rolls.allocRollCode(c, a.id, 'Cắt'), `${a.order_code}_2_001`);
  assert.equal(await rolls.allocRollCode(c, b.id, 'Thổi'), `${b.order_code}_1_001`);
}));

test('T2: công đoạn lạ → lỗi', () => inTx(async (c) => {
  const a = await mkOrder(c, await mkProduct(c));
  await assert.rejects(rolls.allocRollCode(c, a.id, 'Bao bì'));
}));

test('T3/TC5: cuộn 100 + 80, xuất 130 → 001 Hết, 002 Đang cắt dở 50, lô 50', () => inTx(async (c) => {
  const lot = lotOf(await mkProduct(c), 'L5');
  await stockIn(c, lot, 180);
  await rolls.addRoll(c, lot, { roll_code: 'L5_1_001', stage: 1, qty: 100 });
  await rolls.addRoll(c, lot, { roll_code: 'L5_1_002', stage: 1, qty: 80 });
  const used = [];
  await stockOut(c, lot, 130, { rolls_used: used });
  assert.deepEqual(await remaining(c, lot), { L5_1_001: [0, 'Hết'], L5_1_002: [50, 'Đang cắt dở'] });
  assert.equal(await lotQty(c, lot), 50);
  assert.deepEqual(used, [{ roll_code: 'L5_1_001', qty: 100 }, { roll_code: 'L5_1_002', qty: 30 }]);
}));

test('T3/Q1: lô lẫn hàng cũ không cuộn → trừ "Không rõ cuộn" trước', () => inTx(async (c) => {
  const lot = lotOf(await mkProduct(c), 'LQ1');
  await stockIn(c, lot, 150); // 50 hàng cũ + 100 cuộn mới
  await rolls.addRoll(c, lot, { roll_code: 'LQ1_1_001', stage: 1, qty: 100 });
  assert.equal((await rolls.listRolls(c, lot)).unknown_qty, 50);
  await stockOut(c, lot, 70);
  assert.deepEqual(await remaining(c, lot), { LQ1_1_001: [80, 'Đang cắt dở'] });
  assert.equal((await rolls.listRolls(c, lot)).unknown_qty, 0);
}));

test('T3/TC8: cuộn ghi thiếu so với lô (dữ liệu xấu) → không âm', () => inTx(async (c) => {
  const lot = lotOf(await mkProduct(c), 'L8');
  await stockIn(c, lot, 40);
  await rolls.addRoll(c, lot, { roll_code: 'L8_1_001', stage: 1, qty: 60 }); // cuộn nhiều hơn lô
  await stockOut(c, lot, 40);
  assert.deepEqual(await remaining(c, lot), { L8_1_001: [0, 'Hết'] });
}));

test('T3/QT4: lô không có cuộn → trừ lô như cũ, không tạo cuộn', () => inTx(async (c) => {
  const lot = lotOf(await mkProduct(c), 'LOLD');
  await stockIn(c, lot, 100);
  await stockOut(c, lot, 30);
  assert.equal(await lotQty(c, lot), 70);
  assert.equal((await rolls.listRolls(c, lot)).rolls.length, 0);
}));

test('T3: restoreRolls hoàn đúng cuộn đã trừ', () => inTx(async (c) => {
  const lot = lotOf(await mkProduct(c), 'LR');
  await stockIn(c, lot, 180);
  await rolls.addRoll(c, lot, { roll_code: 'LR_1_001', stage: 1, qty: 100 });
  await rolls.addRoll(c, lot, { roll_code: 'LR_1_002', stage: 1, qty: 80 });
  const used = [];
  await stockOut(c, lot, 130, { rolls_used: used });
  await stockIn(c, lot, 130);
  await rolls.restoreRolls(c, lot, used);
  assert.deepEqual(await remaining(c, lot), { LR_1_001: [100, 'Còn'], LR_1_002: [80, 'Còn'] });
}));

test('T3: thứ tự cuộn theo số, kể cả > 999', () => inTx(async (c) => {
  const lot = lotOf(await mkProduct(c), 'LN');
  await stockIn(c, lot, 20);
  await rolls.addRoll(c, lot, { roll_code: 'LN_1_1000', stage: 1, qty: 10 });
  await rolls.addRoll(c, lot, { roll_code: 'LN_1_999', stage: 1, qty: 10 });
  await stockOut(c, lot, 10);
  assert.deepEqual(await remaining(c, lot), { LN_1_999: [0, 'Hết'], LN_1_1000: [10, 'Còn'] });
}));

test('T4: thiếu tồn vẫn ném StockShortageError, cuộn không đổi', () => inTx(async (c) => {
  const lot = lotOf(await mkProduct(c), 'LS');
  await stockIn(c, lot, 50);
  await rolls.addRoll(c, lot, { roll_code: 'LS_1_001', stage: 1, qty: 50 });
  await assert.rejects(stockOut(c, lot, 60), StockShortageError);
  assert.deepEqual(await remaining(c, lot), { LS_1_001: [50, 'Còn'] });
}));

test('T4: nhiều lần trừ / nhập → tổng cuộn + không rõ cuộn = số lô', () => inTx(async (c) => {
  const lot = lotOf(await mkProduct(c), 'LT');
  await stockIn(c, lot, 300);
  for (const [k, q] of [['001', 100], ['002', 120], ['003', 80]]) await rolls.addRoll(c, lot, { roll_code: `LT_1_${k}`, stage: 1, qty: q });
  for (const q of [-35, 20, -90.5, -44.25, 10, -60]) await applyStock(c, { ...lot, delta: q, unit: 'kg', trx_type: 'Điều chỉnh' });
  const l = await rolls.listRolls(c, lot);
  const sum = l.rolls.reduce((s, r) => s + Number(r.qty_remaining), 0);
  assert.equal(Math.round((sum + l.unknown_qty) * 100) / 100, await lotQty(c, lot));
  assert.ok(l.unknown_qty >= 0);
}));
