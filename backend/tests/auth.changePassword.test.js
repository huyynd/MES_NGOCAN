// S1-26 (docs/specs/01-execution-roadmap.md · plan docs/ai/plans/2026-12-02-s1-26-doi-mat-khau-lan-dau.md)
// Tài khoản admin do hệ thống tự tạo dùng mật khẩu mặc định 'admin123' — mật khẩu này nằm trong
// lịch sử git nên coi như công khai. Phải BẮT đổi ngay lần đăng nhập đầu, và chốt ở BACKEND
// (luật 4: không chỉ ẩn trên UI).
//
// Phạm vi đã chốt với chủ dự án (2026-12-02):
//   - chỉ tài khoản admin TỰ TẠO bị bắt đổi; tài khoản admin tạo cho nhân viên thì không;
//   - mật khẩu mới: tối thiểu 8 ký tự, phải có cả chữ và số (chỉ áp cho route tự đổi).
process.env.TEST_PGDATABASE = process.env.TEST_PGDATABASE || 'mes_test_rolls';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { prepareTestDb, startServer } = require('./helpers/db');
const { api, uid } = require('./helpers/fixtures');
const db = require('../src/core/db');
const app = require('../app');
const auth = require('../src/modules/auth/authController');

const CHANGE = '/api/auth/change-password';
const DUMMY = '00000000-0000-4000-8000-000000000000';

/** Mount path của một layer router (Express 4 giữ ở regexp) — như authz.routes.test.js. */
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

let srv;

/** Tạo user có mật khẩu THẬT (đăng nhập được) + cờ must_change_password theo yêu cầu. */
async function makeRealUser({ mustChange = false, password = 'Matkhau123' } = {}) {
  const s = uid();
  const { rows: [r] } = await db.query(
    `INSERT INTO roles (role_code, name, permissions, is_admin) VALUES ($1, $2, '{}'::jsonb, TRUE) RETURNING id`,
    [`R${s}`, `Role ${s}`]);
  const { rows: [u] } = await db.query(
    `INSERT INTO users (username, password_hash, full_name, role_id, must_change_password)
     VALUES ($1, $2, $3, $4, $5) RETURNING id, username`,
    [`u_${s}`, auth.hashPassword(password), `User ${s}`, r.id, mustChange]);
  return { id: u.id, username: u.username, password };
}

async function login(username, password) {
  return api(srv.base, null, 'POST', '/api/auth/login', { username, password });
}

before(async () => {
  await prepareTestDb();
  srv = await startServer();
});
after(async () => { if (srv) await srv.close(); await db.pool.end(); });

// ── 1. Tài khoản admin tự tạo phải bị đánh dấu bắt đổi mật khẩu ───────────────
test('admin do ensureSeedAdmin tạo có must_change_password = TRUE', async () => {
  // Chạy trong transaction rồi ROLLBACK (luật 2): không để lại dữ liệu rác, không đụng user của test khác.
  const c = await db.pool.connect();
  try {
    await c.query('BEGIN');
    // Giả lập DB mới: trong transaction này coi như chưa có user nào.
    await c.query(`UPDATE users SET is_deleted = TRUE WHERE is_deleted = FALSE`);
    await auth.ensureSeedAdmin(c);
    const { rows } = await c.query(
      `SELECT username, must_change_password FROM users WHERE username = 'admin' AND is_deleted = FALSE`);
    assert.equal(rows.length, 1, 'phải tạo đúng 1 tài khoản admin');
    assert.equal(rows[0].must_change_password, true, 'admin tự tạo phải bị bắt đổi mật khẩu');
  } finally {
    await c.query('ROLLBACK');
    c.release();
  }
});

test('tài khoản bình thường (admin tạo cho nhân viên) KHÔNG bị bắt đổi', async () => {
  const u = await makeRealUser();
  const { rows } = await db.query(`SELECT must_change_password FROM users WHERE id = $1`, [u.id]);
  assert.equal(rows[0].must_change_password, false);
});

// ── 2. Đăng nhập / /me phải báo cho web biết là đang bị bắt đổi ───────────────
test('login và /me trả must_change_password để web biết hiện màn đổi mật khẩu', async () => {
  const u = await makeRealUser({ mustChange: true });
  const r = await login(u.username, u.password);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.user.must_change_password, true);

  const me = await api(srv.base, r.body.token, 'GET', '/api/auth/me');
  assert.equal(me.status, 200);
  assert.equal(me.body.user.must_change_password, true);
});

