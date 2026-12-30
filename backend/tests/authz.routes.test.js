// S1-14 (docs/specs/01-execution-roadmap.md) — MỌI route GHI đều phải có chốt quyền ở backend.
//
// Khác các file test còn lại: test này KHÔNG liệt kê tay danh sách route. Nó tự đọc bảng route
// của Express rồi gọi hết bằng token KHÔNG có quyền nào. Nhờ vậy, THÊM ROUTE GHI MỚI MÀ QUÊN
// CHỐT QUYỀN LÀ TEST ĐỎ NGAY — không phải nhớ cập nhật test. Đây là điều audit 06 rà tay ~160
// endpoint mới kết luận được; từ nay máy tự rà mỗi lần chạy test.
// CHỈ VIẾT TEST — không sửa code nghiệp vụ.
process.env.TEST_PGDATABASE = process.env.TEST_PGDATABASE || 'mes_test_rolls';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { prepareTestDb, startServer } = require('./helpers/db');
const { makeUser, api, uid, testCode } = require('./helpers/fixtures');
const db = require('../src/core/db');
const app = require('../app');

const WRITE_METHODS = ['POST', 'PUT', 'PATCH', 'DELETE'];
const DUMMY = '00000000-0000-4000-8000-000000000000';

// Route KHÔNG cần quyền, có lý do rõ ràng. Thêm vào đây là một QUYẾT ĐỊNH, không phải cách làm xanh test.
const PUBLIC_ROUTES = new Set([
  'POST /api/auth/login',   // cửa đăng nhập — chưa có ai để kiểm quyền
  'POST /api/auth/logout',  // tự kết thúc phiên của chính mình
  // Tự đổi mật khẩu của CHÍNH MÌNH: vẫn cần đăng nhập (requireAuth) nhưng không gắn được quyền nào,
  // vì đây là cửa duy nhất để tài khoản đang bị bắt đổi mật khẩu (S1-26) thoát ra. Vẫn an toàn:
  // controller đòi đúng mật khẩu HIỆN TẠI và chỉ sửa được chính req.userId, không sửa được của ai khác.
  'POST /api/auth/change-password',
  // Cân cuộn Thổi (2026-12-16): bộ chuyển cân không có tài khoản người dùng. Xác thực bằng khóa thiết bị
  // riêng từng trạm (X-Scale-Key, lưu băm) — sai khóa → 401, xem tests/scale.ingest.api.test.js.
  'POST /api/scale-ingest/:code',
  // Tablet chấm công xin đăng ký: chưa có tài khoản nào. Chỉ tạo YÊU CẦU chờ người có quyền duyệt trên web; nhận khóa phải có mã bí mật.
  'POST /api/kiosk/register',
  'POST /api/kiosk/register/claim',
  // Đánh dấu đã đọc thông báo CỦA CHÍNH MÌNH (WHERE user_id = người đăng nhập), không chạm dữ liệu của ai khác.
  'POST /api/notifications/:id/read',
  'POST /api/notifications/read-all',
]);

// Cửa của THIẾT BỊ (tablet chấm công, máy chung của tổ): dùng khóa / phiên riêng, KHÔNG nhận tài khoản đăng nhập.
// Không miễn kiểm: tài khoản không có quyền gọi vào phải bị 401.
const DEVICE_ROUTES = [/^POST \/api\/kiosk\/(consent|identify|identify-account|punch)$/, /^(POST|PUT) \/api\/station\/(close|identify|tasks\/.*)$/];

