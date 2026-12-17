// Tồn kho theo cuộn — cổng B 2026-11-17 câu 3: Khách trả hàng / Đảo phiếu xuất (DPX) trên lô có cuộn
// → cộng về ĐÚNG cuộn gốc đã bị trừ; phần không xác định được cuộn gốc → MỘT mã cuộn mới {LSX}_{1|2}_{xxx} (bộ đếm bền).
// Lô cũ không cuộn → như cũ (không tạo cuộn). Lô có cuộn nhưng không gắn LSX → phần đó để "Không rõ cuộn".
process.env.TEST_PGDATABASE = process.env.TEST_PGDATABASE || 'mes_test_rolls';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { prepareTestDb, startServer } = require('./helpers/db');
const { makeUser, api, uid } = require('./helpers/fixtures');
const { setupRollWorld, mkOrder, rollMap, lotQty, mkWarehouse } = require('./helpers/rolls');
const db = require('../src/core/db');
const { applyStock } = require('../src/core/lib/stock');
const rolls = require('../src/core/lib/rolls');

let srv, admin, w, customerId;
before(async () => {
  await prepareTestDb(); srv = await startServer(); admin = await makeUser({ isAdmin: true }); w = await setupRollWorld();
  const s = uid();
  customerId = (await db.query(`INSERT INTO customers (customer_code, name) VALUES ($1, $2) RETURNING id`, [`KR${s}`, `Khách trả ${s}`])).rows[0].id;
});
after(async () => { await srv?.close(); await db.pool.end(); });

/**
 * Lô mới (SP riêng) có cuộn: rollQtys = số từng cuộn, unknown = phần "Không rõ cuộn" (hàng cũ trong lô).
 * stage 'Cắt' → lô TP (mã _2_), 'Thổi' → lô BTP (mã _1_). withPo=false → lô không gắn LSX nào (mã cuộn tự đặt X_…).
 */
async function lotWithRolls({ stage = 'Cắt', rollQtys = [100], unknown = 0, withPo = true } = {}) {
  const s = uid();
  const type = stage === 'Cắt' ? 'Thành phẩm' : 'Bán thành phẩm';
  const prod = (await db.query(`INSERT INTO products (product_code, product_name, product_type, product_types, unit)
    VALUES ($1, 'SP trả hàng test', $2, $3::jsonb, 'KG') RETURNING id`, [`RR${s}`, type, JSON.stringify([type])])).rows[0].id;
  const po = withPo ? await mkOrder(w, { product: prod }) : null;
  const lot = { product_id: prod, location_id: stage === 'Cắt' ? w.tpLoc : w.btpLoc, spec_key: w.specKey, lot_code: po ? po.order_code : `KHONGLSX${s}` };
  const codes = [];
  const c = await db.pool.connect();
  try {
    await c.query('BEGIN');
    await applyStock(c, { ...lot, specs: w.specs, delta: rollQtys.reduce((a, b) => a + b, 0) + unknown, unit: 'kg', trx_type: 'Nhập', prod_order_id: po?.id });
    for (const [i, q] of rollQtys.entries()) {
      const code = po ? await rolls.allocRollCode(c, po.id, stage) : `${lot.lot_code}_2_00${i + 1}`;
      await rolls.addRoll(c, lot, { roll_code: code, stage: rolls.STAGE_NO[stage], qty: q, specs: w.specs });
      codes.push(code);
    }
    await c.query('COMMIT');
  } catch (e) { await c.query('ROLLBACK'); throw e; } finally { c.release(); }
  return { lot, po, codes };
}

async function deliver(lot, qty) {
  const r = await api(srv.base, admin.token, 'POST', '/api/deliveries',
    { customer_id: customerId, items: [{ product_id: lot.product_id, quantity: qty, unit: 'KG', unit_price: 1000, specs: w.specs }] });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const s = await api(srv.base, admin.token, 'POST', `/api/deliveries/${r.body.id}/ship`);
  assert.equal(s.status, 200, JSON.stringify(s.body));
  return r.body.id;
}
async function giveBack(noteId, qty, location_id = w.tpLoc) {
  const { lines } = (await api(srv.base, admin.token, 'GET', `/api/deliveries/${noteId}/returns`)).body;
  assert.equal(lines.length, 1);
  const r = await api(srv.base, admin.token, 'POST', `/api/deliveries/${noteId}/returns`, { items: [{ trx_id: lines[0].trx_id, quantity: qty, location_id }] });
  assert.equal(r.status, 201, JSON.stringify(r.body));
}
async function balanced(lot) {
  const l = await rolls.listRolls(db, lot);
  const sum = l.rolls.reduce((s, r) => s + r.qty_remaining, 0);
  assert.ok(sum <= (await lotQty(lot)) + 1e-6, `tổng cuộn ${sum} > lô`);
}

