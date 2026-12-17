// Phát hiện khi làm P2-16 (D22): khách hàng đã ẨN trường liên hệ khi trả về (hideCustomerContact),
// nhưng `phone` vẫn nằm trong cột TÌM KIẾM → người xem đơn mà không có quyền liên hệ vẫn DÒ ra SĐT
// khách bằng ?q=0909… hay ?phone=0909… rồi xem ai hiện ra. Chủ dự án bảo sửa luôn (2026-12-08).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { prepareTestDb, startServer } = require('./helpers/db');
const { makeUser, api, uid, testCode } = require('./helpers/fixtures');
const db = require('../src/core/db');

let srv, viewer, sales, kh;
const SDT = `0918${String(Date.now()).slice(-6)}`;

before(async () => {
  await prepareTestDb(); srv = await startServer();
  viewer = await makeUser({ permissions: { orders: { view: 'ALLOW' } } });              // xem đơn, KHÔNG có quyền liên hệ
  sales = await makeUser({ permissions: { md_customers: { view: 'ALLOW' } } });         // có quyền liên hệ
  kh = (await db.query(`INSERT INTO customers (customer_code, name, phone) VALUES ($1, $2, $3) RETURNING id, name`,
    [testCode('KS'), `KH tìm SĐT ${uid()}`, SDT])).rows[0];
});
after(async () => { await srv.close(); await db.pool.end(); });

const goi = (who, p) => api(srv.base, who.token, 'GET', p);
const thay = (b) => (b.data || []).some((c) => c.id === kh.id);

test('Tiền đề: người không có quyền liên hệ thấy khách nhưng SĐT bị ẩn (đã có từ trước)', async () => {
  const r = await goi(viewer, `/api/customers?pageSize=500&q=${encodeURIComponent(kh.name)}`);
  assert.equal(r.status, 200);
  const row = r.body.data.find((c) => c.id === kh.id);
  assert.ok(row, 'phải thấy khách');
  assert.equal(row.phone ?? null, null);
});

test('Không có quyền liên hệ: ?q=<SĐT> KHÔNG tìm ra khách (không dò được số)', async () => {
  assert.ok(!thay((await goi(viewer, `/api/customers?pageSize=500&q=${SDT}`)).body), 'tìm theo SĐT vẫn ra đúng khách → dò được số');
  assert.ok(thay((await goi(viewer, `/api/customers?pageSize=500&q=${encodeURIComponent(kh.name)}`)).body), 'tìm theo tên bị chặn oan');
});

test('Không có quyền liên hệ: ?phone=<số đúng> và ?phone=<số bịa> cho CÙNG kết quả', async () => {
  const a = await goi(viewer, `/api/customers?pageSize=500&phone=${SDT}`);
  const b = await goi(viewer, `/api/customers?pageSize=500&phone=0000000000`);
  assert.deepEqual((a.body.data || []).map((c) => c.id).sort(), (b.body.data || []).map((c) => c.id).sort());
});

test('CÓ quyền liên hệ: tìm theo SĐT vẫn chạy như cũ', async () => {
  assert.ok(thay((await goi(sales, `/api/customers?pageSize=500&q=${SDT}`)).body));
  assert.ok(thay((await goi(sales, `/api/customers?pageSize=500&phone=${SDT}`)).body));
});