/** Mount path của một layer router (Express 4 giữ ở regexp). */
function mountOf(layer) {
  if (layer.path) return layer.path;
  const src = layer.regexp && layer.regexp.source;
  if (!src) return '';
  if (src === '^\\/?$' || src === '^\\/?(?=\\/|$)') return '';
  const m = src.match(/^\^\\\/(.*?)\\\/\?\(\?=\\\/\|\$\)\$?$/);
  return m ? '/' + m[1].replace(/\\\//g, '/').replace(/\\\./g, '.') : '';
}
function allRoutes() {
  const out = [];
  const walk = (stack, prefix) => {
    for (const l of stack) {
      if (l.route) for (const m of Object.keys(l.route.methods)) out.push([m.toUpperCase(), prefix + l.route.path]);
      else if (l.handle && l.handle.stack) walk(l.handle.stack, prefix + mountOf(l));
    }
  };
  walk(app._router.stack, '');
  return out;
}

let srv, nobody, realProduct, realLocation;

// Body tối thiểu để đi QUA phần kiểm dữ liệu và ĐẾN được chốt quyền.
// /inventory/adjust kiểm dữ liệu trước vì quyền phụ thuộc Loại giao dịch trong body
// (Nhập → inv_inbound, Xuất → inv_outbound, Điều chỉnh → inv_adjust) — xem inventoryController.js:377.
const bodyFor = (key) => {
  if (key === 'POST /api/inventory/adjust') {
    return { trx_type: 'Điều chỉnh', location_id: realLocation, product_id: realProduct, quantity: 1 };
  }
  return {};
};

before(async () => {
  await prepareTestDb();
  srv = await startServer();
  nobody = await makeUser({ permissions: {} }); // đăng nhập được, không có quyền gì
  const s = uid();
  realProduct = (await db.query(`INSERT INTO products (product_code, product_name, product_type, unit)
    VALUES ($1, $2, 'Nguyên vật liệu', 'KG') RETURNING id`, [testCode('SA'), `SP authz ${s}`])).rows[0].id;
  const wh = (await db.query(`INSERT INTO warehouses (warehouse_code, name, warehouse_type)
    VALUES ($1, $2, 'NVL') RETURNING id`, [testCode('WA'), `Kho authz ${s}`])).rows[0].id;
  realLocation = (await db.query(`INSERT INTO locations (warehouse_id, location_code, name)
    VALUES ($1, $2, $3) RETURNING id`, [wh, testCode('LA'), `Vị trí authz ${s}`])).rows[0].id;
});
after(async () => { await srv?.close(); await db.pool.end(); });

test('Bảng route đọc được và có đủ route ghi (chống trường hợp test rỗng mà vẫn xanh)', () => {
  const routes = allRoutes();
  assert.ok(routes.length > 150, `chỉ đọc được ${routes.length} route — cách đọc bảng route đã hỏng`);
  const writes = routes.filter(([m]) => WRITE_METHODS.includes(m));
  assert.ok(writes.length > 90, `chỉ thấy ${writes.length} route ghi — cách đọc bảng route đã hỏng`);
});

test('MỌI route ghi đều trả 403 cho tài khoản không có quyền', async () => {
  const writes = allRoutes()
    .filter(([m]) => WRITE_METHODS.includes(m))
    .filter(([m, p]) => !PUBLIC_ROUTES.has(`${m} ${p}`))
    .sort((a, b) => (a[1] + a[0]).localeCompare(b[1] + b[0]));

  const bad = [];
  for (const [method, pattern] of writes) {
    const key = `${method} ${pattern}`;
    const path = pattern.replace(/:[A-Za-z]+/g, DUMMY);
    let r;
    try { r = await api(srv.base, nobody.token, method, path, bodyFor(key)); }
    catch (e) { r = { status: 'LỖI', body: { message: e.message } }; }
    if (r.status !== (DEVICE_ROUTES.some((x) => x.test(key)) ? 401 : 403)) bad.push(`${key} → ${r.status} ${String(r.body && r.body.message).slice(0, 80)}`);
  }
  assert.deepEqual(bad, [],
    'Route ghi sau đây KHÔNG trả 403 cho người không có quyền.\n'
    + 'Nếu là route mới: thêm requirePerm/hasAppPerm vào nó.\n'
    + 'Nếu cố ý không cần quyền: thêm vào PUBLIC_ROUTES ở đầu file kèm lý do.\n'
    + 'Nếu phải có body mới tới được chốt quyền: thêm vào bodyFor().\n'
    + bad.join('\n'));
});

test('403 phải đến TRƯỚC khi tìm dữ liệu (id không tồn tại vẫn 403, không phải 404)', async () => {
  // Nếu một route kiểm "có tồn tại" trước rồi mới kiểm quyền, người không có quyền sẽ dò được
  // id nào tồn tại qua việc so 404 với 403. Test trên đã phủ ý này (mọi id đều là id giả),
  // test này nói rõ lý do để sau không ai "sửa" thành chấp nhận 404.
  const r = await api(srv.base, nobody.token, 'DELETE', `/api/sales-orders/${DUMMY}`);
  assert.equal(r.status, 403, `phải 403 chứ không phải ${r.status}`);
});

test('Không có token / token sai → 401 ở route ghi', async () => {
  const noToken = await api(srv.base, null, 'POST', '/api/sales-orders', {});
  assert.equal(noToken.status, 401, JSON.stringify(noToken.body));
  const fake = await api(srv.base, 'khong-phai-token', 'POST', '/api/sales-orders', {});
  assert.equal(fake.status, 401, JSON.stringify(fake.body));
});

test('Tài khoản bị vô hiệu hóa → 401, kể cả khi role có đủ quyền', async () => {
  const u = await makeUser({ isAdmin: true });
  await db.query(`UPDATE users SET status = 'Không hoạt động' WHERE id = $1`, [u.id]);
  const r = await api(srv.base, u.token, 'POST', '/api/sales-orders', {});
  assert.equal(r.status, 401, JSON.stringify(r.body));
});

test('Không route ghi nào bị chặn OAN: người có quyền không nhận 403', async () => {
  // Đối chứng cho test chính — nếu toàn hệ thống chặn tất cả thì test trên cũng xanh mà vô nghĩa.
  // Chỉ thử vài route đại diện, có quyền đúng, và chỉ cần KHÁC 403.
  const can = await makeUser({ permissions: {
    orders: { view: 'ALLOW', create: 'ALLOW', edit: 'ALLOW', delete: 'ALLOW' },
    production: { view: 'ALLOW', edit: 'ALLOW', create: 'ALLOW' },
    md_customers: { view: 'ALLOW', create: 'ALLOW' },
  } });
  const probes = [
    ['POST', '/api/sales-orders', {}],
    ['DELETE', `/api/sales-orders/${DUMMY}`, undefined],
    ['POST', '/api/customers', {}],
    ['POST', '/api/production-orders', {}],
  ];
  for (const [m, p, b] of probes) {
    const r = await api(srv.base, can.token, m, p, b);
    assert.notEqual(r.status, 403, `${m} ${p} bị chặn oan: ${JSON.stringify(r.body).slice(0, 150)}`);
  }
});
