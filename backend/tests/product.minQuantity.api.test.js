// Lưu sản phẩm không được xóa mức tồn tối thiểu chung khi client không gửi trường này.
process.env.TEST_PGDATABASE = process.env.TEST_PGDATABASE || 'mes_test_stage';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { prepareTestDb, startServer } = require('./helpers/db');
const { makeUser, uid } = require('./helpers/fixtures');
const db = require('../src/core/db');

let srv, admin, viewer;
const call = async (u, method, p, body, lock) => {
  const r = await fetch(`${srv.base}/api${p}`, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${u.token}`, ...(lock ? { 'X-Edit-Lock': lock } : {}) }, body: body && JSON.stringify(body) });
  return { status: r.status, body: await r.json().catch(() => null) };
};
const save = async (u, id, body) => {
  const k = await call(u, 'POST', `/products/${id}/edit-lock`, {});
  const r = await call(u, 'PUT', `/products/${id}`, body, k.body?.token);
  if (k.body?.token) await call(u, 'DELETE', `/products/${id}/edit-lock`, null, k.body.token);
  return r;
};
const min = async (id) => { const v = (await db.query('SELECT min_quantity FROM products WHERE id = $1', [id])).rows[0].min_quantity; return v == null ? null : Number(v); };
const base = (n) => ({ product_name: n, product_types: ['Thành phẩm'], unit: 'KG' });
const mk = async (extra) => { const n = `SP min ${uid()}`; const r = await call(admin, 'POST', '/products', { ...base(n), ...extra }); assert.ok([200, 201].includes(r.status), JSON.stringify(r.body)); return { id: r.body.id, n }; };

before(async () => { await prepareTestDb(); srv = await startServer(); admin = await makeUser({ isAdmin: true }); viewer = await makeUser({ permissions: { products: { view: 'ALLOW' } } }); });
after(async () => { await srv?.close(); await db.pool.end(); });

test('không gửi min_quantity → giữ nguyên, các ô khác vẫn lưu', async () => {
  const p = await mk({ min_quantity: 25 });
  const r = await save(admin, p.id, { ...base(p.n), description: 'mô tả mới' });
  assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal(r.body.description, 'mô tả mới'); assert.equal(await min(p.id), 25);
});
test('gửi số mới → lưu; gửi 0 → lưu 0; gửi rỗng → xóa', async () => {
  const p = await mk({ min_quantity: 25 });
  for (const [v, want] of [[40, 40], [0, 0], ['', null], [7, 7], [null, null]]) {
    assert.equal((await save(admin, p.id, { ...base(p.n), min_quantity: v })).status, 200); assert.equal(await min(p.id), want, `gửi ${JSON.stringify(v)}`);
  }
});
test('tạo sản phẩm với min_quantity = 0 → lưu 0', async () => { assert.equal(await min((await mk({ min_quantity: 0 })).id), 0); });
test('không có quyền sửa → 403', async () => { const p = await mk({ min_quantity: 5 }); assert.equal((await call(viewer, 'PUT', `/products/${p.id}`, base(p.n))).status, 403); assert.equal(await min(p.id), 5); });