test('Câu 3: giao 25 từ _2_001 → khách trả 10 → _2_001 cộng lại 10', async () => {
  const { lot, codes: [c1] } = await lotWithRolls({ rollQtys: [100] });
  const note = await deliver(lot, 25);
  assert.deepEqual(await rollMap(lot), { [c1]: [75, 'Đang cắt dở'] });
  await giveBack(note, 10);
  assert.equal(await lotQty(lot), 85);
  assert.deepEqual(await rollMap(lot), { [c1]: [85, 'Đang cắt dở'] });
  await giveBack(note, 15);
  assert.deepEqual(await rollMap(lot), { [c1]: [100, 'Còn'] });
});

test('Câu 3: trả từng phần, vượt phần đã trừ từ cuộn → cuộn gốc tối đa phần đã trừ, phần dư mỗi lần MỘT mã mới', async () => {
  // Lô 120 = _2_001 (100) + 20 "Không rõ cuộn". Giao 30 → trừ 20 không rõ cuộn rồi 10 của _2_001.
  const { lot, po, codes: [c1] } = await lotWithRolls({ rollQtys: [100], unknown: 20 });
  const note = await deliver(lot, 30);
  assert.deepEqual(await rollMap(lot), { [c1]: [90, 'Đang cắt dở'] });
  await giveBack(note, 15); // 10 về _2_001, 5 không rõ gốc → mã mới _2_002
  const c = po.order_code;
  assert.deepEqual(await rollMap(lot), { [c1]: [100, 'Còn'], [`${c}_2_002`]: [5, 'Còn'] });
  await giveBack(note, 15); // _2_001 đã đủ → cả 15 sang mã mới _2_003
  assert.deepEqual(await rollMap(lot), { [c1]: [100, 'Còn'], [`${c}_2_002`]: [5, 'Còn'], [`${c}_2_003`]: [15, 'Còn'] });
  assert.equal(await lotQty(lot), 120);
  assert.equal((await rolls.listRolls(db, lot)).unknown_qty, 0);
  // Bộ đếm bền: dòng Cắt mới của LSX lấy số kế tiếp, không trùng mã đã cấp cho hàng trả
  const cc = await db.pool.connect();
  try { await cc.query('BEGIN'); assert.equal(await rolls.allocRollCode(cc, po.id, 'Cắt'), `${c}_2_004`); } finally { await cc.query('ROLLBACK'); cc.release(); }
});

test('Câu 3 + câu 2: lô cũ không cuộn → khách trả hàng không tạo cuộn', async () => {
  const { lot } = await lotWithRolls({ rollQtys: [], unknown: 60 });
  const note = await deliver(lot, 25);
  await giveBack(note, 10);
  assert.equal(await lotQty(lot), 45);
  assert.deepEqual(await rollMap(lot), {});
});

test('Câu 3: lô có cuộn nhưng không gắn LSX nào → phần không rõ cuộn giữ "Không rõ cuộn" (không tự chế mã)', async () => {
  const { lot, codes: [c1] } = await lotWithRolls({ rollQtys: [50], unknown: 20, withPo: false });
  const note = await deliver(lot, 20); // chỉ trừ phần không rõ cuộn
  assert.deepEqual(await rollMap(lot), { [c1]: [50, 'Còn'] });
  await giveBack(note, 20);
  assert.deepEqual(await rollMap(lot), { [c1]: [50, 'Còn'] });
  assert.equal((await rolls.listRolls(db, lot)).unknown_qty, 20);
});

test('Câu 3: trả về vị trí khác → cuộn gốc (cùng mã) sang vị trí đó; tổng cuộn ≤ lô ở cả 2 nơi', async () => {
  const { lot, codes: [c1] } = await lotWithRolls({ rollQtys: [100] });
  const note = await deliver(lot, 25);
  const tp2 = await mkWarehouse('TP');
  await giveBack(note, 10, tp2);
  const dst = { ...lot, location_id: tp2 };
  assert.deepEqual(await rollMap(dst), { [c1]: [10, 'Còn'] });
  assert.equal(await lotQty(dst), 10);
  const src = (await rolls.listRolls(db, lot)).rolls[0];
  assert.deepEqual([src.qty_initial, src.qty_remaining], [100, 75]); // cuộn ở vị trí cũ giữ nguyên (không khóa chéo lô)
  await balanced(lot); await balanced(dst);
});