// ── 3. Chốt chặn ở BACKEND: mọi API khác đều bị chặn tới khi đổi xong ─────────
test('MỌI route sau requireAuth đều trả 403 PASSWORD_CHANGE_REQUIRED khi chưa đổi mật khẩu', async () => {
  const u = await makeRealUser({ mustChange: true });
  const { body: { token } } = await login(u.username, u.password);

  // Tự đọc bảng route của Express → thêm route mới mà quên chốt là ĐỎ ngay (như authz.routes.test.js).
  const EXEMPT = new Set([
    'POST /api/auth/login', 'GET /api/auth/me', 'POST /api/auth/logout', `POST ${CHANGE}`,
    // Cân cuộn Thổi: cửa của bộ chuyển cân, đứng TRƯỚC requireAuth, xác thực bằng khóa thiết bị — không có tài khoản người.
    'POST /api/scale-ingest/:code',
    // Tablet chấm công xin đăng ký + ảnh / tệp mở bằng link ký có hạn: cũng đứng trước requireAuth, không có tài khoản người.
    'POST /api/kiosk/register', 'POST /api/kiosk/register/claim', 'GET /api/hr/photos/raw/:id', 'GET /api/hr/leave-attachments/raw/:id',
  ]);
  // Cửa của thiết bị (khóa tablet, phiên máy chung): phiên đăng nhập của người bị bắt đổi mật khẩu không dùng được → 401.
  const DEVICE = /\/api\/(kiosk\/|station\/(?!open$))/;
  const routes = allRoutes().filter(([m, p]) => p.startsWith('/api/') && !EXEMPT.has(`${m} ${p}`));
  assert.ok(routes.length > 50, `phải quét được nhiều route, chỉ thấy ${routes.length}`);

  const bad = [];
  for (const [method, path] of routes) {
    // Thay tham số :id bằng uuid hợp lệ — chốt chặn phải xảy ra TRƯỚC khi chạm nghiệp vụ.
    const url = path.replace(/:[A-Za-z_]+/g, DUMMY);
    const r = await api(srv.base, token, method, url, method === 'GET' ? undefined : {});
    if (DEVICE.test(path)) { if (r.status !== 401) bad.push(`${method} ${path} → ${r.status}`); continue; }
    if (r.status !== 403 || r.body?.code !== 'PASSWORD_CHANGE_REQUIRED') {
      bad.push(`${method} ${path} → ${r.status} ${JSON.stringify(r.body)}`);
    }
  }
  assert.deepEqual(bad, [], `route chưa bị chặn:\n${bad.join('\n')}`);
});

test('vẫn gọi được /me, /logout và /change-password khi đang bị bắt đổi', async () => {
  const u = await makeRealUser({ mustChange: true });
  const { body: { token } } = await login(u.username, u.password);

  assert.equal((await api(srv.base, token, 'GET', '/api/auth/me')).status, 200);
  // change-password: gọi được (không bị 403 chặn); sai mật khẩu cũ thì 401 — không phải 403.
  const r = await api(srv.base, token, 'POST', CHANGE, { old_password: 'sai', new_password: 'Matkhau456' });
  assert.equal(r.status, 401, JSON.stringify(r.body));
  assert.equal((await api(srv.base, token, 'POST', '/api/auth/logout')).status, 200);
});

// ── 4. Route tự đổi mật khẩu ──────────────────────────────────────────────────
test('change-password cần đăng nhập', async () => {
  const r = await api(srv.base, null, 'POST', CHANGE, { old_password: 'a', new_password: 'Matkhau123' });
  assert.equal(r.status, 401);
});

test('change-password: sai mật khẩu cũ → 401, mật khẩu không đổi', async () => {
  const u = await makeRealUser();
  const { body: { token } } = await login(u.username, u.password);
  const r = await api(srv.base, token, 'POST', CHANGE, { old_password: 'saibet', new_password: 'Matkhau456' });
  assert.equal(r.status, 401, JSON.stringify(r.body));
  assert.equal((await login(u.username, u.password)).status, 200, 'mật khẩu cũ vẫn phải dùng được');
});

test('change-password: mật khẩu mới phải ≥ 8 ký tự và có cả chữ và số', async () => {
  const u = await makeRealUser();
  const { body: { token } } = await login(u.username, u.password);
  const reject = async (pw, vido) => {
    const r = await api(srv.base, token, 'POST', CHANGE, { old_password: u.password, new_password: pw });
    assert.equal(r.status, 400, `${vido}: phải bị từ chối, nhận ${r.status} ${JSON.stringify(r.body)}`);
  };
  await reject('Abc1234', 'chỉ 7 ký tự');
  await reject('abcdefgh', 'không có số');
  await reject('12345678', 'không có chữ');
  await reject('', 'để trống');
  assert.equal((await login(u.username, u.password)).status, 200, 'bị từ chối hết → mật khẩu cũ vẫn dùng được');
});

test('change-password: không cho đặt lại đúng mật khẩu cũ', async () => {
  const u = await makeRealUser();
  const { body: { token } } = await login(u.username, u.password);
  const r = await api(srv.base, token, 'POST', CHANGE, { old_password: u.password, new_password: u.password });
  assert.equal(r.status, 400, JSON.stringify(r.body));
});

test('change-password đúng: xoá cờ, thu hồi phiên cũ, đăng nhập được bằng mật khẩu mới', async () => {
  const u = await makeRealUser({ mustChange: true });
  const { body: { token } } = await login(u.username, u.password);
  const moi = 'Matkhaumoi123';

  const r = await api(srv.base, token, 'POST', CHANGE, { old_password: u.password, new_password: moi });
  assert.equal(r.status, 200, JSON.stringify(r.body));

  const { rows } = await db.query(`SELECT must_change_password FROM users WHERE id = $1`, [u.id]);
  assert.equal(rows[0].must_change_password, false, 'phải xoá cờ bắt đổi');

  // Phiên CŨ hết hiệu lực ngay (token_version tăng) — ai biết mật khẩu cũ cũng không dùng tiếp được.
  assert.equal((await api(srv.base, token, 'GET', '/api/auth/me')).status, 401);

  assert.equal((await login(u.username, u.password)).status, 401, 'mật khẩu cũ không còn vào được');
  const lai = await login(u.username, moi);
  assert.equal(lai.status, 200, JSON.stringify(lai.body));
  assert.equal(lai.body.user.must_change_password, false);

  // Và giờ gọi API nghiệp vụ bình thường được (không còn 403).
  const sp = await api(srv.base, lai.body.token, 'GET', '/api/products');
  assert.notEqual(sp.status, 403);
});
