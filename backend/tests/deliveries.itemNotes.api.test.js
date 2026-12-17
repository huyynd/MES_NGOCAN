// Phiếu xuất kho (2026-11-09): PUT /deliveries/:id/item-notes — sửa riêng ghi chú dòng sau khi giao.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const { prepareTestDb, startServer } = require('./helpers/db');
const { makeUser, api } = require('./helpers/fixtures');
const { makeSalesFixture } = require('./helpers/deliveries');
const db = require('../src/core/db');

const ALLOW = 'ALLOW';
let srv, maker, editor, viewer, fx;

before(async () => {
  await prepareTestDb();
  srv = await startServer();
  maker = await makeUser({ permissions: { deliveries: { view: ALLOW, create: ALLOW, edit: ALLOW } } });
  editor = await makeUser({ permissions: { deliveries: { view: ALLOW, edit: ALLOW } } });
  viewer = await makeUser({ permissions: { deliveries: { view: ALLOW } } });
  fx = await makeSalesFixture();
});
after(async () => { await fx?.cleanup(); await srv?.close(); await db.pool.end(); });

/** Tạo phiếu 2 dòng rồi đặt thẳng trạng thái (dữ liệu test; giao thật cần tồn kho). */
async function makeNote(status) {
  const r = await api(srv.base, maker.token, 'POST', '/api/deliveries',
    { customer_id: fx.customerId, items: [fx.line(0, { note: 'Cũ' }), fx.line(1)] });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  fx.noteIds.push(r.body.id);
  if (status) await db.query(`UPDATE delivery_notes SET status = $1 WHERE id = $2`, [status, r.body.id]);
  return r.body.id;
}
const snapshot = async (id) => ({
  head: (await db.query(`SELECT status, total_amount, paid_amount, delivery_date FROM delivery_notes WHERE id = $1`, [id])).rows[0],
  items: (await db.query(
    `SELECT id, quantity, actual_quantity, unit_price, amount, note FROM delivery_note_items WHERE delivery_note_id = $1 ORDER BY line_no`, [id])).rows,
});
const putNotes = (who, id, body) => api(srv.base, who.token, 'PUT', `/api/deliveries/${id}/item-notes`, body);

test('TC12: vai trò chỉ xem → 403', async () => {
  const id = await makeNote('Giao hàng');
  const { items } = await snapshot(id);
  const r = await putNotes(viewer, id, { notes: [{ id: items[0].id, note: 'Mới' }] });
  assert.equal(r.status, 403);
  assert.equal((await snapshot(id)).items[0].note, 'Cũ');
});

test('TC12/QT5: vai trò xem+sửa (không admin) → 200; chỉ đổi ghi chú, không đổi SL/giá/tiền/trạng thái', async () => {
  const id = await makeNote('Đã thanh toán');
  const before = await snapshot(id);
  const r = await putNotes(editor, id, { notes: [{ id: before.items[0].id, note: '  Giao cổng sau  ' }, { id: before.items[1].id, note: 'Dòng 2' }] });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const after = await snapshot(id);
  assert.deepEqual(after.head, before.head);
  assert.equal(after.items[0].note, 'Giao cổng sau');
  assert.equal(after.items[1].note, 'Dòng 2');
  for (let k = 0; k < 2; k++) {
    const { note: _a, ...a } = after.items[k]; const { note: _b, ...b } = before.items[k];
    assert.deepEqual(a, b);
  }
  const g = await api(srv.base, editor.token, 'GET', `/api/deliveries/${id}`);
  assert.equal(g.body.items[0].note, 'Giao cổng sau');
  // note rỗng → xóa
  assert.equal((await putNotes(editor, id, { notes: [{ id: before.items[1].id, note: ' ' }] })).status, 200);
  assert.equal((await snapshot(id)).items[1].note, null);
});

test('TC11: phiếu đã giao — PUT kèm items vẫn 400', async () => {
  const id = await makeNote('Giao hàng');
  const r = await api(srv.base, editor.token, 'PUT', `/api/deliveries/${id}`, { items: [fx.line(0, { quantity: 1 })] });
  assert.equal(r.status, 400);
});

test('id dòng của phiếu khác → 400, không ghi gì', async () => {
  const a = await makeNote('Giao hàng');
  const b = await makeNote('Giao hàng');
  const ia = (await snapshot(a)).items, ib = (await snapshot(b)).items;
  const r = await putNotes(editor, a, { notes: [{ id: ia[1].id, note: 'OK' }, { id: ib[0].id, note: 'Lạ' }] });
  assert.equal(r.status, 400);
  assert.equal((await snapshot(a)).items[1].note, null);
  assert.equal((await snapshot(b)).items[0].note, 'Cũ');
});

test('phiếu Đã hủy → 400', async () => {
  const id = await makeNote('Đã hủy');
  const { items } = await snapshot(id);
  const r = await putNotes(editor, id, { notes: [{ id: items[0].id, note: 'Mới' }] });
  assert.equal(r.status, 400);
  assert.equal((await snapshot(id)).items[0].note, 'Cũ');
});

test('201 ký tự → 400; 200 ký tự → 200', async () => {
  const id = await makeNote('Giao hàng');
  const { items } = await snapshot(id);
  const bad = await putNotes(editor, id, { notes: [{ id: items[0].id, note: 'ệ'.repeat(201) }] });
  assert.equal(bad.status, 400);
  assert.match(bad.body.message, /201/);
  assert.equal((await putNotes(editor, id, { notes: [{ id: items[0].id, note: 'ệ'.repeat(200) }] })).status, 200);
});

test('đầu vào sai → 400/404, không 500', async () => {
  const id = await makeNote('Giao hàng');
  assert.equal((await putNotes(editor, id, {})).status, 400);
  assert.equal((await putNotes(editor, id, { notes: 'x' })).status, 400);
  assert.equal((await putNotes(editor, id, { notes: [{ id: 'abc', note: 'x' }] })).status, 400);
  // Mã phiếu sai định dạng: router.param chặn trước → 404 (như các route :id khác)
  assert.equal((await putNotes(editor, 'khong-phai-uuid', { notes: [] })).status, 404);
  assert.equal((await putNotes(editor, crypto.randomUUID(), { notes: [] })).status, 404);
});
