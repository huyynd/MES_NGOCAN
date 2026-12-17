// S1-16 — Luồng giao hàng (2026-12-02). CHỈ KHÓA HÀNH VI HIỆN TẠI, không đổi code.
// Phủ: Bản nháp → Giao hàng (trừ kho, sinh phiếu xuất, đổi trạng thái đơn) → khách trả hàng
// một phần (nhập lại kho, trừ công nợ) → xóa phiếu; chặn giao khi thiếu tồn, khi đơn đã đóng,
// khi khách vượt hạn mức nợ, và chặn giao/trả hai lần.
// Nguồn: src/modules/sales/deliveryController.js (create, ship, createReturn, remove).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { prepareTestDb, startServer } = require('./helpers/db');
const { makeUser, api, uid } = require('./helpers/fixtures');
const { makeSalesFixture } = require('./helpers/deliveries');
const { mkWarehouse } = require('./helpers/rolls');
const db = require('../src/core/db');

const ALLOW = 'ALLOW';
const EMPTY_SPEC = '||||';          // buildSpecKey({}) — dòng phiếu không thông số
const DEBT_KEY = 'debt_limit_amount';

let srv, user, tpLoc;
const fixtures = [];                 // mọi fixture đã tạo, để dọn theo đúng thứ tự khóa ngoại

before(async () => {
  await prepareTestDb();
  srv = await startServer();
  user = await makeUser({
    permissions: {
      // view_amounts: cần để GET phiếu trả về total_amount (money.js strip nếu thiếu)
      deliveries: { view: ALLOW, create: ALLOW, edit: ALLOW, approve: ALLOW, delete: ALLOW, view_amounts: ALLOW },
    },
  });
  tpLoc = await mkWarehouse('TP');   // kho Thành phẩm — nơi giao hàng lấy hàng ra
});

after(async () => {
  // Dọn dấu vết tồn kho / phiếu xuất / phiếu trả trước, rồi mới xóa SP + khách của fixture
  const pids = fixtures.map((f) => f.productId);
  const nids = fixtures.flatMap((f) => f.noteIds);
  if (nids.length) {
    await db.query(`DELETE FROM delivery_return_items WHERE return_id IN (SELECT id FROM delivery_returns WHERE delivery_note_id = ANY($1::uuid[]))`, [nids]);
    await db.query(`DELETE FROM delivery_returns WHERE delivery_note_id = ANY($1::uuid[])`, [nids]);
    await db.query(`DELETE FROM outbound_slip_lines WHERE slip_id IN (SELECT id FROM outbound_slips WHERE delivery_note_id = ANY($1::uuid[]))`, [nids]);
    await db.query(`DELETE FROM outbound_slips WHERE delivery_note_id = ANY($1::uuid[])`, [nids]);
  }
  if (pids.length) {
    await db.query(`DELETE FROM inventory_transactions WHERE product_id = ANY($1::uuid[])`, [pids]);
    await db.query(`DELETE FROM inventory_stock WHERE product_id = ANY($1::uuid[])`, [pids]);
  }
  for (const f of fixtures) await f.cleanup();
  await db.query(`DELETE FROM app_settings WHERE key = $1`, [DEBT_KEY]);
  await srv?.close();
  await db.pool.end();
});

/** Fixture bán hàng + 1 lô tồn ở kho TP. Trả thêm { lot, stock() }. */
async function world(stockQty) {
  const fx = await makeSalesFixture();
  fixtures.push(fx);
  const lot = `LOT-${uid()}`;
  await db.query(
    `INSERT INTO inventory_stock (product_id, location_id, quantity, unit, specs, spec_key, lot_code, created_at)
     VALUES ($1,$2,$3,'KG','{}'::jsonb,$4,$5, now())`,
    [fx.productId, tpLoc, stockQty, EMPTY_SPEC, lot]);
  fx.lot = lot;
  fx.stock = async () => Number((await db.query(
    `SELECT COALESCE(SUM(quantity),0) AS q FROM inventory_stock WHERE product_id = $1`, [fx.productId])).rows[0].q);
  return fx;
}

