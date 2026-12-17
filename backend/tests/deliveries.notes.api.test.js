// Phiếu xuất kho (2026-11-09): ghi chú từng dòng khi lưu phiếu giao nháp (saveItems).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { prepareTestDb, startServer } = require('./helpers/db');
const { makeUser, api } = require('./helpers/fixtures');
const { makeSalesFixture } = require('./helpers/deliveries');
const db = require('../src/core/db');

const ALLOW = 'ALLOW';
let srv, user, fx;

before(async () => {
  await prepareTestDb();
  srv = await startServer();
  user = await makeUser({ permissions: { deliveries: { view: ALLOW, create: ALLOW, edit: ALLOW } } });
  fx = await makeSalesFixture();
});
after(async () => { await fx?.cleanup(); await srv?.close(); await db.pool.end(); });

async function createNote(items) {
  const r = await api(srv.base, user.token, 'POST', '/api/deliveries', { customer_id: fx.customerId, items });
  if (r.body?.id) fx.noteIds.push(r.body.id);
  return r;
}
const getNote = async (id) => (await api(srv.base, user.token, 'GET', `/api/deliveries/${id}`)).body;

test('TC6: ghi chú dòng lưu được và GET trả lại đúng dòng', async () => {
  const r = await createNote([fx.line(0, { note: 'Giao cổng sau' }), fx.line(1)]);
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const d = await getNote(r.body.id);
  assert.equal(d.items[0].note, 'Giao cổng sau');
  assert.equal(d.items[1].note, null);
});

test('TC8: 200 ký tự (có dấu + emoji) lưu được; 201 → 400 nêu số dòng; NFD dài 200 sau NFC lưu được', async () => {
  const s200 = '😀'.repeat(50) + 'ệ'.repeat(150);
  assert.equal([...s200].length, 200);
  const ok = await createNote([fx.line(0, { note: s200 })]);
  assert.equal(ok.status, 201, JSON.stringify(ok.body));
  assert.equal((await getNote(ok.body.id)).items[0].note, s200);

  const bad = await createNote([fx.line(0), fx.line(1, { note: s200 + 'a' })]);
  assert.equal(bad.status, 400);
  assert.match(bad.body.message, /dòng 2/);
  assert.match(bad.body.message, /201/);

  const nfd = 'ệ'.repeat(200).normalize('NFD');
  assert.ok([...nfd].length > 200);
  const ok2 = await createNote([fx.line(0, { note: nfd })]);
  assert.equal(ok2.status, 201, JSON.stringify(ok2.body));
  assert.equal((await getNote(ok2.body.id)).items[0].note, 'ệ'.repeat(200));
});

test('TC9: ghi chú toàn khoảng trắng lưu thành rỗng (null); có khoảng trắng đầu/cuối thì cắt', async () => {
  const r = await createNote([fx.line(0, { note: '   \n ' }), fx.line(1, { note: '  Giao sáng  ' })]);
  assert.equal(r.status, 201);
  const d = await getNote(r.body.id);
  assert.equal(d.items[0].note, null);
  assert.equal(d.items[1].note, 'Giao sáng');
});

test('ghi chú không phải chữ → 400', async () => {
  const r = await createNote([fx.line(0, { note: 123 })]);
  assert.equal(r.status, 400);
});

test('TC13: sửa SL dòng khác (client không gửi note) → ghi chú các dòng còn nguyên; note "" thì xóa', async () => {
  const r = await createNote([fx.line(0, { note: 'Ghi chú A' }), fx.line(1, { note: 'Ghi chú B' })]);
  assert.equal(r.status, 201);
  const id = r.body.id;
  const u = await api(srv.base, user.token, 'PUT', `/api/deliveries/${id}`,
    { items: [fx.line(0), fx.line(1, { quantity: 25 })] });
  assert.equal(u.status, 200, JSON.stringify(u.body));
  let d = await getNote(id);
  assert.equal(d.items[0].note, 'Ghi chú A');
  assert.equal(d.items[1].note, 'Ghi chú B');
  assert.equal(Number(d.items[1].quantity), 25);

  const u2 = await api(srv.base, user.token, 'PUT', `/api/deliveries/${id}`,
    { items: [fx.line(0, { note: '' }), fx.line(1)] });
  assert.equal(u2.status, 200);
  d = await getNote(id);
  assert.equal(d.items[0].note, null);
  assert.equal(d.items[1].note, 'Ghi chú B');
});

test('lỗi 400 (ghi chú quá dài) không làm mất dòng cũ', async () => {
  const r = await createNote([fx.line(0, { note: 'Giữ lại' }), fx.line(1)]);
  const id = r.body.id;
  const u = await api(srv.base, user.token, 'PUT', `/api/deliveries/${id}`,
    { items: [fx.line(0, { quantity: 99, note: 'x'.repeat(201) })] });
  assert.equal(u.status, 400);
  assert.match(u.body.message, /dòng 1/);
  const d = await getNote(id);
  assert.equal(d.items.length, 2);
  assert.equal(d.items[0].note, 'Giữ lại');
  assert.equal(Number(d.items[0].quantity), 10);
});
