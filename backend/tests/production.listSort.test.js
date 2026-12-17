// Màn danh sách Lệnh sản xuất xếp theo MÃ LỆNH, mã lớn trước (chủ dự án chốt 2026-12-17):
//   • chỉ xếp theo mã, KHÔNG đẩy lệnh ưu tiên 'Cao' lên đầu;
//   • so theo SỐ trong mã (LSX100000 đứng trước LSX99999), không so chuỗi;
//   • mã lạ (không dạng LSX + chữ số) xuống cuối.
// Chỉ màn Lệnh sản xuất gửi sort=code_desc. Không truyền sort → giữ thứ tự cũ (Cao lên đầu), vì
// màn Lịch sản xuất / Trạm cân / Tem QR dùng chung API này và chưa được yêu cầu đổi.
process.env.TEST_PGDATABASE = process.env.TEST_PGDATABASE || 'mes_test_rolls';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { prepareTestDb, startServer } = require('./helpers/db');
const { makeUser, api, uid, testCode } = require('./helpers/fixtures');
const db = require('../src/core/db');
const { LIST_SORTS } = require('../src/modules/production/orderReadService');

let srv, boss, prod;
before(async () => {
  await prepareTestDb();
  srv = await startServer();
  boss = await makeUser({ permissions: { production: { view: 'ALLOW' } } });
  prod = (await db.query(`INSERT INTO products (product_code, product_name, product_type, product_types, unit)
    VALUES ($1, $2, 'Bán thành phẩm', '["Bán thành phẩm"]', 'KG') RETURNING id`,
    [testCode('SD'), `SP sort ${uid()}`])).rows[0].id;
});
after(async () => { await srv?.close(); await db.pool.end(); });

const mkCustomer = async (c) => (await c.query(`INSERT INTO customers (customer_code, name) VALUES ($1, $2) RETURNING id`,
  [testCode('KD'), `KH sort ${uid()}`])).rows[0].id;
const mkPo = (c, code, priority, kh) => c.query(
  `INSERT INTO production_orders (order_code, product_id, quantity, unit, status, priority, customer_id)
   VALUES ($1, $2, 100, 'KG', 'Đang sản xuất', $3, $4)`, [code, prod, priority, kh]);

// Mã dạng LSX + chữ số chỉ được tạo TRONG transaction rồi ROLLBACK: để lại trong DB test thì trigger
// sinh mã sẽ cấp tiếp từ số lớn nhất này (bài học ở tests/helpers/fixtures.js testCode).
test('code_desc: xếp theo số trong mã, mã lớn trước, bỏ qua ưu tiên, mã lạ xuống cuối', async () => {
  const c = await db.pool.connect();
  try {
    await c.query('BEGIN');
    const kh = await mkCustomer(c);
    await mkPo(c, 'LSX99999', 'Cao', kh);
    await mkPo(c, 'LSX100000', 'Thấp', kh);
    await mkPo(c, 'LSX01358', 'Cao', kh);
    await mkPo(c, 'LSX01359', 'Thấp', kh);
    await mkPo(c, 'MA-LA-ZZZ', 'Cao', kh);
    await mkPo(c, 'LSX00719', 'Trung bình', kh);
    const { rows } = await c.query(
      `SELECT po.order_code FROM production_orders po WHERE po.customer_id = $1 ORDER BY ${LIST_SORTS.code_desc}`, [kh]);
    assert.deepEqual(rows.map((r) => r.order_code),
      ['LSX100000', 'LSX99999', 'LSX01359', 'LSX01358', 'LSX00719', 'MA-LA-ZZZ']);
  } finally { await c.query('ROLLBACK'); c.release(); }
});

test('API: sort=code_desc theo mã; không truyền sort vẫn giữ Cao lên đầu', async () => {
  const kh = await mkCustomer(db);
  const s = uid();
  await mkPo(db, `LS-${s}-A`, 'Cao', kh);   // mã nhỏ hơn nhưng ưu tiên Cao
  await mkPo(db, `LS-${s}-B`, 'Thấp', kh);
  const codes = async (q) => {
    const r = await api(srv.base, boss.token, 'GET', `/api/production-orders?customer_id=${kh}${q}`);
    assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 200));
    return r.body.data.map((x) => x.order_code);
  };
  assert.deepEqual(await codes('&sort=code_desc'), [`LS-${s}-B`, `LS-${s}-A`], 'màn Lệnh SX: mã lớn trước');
  assert.deepEqual(await codes(''), [`LS-${s}-A`, `LS-${s}-B`], 'mặc định: Cao lên đầu như cũ');
  assert.deepEqual(await codes('&sort=bậy'), [`LS-${s}-A`, `LS-${s}-B`], 'giá trị sort lạ → mặc định');
});