const call = (method, path, body) => api(srv.base, user.token, method, path, body);
async function createNote(fx, items) {
  const r = await call('POST', '/api/deliveries', { customer_id: fx.customerId, items });
  if (r.body?.id) fx.noteIds.push(r.body.id);
  return r;
}
const getNote = async (id) => (await call('GET', `/api/deliveries/${id}`)).body;
const orderStatus = async (id) => (await db.query(`SELECT status FROM sales_orders WHERE id = $1`, [id])).rows[0].status;
const setDebtLimit = (v) => db.query(
  `INSERT INTO app_settings (key, value) VALUES ($1, to_jsonb($2::numeric))
   ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [DEBT_KEY, v]);

// ── 1. Luồng chính: Bản nháp → Giao hàng ─────────────────────────────────────

test('phiếu mới luôn là "Bản nháp" dù gửi status khác, và chưa trừ kho', async () => {
  const fx = await world(100);
  const r = await call('POST', '/api/deliveries',
    { customer_id: fx.customerId, status: 'Giao hàng', items: [fx.line(0)] });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  fx.noteIds.push(r.body.id);
  assert.equal(r.body.status, 'Bản nháp');
  assert.equal(await fx.stock(), 100);
});

test('Giao hàng: trừ kho FIFO, sinh phiếu xuất "Giao hàng cho khách", đơn → "Chuyển hàng 1 phần"', async () => {
  const fx = await world(100);
  const c = await createNote(fx, [fx.line(0), fx.line(1)]);   // 10 + 10 KG, 1.000 đ/KG
  assert.equal(c.status, 201, JSON.stringify(c.body));
  assert.equal(Number(c.body.total_amount), 20000);

  const s = await call('POST', `/api/deliveries/${c.body.id}/ship`);
  assert.equal(s.status, 200, JSON.stringify(s.body));
  assert.match(s.body.slip_code, /^PXK/);

  assert.equal(await fx.stock(), 80, 'phải trừ đúng 20 KG');
  assert.equal((await getNote(c.body.id)).status, 'Giao hàng');
  assert.equal(await orderStatus(fx.orderId), 'Chuyển hàng 1 phần');

  const slip = (await db.query(
    `SELECT purpose, status, delivery_note_id FROM outbound_slips WHERE slip_code = $1`, [s.body.slip_code])).rows[0];
  assert.equal(slip.purpose, 'Giao hàng cho khách');
  assert.equal(slip.status, 'Đã xuất');
  assert.equal(slip.delivery_note_id, c.body.id);

  const out = Number((await db.query(
    `SELECT COALESCE(SUM(quantity),0) AS q FROM inventory_transactions WHERE ref_code = $1 AND trx_type = 'Xuất'`,
    [s.body.slip_code])).rows[0].q);
  assert.equal(out, 20, 'mỗi phần đã trừ phải có 1 dòng sổ kho');
});

test('giao hàng lần 2 trên cùng phiếu → 400, không trừ kho thêm', async () => {
  const fx = await world(100);
  const c = await createNote(fx, [fx.line(0)]);
  assert.equal((await call('POST', `/api/deliveries/${c.body.id}/ship`)).status, 200);
  assert.equal(await fx.stock(), 90);

  const again = await call('POST', `/api/deliveries/${c.body.id}/ship`);
  assert.equal(again.status, 400, JSON.stringify(again.body));
  assert.match(again.body.message, /chỉ giao hàng được từ "Bản nháp"/);
  assert.equal(await fx.stock(), 90);
});

test('giao hết số đặt của mọi dòng → đơn "Hoàn thành"', async () => {
  const fx = await world(300);
  const c = await createNote(fx, [fx.line(0, { quantity: 100 }), fx.line(1, { quantity: 100 })]);
  assert.equal((await call('POST', `/api/deliveries/${c.body.id}/ship`)).status, 200);
  assert.equal(await fx.stock(), 100);
  assert.equal(await orderStatus(fx.orderId), 'Hoàn thành');
});

test('thiếu tồn khả dụng → 400 kèm chi tiết thiếu, phiếu vẫn "Bản nháp", kho không đổi', async () => {
  const fx = await world(5);
  const c = await createNote(fx, [fx.line(0)]);               // cần 10, chỉ có 5
  const s = await call('POST', `/api/deliveries/${c.body.id}/ship`);
  assert.equal(s.status, 400, JSON.stringify(s.body));
  assert.match(s.body.message, /Không đủ số lượng khả dụng/);
  assert.equal(s.body.shortages.length, 1);
  assert.equal(Number(s.body.shortages[0].lack), 5);
  assert.equal(await fx.stock(), 5);
  assert.equal((await getNote(c.body.id)).status, 'Bản nháp');
});

// ── 2. Đơn đã đóng thì chặn giao thêm (R6) ───────────────────────────────────

test('đơn đã đóng thủ công → lập phiếu giao 400 ORDER_CLOSED; mở lại thì lập được', async () => {
  const fx = await world(100);
  await db.query(`UPDATE sales_orders SET close_reason = 'khac', closed_at = now() WHERE id = $1`, [fx.orderId]);
  const blocked = await createNote(fx, [fx.line(0)]);
  assert.equal(blocked.status, 400, JSON.stringify(blocked.body));
  assert.equal(blocked.body.code, 'ORDER_CLOSED');
  assert.match(blocked.body.message, /đã đóng/);

  await db.query(`UPDATE sales_orders SET close_reason = NULL, closed_at = NULL WHERE id = $1`, [fx.orderId]);
  const ok = await createNote(fx, [fx.line(0)]);
  assert.equal(ok.status, 201, JSON.stringify(ok.body));
});

test('sửa phiếu nháp sang dòng của đơn đã đóng → 400 ORDER_CLOSED', async () => {
  const fx = await world(100);
  const c = await createNote(fx, [fx.line(0)]);
  await db.query(`UPDATE sales_orders SET close_reason = 'khac', closed_at = now() WHERE id = $1`, [fx.orderId]);
  const u = await call('PUT', `/api/deliveries/${c.body.id}`, { items: [fx.line(0, { quantity: 20 })] });
  assert.equal(u.status, 400, JSON.stringify(u.body));
  assert.equal(u.body.code, 'ORDER_CLOSED');
});

// ── 3. Hạn mức nợ ────────────────────────────────────────────────────────────

test('vượt hạn mức nợ: ship → 400 DEBT_LIMIT (chưa trừ kho); khách đang nợ vượt → create cũng 400', async () => {
  const fx = await world(100);
  const shipped = await createNote(fx, [fx.line(0)]);         // 10.000 đ
  assert.equal((await call('POST', `/api/deliveries/${shipped.body.id}/ship`)).status, 200);
  const draft = await createNote(fx, [fx.line(1)]);
  try {
    await setDebtLimit(1);                                     // hạn mức 1 đ → mọi phiếu đều vượt
    const s = await call('POST', `/api/deliveries/${draft.body.id}/ship`);
    assert.equal(s.status, 400, JSON.stringify(s.body));
    assert.equal(s.body.code, 'DEBT_LIMIT');
    assert.equal(await fx.stock(), 90, 'bị chặn thì không được trừ kho');
    assert.equal((await getNote(draft.body.id)).status, 'Bản nháp');

    const c = await createNote(fx, [fx.line(0)]);              // khách đang nợ 10.000 > hạn mức
    assert.equal(c.status, 400, JSON.stringify(c.body));
    assert.equal(c.body.code, 'DEBT_LIMIT');
  } finally {
    await setDebtLimit(300000000);
  }
  assert.equal((await call('POST', `/api/deliveries/${draft.body.id}/ship`)).status, 200,
    'trả hạn mức về mức thường thì giao được');
});

// ── 4. Khách trả hàng ────────────────────────────────────────────────────────

test('trả hàng một phần: nhập lại đúng lô, trừ công nợ, ghi returned_qty, đơn rời "Hoàn thành"', async () => {
  const fx = await world(200);
  const c = await createNote(fx, [fx.line(0, { quantity: 100 }), fx.line(1, { quantity: 100 })]);
  assert.equal((await call('POST', `/api/deliveries/${c.body.id}/ship`)).status, 200);
  assert.equal(await orderStatus(fx.orderId), 'Hoàn thành');
  assert.equal(await fx.stock(), 0);

  const able = await call('GET', `/api/deliveries/${c.body.id}/returns`);
  assert.equal(able.status, 200, JSON.stringify(able.body));
  assert.ok(able.body.lines.length >= 1);
  const src = able.body.lines[0];
  assert.equal(Number(src.returned_qty), 0);

  const r = await call('POST', `/api/deliveries/${c.body.id}/returns`,
    { items: [{ trx_id: src.trx_id, quantity: 40, location_id: tpLoc }] });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.match(r.body.return_code, /^TH/);

  assert.equal(await fx.stock(), 40, 'hàng trả phải nhập lại kho');
  const d = await getNote(c.body.id);
  assert.equal(Number(d.returned_amount), 40000);
  assert.equal(Number(d.total_amount), 160000, 'tổng tiền phiếu giảm bằng giá trị hàng trả');
  assert.equal(d.items.reduce((a, x) => a + Number(x.returned_qty), 0), 40);
  assert.equal(await orderStatus(fx.orderId), 'Chuyển hàng 1 phần', 'trả hàng thì đơn không còn "Hoàn thành"');

  const back = Number((await db.query(
    `SELECT COALESCE(SUM(quantity),0) AS q FROM inventory_transactions WHERE ref_code = $1 AND trx_type = 'Nhập'`,
    [r.body.return_code])).rows[0].q);
  assert.equal(back, 40);

  // Trả quá phần còn lại của chính dòng đó → 400, kho không đổi
  const over = await call('POST', `/api/deliveries/${c.body.id}/returns`,
    { items: [{ trx_id: src.trx_id, quantity: Number(src.shipped_qty) - 40 + 1, location_id: tpLoc }] });
  assert.equal(over.status, 400, JSON.stringify(over.body));
  assert.match(over.body.message, /chỉ còn trả được/);
  assert.equal(await fx.stock(), 40);
});

test('trả hàng khi phiếu còn "Bản nháp" → 400', async () => {
  const fx = await world(100);
  const c = await createNote(fx, [fx.line(0)]);
  const r = await call('POST', `/api/deliveries/${c.body.id}/returns`,
    { items: [{ trx_id: c.body.id, quantity: 1, location_id: tpLoc }] });
  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.match(r.body.message, /chỉ trả hàng được với phiếu đã giao/);
});

test('phiếu trả thiếu số lượng hoặc thiếu vị trí nhận → 400', async () => {
  const fx = await world(100);
  const c = await createNote(fx, [fx.line(0)]);
  assert.equal((await call('POST', `/api/deliveries/${c.body.id}/ship`)).status, 200);
  const src = (await call('GET', `/api/deliveries/${c.body.id}/returns`)).body.lines[0];

  const empty = await call('POST', `/api/deliveries/${c.body.id}/returns`, { items: [] });
  assert.equal(empty.status, 400);
  const noLoc = await call('POST', `/api/deliveries/${c.body.id}/returns`,
    { items: [{ trx_id: src.trx_id, quantity: 1 }] });
  assert.equal(noLoc.status, 400);
  assert.match(noLoc.body.message, /kho \/ vị trí nhận hàng/);
  assert.equal(await fx.stock(), 90, 'các lỗi trên không được đụng tới kho');
});

test('dòng trả không thuộc phiếu này → 400', async () => {
  const fx = await world(100);
  const c = await createNote(fx, [fx.line(0)]);
  assert.equal((await call('POST', `/api/deliveries/${c.body.id}/ship`)).status, 200);
  const other = await world(100);
  const oc = await createNote(other, [other.line(0)]);
  assert.equal((await call('POST', `/api/deliveries/${oc.body.id}/ship`)).status, 200);
  const foreign = (await call('GET', `/api/deliveries/${oc.body.id}/returns`)).body.lines[0];

  const r = await call('POST', `/api/deliveries/${c.body.id}/returns`,
    { items: [{ trx_id: foreign.trx_id, quantity: 1, location_id: tpLoc }] });
  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.match(r.body.message, /không thuộc phiếu giao này/);
  assert.equal(await other.stock(), 90);
});

// ── 5. Xóa phiếu ─────────────────────────────────────────────────────────────

test('xóa: phiếu đã giao → 400; phiếu "Bản nháp" → xóa được', async () => {
  const fx = await world(100);
  const shipped = await createNote(fx, [fx.line(0)]);
  assert.equal((await call('POST', `/api/deliveries/${shipped.body.id}/ship`)).status, 200);
  const no = await call('DELETE', `/api/deliveries/${shipped.body.id}`);
  assert.equal(no.status, 400, JSON.stringify(no.body));
  assert.equal((await getNote(shipped.body.id)).status, 'Giao hàng');
  assert.equal(await fx.stock(), 90, 'xóa bị chặn thì kho không đổi');

  const draft = await createNote(fx, [fx.line(1)]);
  const ok = await call('DELETE', `/api/deliveries/${draft.body.id}`);
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal((await call('GET', `/api/deliveries/${draft.body.id}`)).status, 404);
});
