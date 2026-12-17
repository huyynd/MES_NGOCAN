// T4: lệnh tạo mới (màn LSX, lập kế hoạch) có nvl_strict = TRUE; import đơn cũ luôn FALSE.
process.env.TEST_PGDATABASE = process.env.TEST_PGDATABASE || 'mes_test_rolls';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { prepareTestDb, startServer } = require('./helpers/db');
const { makeUser, api, uid } = require('./helpers/fixtures');
const db = require('../src/core/db');

let srv, creator, planner, importer, product;
before(async () => {
  await prepareTestDb();
  srv = await startServer();
  creator = await makeUser({ permissions: { production: { view: 'ALLOW', create: 'ALLOW' } } });
  planner = await makeUser({ permissions: { planning: { view: 'ALLOW', create: 'ALLOW' } } });
  importer = await makeUser({ permissions: { orders: { view: 'ALLOW', create: 'ALLOW' } } });
  product = (await db.query(`INSERT INTO products (product_code, product_name, product_type, unit)
    VALUES ($1, 'Bao cờ NVL', 'Thành phẩm', 'KG') RETURNING id`, [`NF${uid()}`])).rows[0].id;
});
after(async () => { await srv?.close(); await db.pool.end(); });

const flag = async (where, params) => (await db.query(`SELECT nvl_strict FROM production_orders WHERE ${where}`, params)).rows;

test('Tạo lệnh ở màn LSX → nvl_strict = TRUE', async () => {
  const r = await api(srv.base, creator.token, 'POST', '/api/production-orders', { product_id: product, quantity: 100, unit: 'KG' });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.nvl_strict, true);
  assert.deepEqual(await flag('id = $1', [r.body.id]), [{ nvl_strict: true }]);
});

test('Sinh lệnh từ lập kế hoạch → nvl_strict = TRUE', async () => {
  const s = uid();
  const cust = (await db.query(`INSERT INTO customers (customer_code, name) VALUES ($1, $2) RETURNING id`, [`KF${s}`, `KH cờ ${s}`])).rows[0].id;
  const so = (await db.query(`INSERT INTO sales_orders (customer_id) VALUES ($1) RETURNING id`, [cust])).rows[0].id;
  const it = (await db.query(`INSERT INTO sales_order_items (sales_order_id, product_id, quantity, unit) VALUES ($1, $2, 50, 'KG') RETURNING id`,
    [so, product])).rows[0].id;
  const r = await api(srv.base, planner.token, 'POST', '/api/planning/generate', { items: [{ item_id: it, qty: 50 }] });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.deepEqual(await flag('sales_order_item_id = $1', [it]), [{ nvl_strict: true }]);
});

test('Import đơn cũ → nvl_strict = FALSE', async () => {
  const name = `KH import cờ ${uid()}`;
  const r = await api(srv.base, importer.token, 'POST', '/api/import/orders/confirm', {
    rows: [{ dateSerial: 45000, customerName: name, dimStr: '30x40', kgPO: 100, kgCuon: 100, kgTui: 90, phe: 10, ghiChu: null, dueDate: null }],
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const rows = (await db.query(`SELECT po.nvl_strict FROM production_orders po JOIN customers c ON c.id = po.customer_id WHERE c.name = $1`, [name])).rows;
  assert.deepEqual(rows, [{ nvl_strict: false }]);
});
