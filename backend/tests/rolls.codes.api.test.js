// Tồn kho theo cuộn — cấp mã cuộn khi tạo LSX từ kế hoạch và khi import đơn (T6).
process.env.TEST_PGDATABASE = process.env.TEST_PGDATABASE || 'mes_test_rolls';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { prepareTestDb, startServer } = require('./helpers/db');
const { makeUser, api, uid } = require('./helpers/fixtures');
const db = require('../src/core/db');

let srv, admin;
before(async () => { await prepareTestDb(); srv = await startServer(); admin = await makeUser({ isAdmin: true }); });
after(async () => { await srv?.close(); await db.pool.end(); });

const tasksOf = async (orderCode) => (await db.query(
  `SELECT t.stage, t.roll_code FROM production_tasks t JOIN production_orders po ON po.id = t.production_order_id
    WHERE po.order_code = $1 ORDER BY t.seq`, [orderCode])).rows;

test('T6: tạo LSX từ kế hoạch → Thổi _1_001, Cắt _2_001', async () => {
  const s = uid();
  const cust = (await db.query(`INSERT INTO customers (customer_code, name) VALUES ($1, $2) RETURNING id`, [`KH${s}`, `KH test ${s}`])).rows[0].id;
  const prod = (await db.query(`INSERT INTO products (product_code, product_name, product_type, product_types, unit) VALUES ($1, 'Bao KH', 'Thành phẩm', '["Thành phẩm"]', 'KG') RETURNING id`, [`PB${s}`])).rows[0].id;
  const so = (await db.query(`INSERT INTO sales_orders (order_code, customer_id, status) VALUES ($1, $2, 'Mới') RETURNING id`, [`DH${s}`, cust])).rows[0].id;
  const it = (await db.query(`INSERT INTO sales_order_items (sales_order_id, product_id, quantity, unit) VALUES ($1, $2, 300, 'KG') RETURNING id`, [so, prod])).rows[0].id;
  const r = await api(srv.base, admin.token, 'POST', '/api/planning/generate', { item_ids: [it] });
  assert.ok(r.status < 300, JSON.stringify(r.body));
  const code = (await db.query(`SELECT order_code FROM production_orders WHERE sales_order_item_id = $1`, [it])).rows[0].order_code;
  assert.deepEqual(await tasksOf(code), [{ stage: 'Thổi', roll_code: `${code}_1_001` }, { stage: 'Cắt', roll_code: `${code}_2_001` }]);
});

test('T6: import đơn → 2 dòng có mã cuộn, không tạo cuộn tồn', async () => {
  const s = uid();
  const r = await api(srv.base, admin.token, 'POST', '/api/import/orders/confirm', {
    rows: [{ dateSerial: 45900, customerName: `KH import ${s}`, dimStr: '60x40', kgPO: 123 + parseInt(s.slice(0, 3), 16), kgCuon: 0, kgTui: 100, phe: 0 }],
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const code = r.body.details.find((x) => x.orderCode)?.orderCode;
  assert.ok(code, JSON.stringify(r.body));
  assert.deepEqual(await tasksOf(code), [{ stage: 'Thổi', roll_code: `${code}_1_001` }, { stage: 'Cắt', roll_code: `${code}_2_001` }]);
  assert.equal((await db.query(`SELECT count(*)::int AS n FROM inventory_rolls WHERE lot_code = $1`, [code])).rows[0].n, 0);
});
