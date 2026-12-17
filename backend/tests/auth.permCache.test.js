// P2-15 — CACHE QUYỀN theo vai trò, ĐỔI QUYỀN CÓ HIỆU LỰC NGAY. Plan: docs/ai/plans/2026-12-08-p2-15-cache-quyen.md
//
// Trước: MỌI request đọc toàn bộ bảng roles rồi tính quyền kế thừa. Nay cache theo role_id, gắn với một
// "dấu phiên bản" của bảng roles lấy KÈM câu truy vấn user sẵn có.
// KHÔNG làm kiểu "xóa cache khi lưu quyền": cache nằm trong bộ nhớ TỪNG tiến trình — nếu PRD chạy nhiều
// tiến trình, thu hồi quyền ở tiến trình này thì tiến trình khác vẫn cho dùng quyền cũ (lỗ bảo mật).
// Test "sửa thẳng CSDL" dưới đây giả lập đúng tình huống đó: không qua API của tiến trình này.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { prepareTestDb, startServer } = require('./helpers/db');
const { makeUser, api } = require('./helpers/fixtures');
const db = require('../src/core/db');
const requireAuth = require('../src/core/requireAuth');

let srv, admin;
before(async () => { await prepareTestDb(); srv = await startServer(); admin = await makeUser({ isAdmin: true }); });
after(async () => { await srv.close(); await db.pool.end(); });

const roleOf = async (u) => (await db.query(`SELECT role_id FROM users WHERE id = $1`, [u.id])).rows[0].role_id;
const CO_QUYEN = { reports: { view: 'ALLOW' } };
const kpi = (u) => api(srv.base, u.token, 'GET', '/api/reports/kpi');   // cần reports.view (D11)

test('Cache trúng: nhiều request cùng vai trò → chỉ tính quyền 1 lần', async () => {
  const u = await makeUser({ permissions: CO_QUYEN });
  assert.equal((await kpi(u)).status, 200);
  const truoc = requireAuth._permCacheStats().computed;
  for (let i = 0; i < 5; i++) assert.equal((await kpi(u)).status, 200);
  assert.equal(requireAuth._permCacheStats().computed, truoc, 'vẫn tính lại quyền mỗi request — cache không có tác dụng');
});

test('Thu hồi quyền QUA API → request kế tiếp bị chặn NGAY', async () => {
  const u = await makeUser({ permissions: CO_QUYEN });
  assert.equal((await kpi(u)).status, 200);
  const r = await api(srv.base, admin.token, 'PUT', `/api/roles/${await roleOf(u)}/permissions`, { permissions: {} });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal((await kpi(u)).status, 403, 'thu hồi quyền mà vẫn dùng được — cache cũ');
});

test('Sửa quyền THẲNG TRONG CSDL (như tiến trình khác lưu) → hiệu lực NGAY ở tiến trình này', async () => {
  const u = await makeUser({ permissions: CO_QUYEN });
  assert.equal((await kpi(u)).status, 200);
  await db.query(`UPDATE roles SET permissions = '{}'::jsonb WHERE id = $1`, [await roleOf(u)]);
  assert.equal((await kpi(u)).status, 403, 'tiến trình khác thu hồi quyền mà tiến trình này vẫn cho dùng');
  // và cấp lại cũng có hiệu lực ngay
  await db.query(`UPDATE roles SET permissions = $1::jsonb WHERE id = $2`, [JSON.stringify(CO_QUYEN), await roleOf(u)]);
  assert.equal((await kpi(u)).status, 200, 'cấp lại quyền mà chưa có hiệu lực');
});

test('Sửa vai trò CHA → vai trò CON (kế thừa) đổi theo ngay', async () => {
  const cha = await makeUser({ permissions: CO_QUYEN });
  const con = await makeUser({ permissions: {} });
  const roleCha = await roleOf(cha);
  await db.query(`UPDATE roles SET parent_id = $1 WHERE id = $2`, [roleCha, await roleOf(con)]);
  assert.equal((await kpi(con)).status, 200, 'tiền đề: con kế thừa quyền của cha');
  await db.query(`UPDATE roles SET permissions = '{}'::jsonb WHERE id = $1`, [roleCha]);
  assert.equal((await kpi(con)).status, 403, 'cha bị thu hồi mà con vẫn giữ quyền kế thừa — cache cũ');
});

test('Xóa mềm vai trò CHA → con mất quyền kế thừa ngay', async () => {
  const cha = await makeUser({ permissions: CO_QUYEN });
  const con = await makeUser({ permissions: {} });
  const roleCha = await roleOf(cha);
  await db.query(`UPDATE roles SET parent_id = $1 WHERE id = $2`, [roleCha, await roleOf(con)]);
  assert.equal((await kpi(con)).status, 200);
  await db.query(`UPDATE roles SET is_deleted = TRUE WHERE id = $1`, [roleCha]);
  assert.equal((await kpi(con)).status, 403, 'vai trò cha đã xóa mà con vẫn giữ quyền');
});

test('Quyền RIÊNG của user (không qua vai trò) vẫn hiệu lực ngay — không bị cache', async () => {
  const u = await makeUser({ permissions: {} });
  assert.equal((await kpi(u)).status, 403);
  await db.query(`UPDATE users SET permissions = $1::jsonb WHERE id = $2`, [JSON.stringify(CO_QUYEN), u.id]);
  assert.equal((await kpi(u)).status, 200, 'quyền riêng của user không có hiệu lực ngay');
});