test('Câu 3: Đảo phiếu xuất (DPX) lô BTP có cuộn → cộng về đúng cuộn gốc; phần không rõ gốc → MỘT mã _1_ mới', async () => {
  // Lô 200 = _1_001 (100) + _1_002 (80) + 20 không rõ cuộn. Phiếu xuất 130 → 20 không rõ + 100 của 001 + 10 của 002.
  const { lot, po, codes: [c1, c2] } = await lotWithRolls({ stage: 'Thổi', rollQtys: [100, 80], unknown: 20 });
  const slip = await api(srv.base, admin.token, 'POST', '/api/outbound-slips', { purpose: 'Khác', location_id: lot.location_id,
    lines: [{ product_id: lot.product_id, quantity: 130, unit: 'KG', lot_code: lot.lot_code, spec_key: lot.spec_key }] });
  assert.equal(slip.status, 200, JSON.stringify(slip.body));
  const cf = await api(srv.base, admin.token, 'POST', `/api/outbound-slips/${slip.body.slip_id}/confirm`);
  assert.equal(cf.status, 200, JSON.stringify(cf.body));
  assert.deepEqual(await rollMap(lot), { [c1]: [0, 'Hết'], [c2]: [70, 'Đang cắt dở'] });
  const rv = await api(srv.base, admin.token, 'POST', '/api/outbound-slips/reverse', { slip_code: slip.body.slip_code });
  assert.equal(rv.status, 200, JSON.stringify(rv.body));
  assert.equal(await lotQty(lot), 200);
  assert.deepEqual(await rollMap(lot), { [c1]: [100, 'Còn'], [c2]: [80, 'Còn'], [`${po.order_code}_1_003`]: [20, 'Còn'] });
});

// ── Review vòng 2: trả về vị trí ĐÃ CÓ cuộn gốc (cuộn đến đó bằng chuyển kho) → cộng vào cuộn gốc, không cấp mã mới ─────────
const transferLot = (lot, qty, to) => api(srv.base, admin.token, 'POST', '/api/inventory/transfer', {
  product_id: lot.product_id, from_location_id: lot.location_id, to_location_id: to, quantity: qty, unit: 'KG',
  lot_code: lot.lot_code, spec_key: lot.spec_key });
async function backMoves(lot) { // sổ cuộn: các dòng cộng (hàng trả) ở lô nhận
  return (await db.query(`SELECT roll_code, qty::float8 AS qty, source_move_id FROM inventory_roll_moves
    WHERE product_id = $1 AND location_id = $2 AND spec_key = $3 AND lot_code = $4 AND qty > 0 ORDER BY id`,
    [lot.product_id, lot.location_id, lot.spec_key, lot.lot_code])).rows;
}

test('Vòng 2: giao 40 ở A, chuyển 60 sang B, khách trả 40 về B → cộng vào C1 ở B (mã gốc), không mã mới', async () => {
  const { lot, codes: [c1] } = await lotWithRolls({ rollQtys: [100] });
  const note = await deliver(lot, 40);
  const tp2 = await mkWarehouse('TP');
  const t = await transferLot(lot, 60, tp2);
  assert.equal(t.status, 201, JSON.stringify(t.body));
  const dst = { ...lot, location_id: tp2 };
  assert.deepEqual(await rollMap(dst), { [c1]: [60, 'Còn'] });
  await giveBack(note, 40, tp2);
  assert.equal(await lotQty(dst), 100);
  assert.deepEqual(await rollMap(dst), { [c1]: [100, 'Còn'] });
  const moves = await backMoves(dst);
  assert.equal(moves.reduce((s, m) => s + m.qty, 0), 40);
  assert.ok(moves.every((m) => m.roll_code === c1 && m.source_move_id), JSON.stringify(moves));
  assert.equal((await rolls.listRolls(db, dst)).unknown_qty, 0);
  await balanced(lot); await balanced(dst);
});

test('Vòng 2: C1 ở B còn trống 5 → trả 40: 5 lấp chỗ trống, 35 cộng vào C1 ở B, không mã mới', async () => {
  const { lot, codes: [c1] } = await lotWithRolls({ rollQtys: [100] });
  const note = await deliver(lot, 40);
  const tp2 = await mkWarehouse('TP');
  assert.equal((await transferLot(lot, 60, tp2)).status, 201);
  const dst = { ...lot, location_id: tp2 };
  await deliver(dst, 5); // C1@B 55/60 (còn trống 5)
  assert.deepEqual(await rollMap(dst), { [c1]: [55, 'Đang cắt dở'] });
  await giveBack(note, 40, tp2);
  assert.equal(await lotQty(dst), 95);
  assert.deepEqual(await rollMap(dst), { [c1]: [95, 'Còn'] });
  const moves = await backMoves(dst);
  assert.equal(moves.reduce((s, m) => s + m.qty, 0), 40);
  assert.ok(moves.every((m) => m.roll_code === c1), JSON.stringify(moves));
  await balanced(dst);
});
