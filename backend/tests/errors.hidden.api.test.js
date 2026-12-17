// Ẩn lỗi CSDL thô (A) + mã :id sai định dạng → 404 (B)
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const { prepareTestDb, startServer } = require('./helpers/db');
const { makeUser, api } = require('./helpers/fixtures');
const db = require('../src/core/db');

const ALLOW = 'ALLOW';
let srv, admin, mdUser, delUser;

before(async () => {
  await prepareTestDb();
  srv = await startServer();
  admin = await makeUser({ isAdmin: true });
  mdUser = await makeUser({ permissions: { md_zones: { view: ALLOW, create: ALLOW } } });
  delUser = await makeUser({ permissions: { deliveries: { view: ALLOW, create: ALLOW } } });
});
after(async () => { await srv?.close(); await db.pool.end(); });

const leaks = (msg) => /Key \(|_id|warehouse|customer_id|violates|constraint/i.test(String(msg || ''));

test('A: genericCrud tạo zone với kho không tồn tại (FK) → 400, câu không lộ chi tiết CSDL', async () => {
  const r = await api(srv.base, mdUser.token, 'POST', '/api/zones',
    { name: `Zone ${crypto.randomUUID().slice(0, 8)}`, warehouse_id: crypto.randomUUID() });
  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.ok(r.body.message, 'phải có câu báo lỗi');
  assert.ok(!leaks(r.body.message), `lộ chi tiết: ${r.body.message}`);
});

test('A: genericCrud nhập Excel zone kho không tồn tại → lỗi dòng là câu chung, không lộ CSDL', async () => {
  const r = await api(srv.base, admin.token, 'POST', '/api/zones/import',
    { rows: [{ name: `Zone ${crypto.randomUUID().slice(0, 8)}`, warehouse_id: crypto.randomUUID() }] });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.failed, 1, JSON.stringify(r.body));
  assert.ok(!leaks(r.body.errors[0].message), `lộ chi tiết: ${r.body.errors[0].message}`);
});

test('A: tạo phiếu giao với khách không tồn tại (FK) → câu không lộ chi tiết CSDL', async () => {
  const r = await api(srv.base, delUser.token, 'POST', '/api/deliveries',
    { customer_id: crypto.randomUUID(), items: [] });
  assert.ok(r.status >= 400, JSON.stringify(r.body));
  assert.ok(r.body.message);
  assert.ok(!leaks(r.body.message), `lộ chi tiết: ${r.body.message}`);
});

for (const path of ['/api/roles/abc', '/api/users/abc', '/api/boms/abc', '/api/processes/abc', '/api/products/abc',
  '/api/customers/abc', '/api/zones/abc', '/api/recycling/abc', '/api/deliveries/abc', '/api/payment-receipts/abc',
  '/api/sales-orders/abc']) {
  test(`B: GET ${path} → 404`, async () => {
    const r = await api(srv.base, admin.token, 'GET', path);
    assert.equal(r.status, 404, `${path}: ${r.status} ${JSON.stringify(r.body)}`);
  });
}
