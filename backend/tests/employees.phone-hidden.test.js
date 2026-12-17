// P2-16 — ẨN SỐ ĐIỆN THOẠI NHÂN VIÊN khi không có quyền xem danh mục Nhân viên (md_employees:view).
//
// Danh mục nhân viên ĐỌC ĐỂ MỞ (dropdown phân công, app mobile cần — masterData.route.js), nên ai đăng
// nhập cũng lấy được danh sách, kèm SỐ ĐIỆN THOẠI. Có HAI đường lộ, test khóa cả hai:
//   1. trả về: trường `phone` trong danh sách / chi tiết;
//   2. TÌM KIẾM: `phone` nằm trong searchCols → gõ ?q=0909… hay ?phone=0909… rồi xem ai hiện ra là
//      DÒ RA được số máy, dù trường phone đã bị ẩn trong kết quả.
// Cùng kiểu với ẩn liên hệ khách hàng (core/lib/visibility.js — hideCustomerContact).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { prepareTestDb, startServer } = require('./helpers/db');
const { makeUser, api, uid } = require('./helpers/fixtures');
const db = require('../src/core/db');

let srv, admin, hr, worker, emp;
const SDT = `0909${String(Date.now()).slice(-6)}`;

before(async () => {
  await prepareTestDb(); srv = await startServer();
  admin = await makeUser({ isAdmin: true });
  hr = await makeUser({ permissions: { md_employees: { view: 'ALLOW' } } });
  worker = await makeUser({ permissions: { production: { view: 'ALLOW' } } });   // xem được danh sách (đọc mở), KHÔNG có quyền nhân viên
  emp = (await db.query(
    `INSERT INTO employees (name, phone, status) VALUES ($1, $2, 'Hoạt động') RETURNING id, name, employee_code`,
    [`NV điện thoại ${uid()}`, SDT])).rows[0];
});
after(async () => { await srv.close(); await db.pool.end(); });

const goi = (who, p) => api(srv.base, who.token, 'GET', p);
const timThay = (body) => (body.data || []).some((e) => e.id === emp.id);

// ── 1. Kết quả trả về ───────────────────────────────────────────────────────
test('Không có quyền nhân viên: danh sách + chi tiết KHÔNG có số điện thoại (các trường khác vẫn đủ)', async () => {
  const list = await goi(worker, `/api/employees?pageSize=500&q=${encodeURIComponent(emp.name)}`);
  assert.equal(list.status, 200, 'danh mục nhân viên vẫn ĐỌC ĐƯỢC (dropdown cần)');
  const row = list.body.data.find((e) => e.id === emp.id);
  assert.ok(row, 'tiền đề: phải thấy nhân viên trong danh sách');
  assert.equal(row.phone ?? null, null, 'danh sách lộ số điện thoại');
  assert.equal(row.name, emp.name, 'các trường khác phải còn nguyên');

  const one = await goi(worker, `/api/employees/${emp.id}`);
  assert.equal(one.status, 200);
  assert.equal(one.body.phone ?? null, null, 'chi tiết lộ số điện thoại');
  assert.equal(one.body.name, emp.name);
});

test('CÓ quyền xem nhân viên / admin: thấy số điện thoại', async () => {
  for (const who of [hr, admin]) {
    const one = await goi(who, `/api/employees/${emp.id}`);
    assert.equal(one.status, 200);
    assert.equal(one.body.phone, SDT, 'người có quyền phải thấy số điện thoại');
  }
});

// ── 2. Tìm kiếm không được thành công cụ DÒ số máy ──────────────────────────
test('Không có quyền: ?q=<số điện thoại> KHÔNG tìm ra nhân viên (không dò được số máy)', async () => {
  const r = await goi(worker, `/api/employees?pageSize=500&q=${SDT}`);
  assert.equal(r.status, 200);
  assert.ok(!timThay(r.body), 'tìm theo số điện thoại vẫn ra đúng người → dò được số máy');
  // đối chứng: tìm theo TÊN vẫn được
  assert.ok(timThay((await goi(worker, `/api/employees?pageSize=500&q=${encodeURIComponent(emp.name)}`)).body), 'tìm theo tên bị chặn oan');
});

test('Không có quyền: ?phone=<số đúng> và ?phone=<số bịa> cho CÙNG kết quả (không có tín hiệu để dò)', async () => {
  const dung = await goi(worker, `/api/employees?pageSize=500&phone=${SDT}`);
  const bia = await goi(worker, `/api/employees?pageSize=500&phone=0000000000`);
  assert.equal(dung.status, 200);
  assert.deepEqual((dung.body.data || []).map((e) => e.id).sort(), (bia.body.data || []).map((e) => e.id).sort(),
    'lọc ?phone= phản ứng khác nhau giữa số đúng và số bịa → dò được số máy');
});

test('CÓ quyền: tìm theo số điện thoại vẫn chạy như cũ (không chặn oan)', async () => {
  assert.ok(timThay((await goi(hr, `/api/employees?pageSize=500&q=${SDT}`)).body), 'người có quyền tìm theo SĐT bị chặn oan');
  assert.ok(timThay((await goi(hr, `/api/employees?pageSize=500&phone=${SDT}`)).body));
});
