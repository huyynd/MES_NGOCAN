// Báo cáo giám đốc xem khoảng ngày tùy chọn (chủ dự án duyệt 2026-12-21).
// GET /api/reports/director?from=YYYY-MM-DD&to=YYYY-MM-DD — không truyền from/to thì giữ period=week|month như cũ.
process.env.TEST_PGDATABASE = process.env.TEST_PGDATABASE || 'mes_test_director_range';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { prepareTestDb, startServer } = require('./helpers/db');
const { makeUser, api, uid } = require('./helpers/fixtures');
const db = require('../src/core/db');

let srv, admin, nobody, director, customer, product;
const orders = [];
before(async () => {
  await prepareTestDb();
  srv = await startServer();
  admin = await makeUser({ isAdmin: true });
  nobody = await makeUser({ permissions: { inventory: { view: 'ALLOW' } } });
  director = await makeUser({ permissions: { rep_director: { view: 'ALLOW' } } });
  const s = uid();
  customer = (await db.query(`INSERT INTO customers (customer_code, name) VALUES ($1, 'Khách kỳ') RETURNING id`, [`KT-${s}`])).rows[0].id;
  product = (await db.query(`INSERT INTO products (product_code, product_name, product_type, unit) VALUES ($1, 'SP kỳ', 'TP', 'KG') RETURNING id`, [`SPT-${s}`])).rows[0].id;
  // Đơn ở 2 mép kỳ (01/03, 31/03) và ngay ngoài kỳ (28/02, 01/04)
  for (const d of ['2024-02-28', '2024-03-01', '2024-03-31', '2024-04-01']) {
    const id = (await db.query(`INSERT INTO sales_orders (order_code, customer_id, order_date) VALUES ($1, $2, $3) RETURNING id`, [`DHT-${uid()}`, customer, d])).rows[0].id;
    await db.query(`INSERT INTO sales_order_items (sales_order_id, product_id, quantity, unit, unit_price) VALUES ($1, $2, 10, 'KG', 1000)`, [id, product]);
    orders.push(id);
  }
});
after(async () => {
  await db.query(`DELETE FROM sales_order_items WHERE sales_order_id = ANY($1)`, [orders]);
  await db.query(`DELETE FROM sales_orders WHERE id = ANY($1)`, [orders]);
  await db.query(`DELETE FROM products WHERE id = $1`, [product]);
  await db.query(`DELETE FROM customers WHERE id = $1`, [customer]);
  await srv?.close(); await db.pool.end();
});
const get = (who, q) => api(srv.base, who.token, 'GET', `/api/reports/director${q}`);

test('Khoảng tùy chọn: tính cả hai ngày mép, bỏ ngày ngoài kỳ', async () => {
  const r = await get(admin, '?from=2024-03-01&to=2024-03-31');
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual([r.body.period, r.body.from, r.body.to], ['custom', '2024-03-01', '2024-03-31']);
  const ids = r.body.sales.orders.map((o) => o.id);
  assert.deepEqual(orders.map((id) => ids.includes(id)), [false, true, true, false]);
});

test('Một ngày duy nhất (from = to) → hợp lệ', async () => {
  const r = await get(admin, '?from=2024-03-31&to=2024-03-31');
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.sales.orders.map((o) => o.id), [orders[2]]);
});

test('Ngày sai, thiếu một đầu, hoặc ngược → 400', async () => {
  for (const q of ['?from=abc&to=2024-03-31', '?from=2024-02-30&to=2024-03-31', '?from=2024-13-40&to=2024-13-41',
    '?from=2024-03-01', '?to=2024-03-31', '?from=2024-03-31&to=2024-03-01', '?from=2024-03-01&from=2024-03-02&to=2024-03-31', '?from[]=2024-03-01&to=2024-03-31']) {
    const r = await get(admin, q);
    assert.equal(r.status, 400, `${q} → ${r.status}`);
    assert.ok(r.body.message);
  }
});

test('Không truyền ngày → tuần / tháng như cũ (app và web bản cũ)', async () => {
  const pad = (n) => String(n).padStart(2, '0');
  const n = new Date();
  const m = (await get(admin, '')).body;
  assert.equal(m.period, 'month');
  assert.equal(m.from, `${n.getFullYear()}-${pad(n.getMonth() + 1)}-01`);
  const w = (await get(admin, '?period=week')).body;
  assert.equal(w.period, 'week');
  assert.equal(new Date(`${w.from}T00:00:00`).getDay(), 1);
});

test('Quyền giữ nguyên: không quyền → 403; không có quyền xem tiền → tiền = null', async () => {
  assert.equal((await get(nobody, '?from=2024-03-01&to=2024-03-31')).status, 403);
  const r = await get(director, '?from=2024-03-01&to=2024-03-31');
  assert.equal(r.status, 200);
  assert.equal(r.body.can_view_amounts, false);
  assert.equal(r.body.sales.total_value, null);
});
