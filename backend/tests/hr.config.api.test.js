// [HR-G1] Module Chấm công — 2026-10-22, CHƯA PHÁT HÀNH (file mới)
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { prepareTestDb, startServer } = require('./helpers/db');
const { makeUser, makeUnit, makeEmployee, api, uid } = require('./helpers/fixtures');
const db = require('../src/core/db');

const ALLOW = 'ALLOW';
let srv, admin, cfgUser, viewer, noPerm;

before(async () => {
  await prepareTestDb(); srv = await startServer();
  admin = await makeUser({ isAdmin: true });
  cfgUser = await makeUser({ permissions: { hr_config: { view: ALLOW, edit: ALLOW }, hr_all_units: { view: ALLOW } } });
  viewer = await makeUser({ permissions: { hr_config: { view: ALLOW } } });
  noPerm = await makeUser();
});
after(async () => {
  await db.query(`INSERT INTO app_settings (key, value) VALUES ('hr_scope_by_unit', '0')
                  ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`);
  await srv.close(); await db.pool.end();
});

const auditCount = async (entity, entityId, action) => (await db.query(
  `SELECT count(*)::int n FROM hr_audit_logs WHERE entity = $1 AND entity_id = $2 AND action = $3`,
  [entity, String(entityId), action])).rows[0].n;

// ── Phân quyền chức năng ───────────────────────────────────────────────
test('không có quyền hr_config → 403; chỉ có view → đọc được nhưng không sửa được', async () => {
  assert.equal((await api(srv.base, noPerm.token, 'GET', '/api/hr/org-units')).status, 403);
  assert.equal((await api(srv.base, viewer.token, 'GET', '/api/hr/org-units')).status, 200);
  const r = await api(srv.base, viewer.token, 'POST', '/api/hr/org-units', { code: `X${uid()}`, name: 'X', kind: 'XUONG' });
  assert.equal(r.status, 403);
});

test('thiếu token → 401', async () => {
  assert.equal((await api(srv.base, null, 'GET', '/api/hr/org-units')).status, 401);
});

// ── Đơn vị / tổ ────────────────────────────────────────────────────────
test('tạo xưởng + tổ con, có audit; tổ bắt buộc có đơn vị cha', async () => {
  const x = await api(srv.base, cfgUser.token, 'POST', '/api/hr/org-units', { code: `X${uid()}`, name: 'Xưởng thử', kind: 'XUONG' });
  assert.equal(x.status, 201, JSON.stringify(x.body));
  assert.equal(await auditCount('org_unit', x.body.id, 'create'), 1);
  const noParent = await api(srv.base, cfgUser.token, 'POST', '/api/hr/org-units', { code: `T${uid()}`, name: 'Tổ mồ côi', kind: 'TO' });
  assert.equal(noParent.status, 400);
  const t = await api(srv.base, cfgUser.token, 'POST', '/api/hr/org-units',
    { code: `T${uid()}`, name: 'Tổ thử', kind: 'TO', parent_id: x.body.id });
  assert.equal(t.status, 201);
});

test('không cho đặt cha tạo vòng lặp (xưởng làm con của tổ con của nó)', async () => {
  const x = await makeUnit({ kind: 'XUONG' });
  const t = await makeUnit({ parentId: x });
  const r = await api(srv.base, cfgUser.token, 'PUT', `/api/hr/org-units/${x}`, { parent_id: t });
  assert.equal(r.status, 400);
});

test('mã đơn vị trùng → 400 tiếng Việt', async () => {
  const code = `D${uid()}`;
  await api(srv.base, cfgUser.token, 'POST', '/api/hr/org-units', { code, name: 'A', kind: 'XUONG' });
  const r = await api(srv.base, cfgUser.token, 'POST', '/api/hr/org-units', { code, name: 'B', kind: 'XUONG' });
  assert.equal(r.status, 400);
  assert.match(r.body.message, /đã tồn tại/);
});

test('gán trưởng đơn vị (thay toàn bộ danh sách), có audit', async () => {
  const x = await makeUnit({ kind: 'XUONG' });
  const r = await api(srv.base, cfgUser.token, 'PUT', `/api/hr/org-units/${x}/managers`, { user_ids: [viewer.id] });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const { rows } = await db.query('SELECT user_id FROM org_unit_managers WHERE org_unit_id = $1', [x]);
  assert.deepEqual(rows.map((m) => m.user_id), [viewer.id]);
  assert.equal(await auditCount('org_unit', x, 'set_managers'), 1);
});

// ── Ca làm ─────────────────────────────────────────────────────────────
test('tạo ca qua đêm kèm 2 khung nghỉ; sửa khung nghỉ thay toàn bộ; có audit', async () => {
  const c = await api(srv.base, cfgUser.token, 'POST', '/api/hr/shifts', {
    shift_code: `S${uid()}`, name: 'Ca đêm thử', start_time: '19:00', end_time: '07:00', overnight: true,
    required_minutes: 600, breaks: [{ start_time: '23:00', end_time: '00:00' }, { start_time: '03:00', end_time: '04:00' }],
  });
  assert.equal(c.status, 201, JSON.stringify(c.body));
  assert.equal(c.body.breaks.length, 2);
  const u = await api(srv.base, cfgUser.token, 'PUT', `/api/hr/shifts/${c.body.id}`,
    { late_grace_min: 10, breaks: [{ start_time: '00:00', end_time: '02:00' }] });
  assert.equal(u.status, 200, JSON.stringify(u.body));
  assert.equal(u.body.late_grace_min, 10);
  assert.deepEqual(u.body.breaks.map((b) => b.start_time), ['00:00:00']);
  assert.equal(await auditCount('shift', c.body.id, 'update'), 1);
});

test('ca: giờ sai định dạng hoặc ca ngày có giờ kết thúc trước giờ bắt đầu → 400', async () => {
  const bad = await api(srv.base, cfgUser.token, 'POST', '/api/hr/shifts',
    { shift_code: `S${uid()}`, name: 'Sai', start_time: '25:00', end_time: '07:00' });
  assert.equal(bad.status, 400);
  const notOvernight = await api(srv.base, cfgUser.token, 'POST', '/api/hr/shifts',
    { shift_code: `S${uid()}`, name: 'Sai', start_time: '19:00', end_time: '07:00', overnight: false });
  assert.equal(notOvernight.status, 400);
});

// ── Loại nghỉ / ngày lễ ────────────────────────────────────────────────
test('loại nghỉ mặc định có phép năm 12 ngày; ngày lễ thêm/xóa được, trùng ngày → 400', async () => {
  const lt = await api(srv.base, viewer.token, 'GET', '/api/hr/leave-types');
  assert.equal(lt.status, 200);
  assert.equal(Number(lt.body.find((t) => t.code === 'PHEP_NAM').annual_days), 12);
  const day = `2099-0${1 + Math.floor(Math.random() * 9)}-1${Math.floor(Math.random() * 9)}`;
  await db.query('DELETE FROM holidays WHERE date = $1', [day]);
  const h = await api(srv.base, cfgUser.token, 'POST', '/api/hr/holidays', { date: day, name: 'Lễ thử' });
  assert.equal(h.status, 201, JSON.stringify(h.body));
  assert.equal((await api(srv.base, cfgUser.token, 'POST', '/api/hr/holidays', { date: day, name: 'Trùng' })).status, 400);
  assert.equal((await api(srv.base, cfgUser.token, 'DELETE', `/api/hr/holidays/${h.body.id}`)).status, 200);
});

// ── PIN nhân viên (admin tự nhập mã 6 số) ──────────────────────────────
const PIN = ['24', '68', '13'].join('');
test('đặt PIN: chỉ admin, không trả lại PIN, DB chỉ lưu hash, mở khóa lượt sai, audit không chứa PIN', async () => {
  const emp = await makeEmployee({ orgUnitId: await makeUnit({ kind: 'XUONG' }) });
  await db.query(`UPDATE employees SET pin_failed_count = 4, pin_locked_until = now() + interval '1 hour' WHERE id = $1`, [emp]);
  assert.equal((await api(srv.base, cfgUser.token, 'POST', `/api/hr/employees/${emp}/pin`, { pin: '123456' })).status, 400, 'mã quá dễ đoán');
  const r = await api(srv.base, cfgUser.token, 'POST', `/api/hr/employees/${emp}/pin`, { pin: PIN });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.ok(!JSON.stringify(r.body).includes(PIN));
  const { rows: [e] } = await db.query('SELECT pin_hash, pin_failed_count, pin_locked_until FROM employees WHERE id = $1', [emp]);
  assert.ok(e.pin_hash && !e.pin_hash.includes(PIN));
  assert.equal(e.pin_failed_count, 0);
  assert.equal(e.pin_locked_until, null);
  const { rows: logs } = await db.query(`SELECT before, after FROM hr_audit_logs WHERE entity = 'employee' AND entity_id = $1`, [emp]);
  assert.equal(logs.length, 1);
  assert.ok(!JSON.stringify(logs).includes(PIN));
});

test('danh sách nhân viên HR: có has_pin, không có pin_hash', async () => {
  const emp = await makeEmployee({ orgUnitId: await makeUnit({ kind: 'XUONG' }) });
  await api(srv.base, cfgUser.token, 'POST', `/api/hr/employees/${emp}/pin`, { pin: PIN });
  const r = await api(srv.base, cfgUser.token, 'GET', '/api/hr/employees');
  assert.equal(r.status, 200);
  const row = r.body.find((e) => e.id === emp);
  assert.equal(row.has_pin, true);
  assert.ok(!('pin_hash' in row));
});

// ── Phạm vi theo đơn vị (bật hr_scope_by_unit) ─────────────────────────
test('bật lọc theo tổ: trưởng xưởng Thổi KHÔNG xem được nhân viên xưởng Cắt, không mở khóa PIN được (404), không đặt PIN (403)', async () => {
  const thoi = await makeUnit({ kind: 'XUONG', name: 'Thổi test' });
  const cat = await makeUnit({ kind: 'XUONG', name: 'Cắt test' });
  const empThoi = await makeEmployee({ orgUnitId: await makeUnit({ parentId: thoi }) });
  const empCat = await makeEmployee({ orgUnitId: cat });
  const leader = await makeUser({ permissions: { hr_config: { view: ALLOW, edit: ALLOW } } });
  await db.query('INSERT INTO org_unit_managers (user_id, org_unit_id) VALUES ($1, $2)', [leader.id, thoi]);
  await db.query(`INSERT INTO app_settings (key, value) VALUES ('hr_scope_by_unit', '1')
                  ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`);
  try {
    const list = await api(srv.base, leader.token, 'GET', '/api/hr/employees');
    const ids = list.body.map((e) => e.id);
    assert.ok(ids.includes(empThoi));
    assert.ok(!ids.includes(empCat));
    assert.equal((await api(srv.base, leader.token, 'POST', `/api/hr/employees/${empCat}/pin/unlock`)).status, 404);
    assert.equal((await api(srv.base, leader.token, 'POST', `/api/hr/employees/${empThoi}/pin/unlock`)).status, 200);
    assert.equal((await api(srv.base, leader.token, 'POST', `/api/hr/employees/${empThoi}/pin`, { pin: PIN })).status, 403);
  } finally {
    await db.query(`UPDATE app_settings SET value = '0' WHERE key = 'hr_scope_by_unit'`);
  }
});

test('chuyển nhân viên sang tổ khác, có audit; tổ không tồn tại → 400', async () => {
  const a = await makeUnit({ kind: 'XUONG' }); const b = await makeUnit({ kind: 'XUONG' });
  const emp = await makeEmployee({ orgUnitId: a });
  const r = await api(srv.base, admin.token, 'PUT', `/api/hr/employees/${emp}/org-unit`, { org_unit_id: b });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(await auditCount('employee', emp, 'move_unit'), 1);
  const bad = await api(srv.base, admin.token, 'PUT', `/api/hr/employees/${emp}/org-unit`,
    { org_unit_id: '00000000-0000-0000-0000-000000000000' });
  assert.equal(bad.status, 400);
});

// ── Sửa theo review 2026-10-22 ─────────────────────────────────────────
const setScope = (on) => db.query(`INSERT INTO app_settings (key, value) VALUES ('hr_scope_by_unit', $1)
  ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [on ? '1' : '0']);

test('#1 #2 chỉ admin / hr_all_units được sửa cây đơn vị và gán quản lý', async () => {
  const leader = await makeUser({ permissions: { hr_config: { view: ALLOW, edit: ALLOW } } });
  const x = await makeUnit({ kind: 'XUONG' });
  assert.equal((await api(srv.base, leader.token, 'PUT', `/api/hr/org-units/${x}/managers`, { user_ids: [leader.id] })).status, 403);
  assert.equal((await api(srv.base, leader.token, 'PUT', `/api/hr/org-units/${x}`, { name: 'Đổi' })).status, 403);
  assert.equal((await api(srv.base, leader.token, 'POST', '/api/hr/org-units', { code: `Z${uid()}`, name: 'Z', kind: 'XUONG' })).status, 403);
});

test('#3 chuyển nhân viên: tổ trưởng → 403; tổ ngừng hoạt động → 400', async () => {
  const thoi = await makeUnit({ kind: 'XUONG' }); const cat = await makeUnit({ kind: 'XUONG' });
  const t1 = await makeUnit({ parentId: thoi }); const t2 = await makeUnit({ parentId: thoi });
  const emp = await makeEmployee({ orgUnitId: t1 });
  const leader = await makeUser({ permissions: { hr_config: { view: ALLOW, edit: ALLOW } } });
  await db.query('INSERT INTO org_unit_managers (user_id, org_unit_id) VALUES ($1, $2)', [leader.id, thoi]);
  for (const to of [cat, t2]) { // từ 11/2026 chỉ admin / nhân sự xếp người vào tổ
    assert.equal((await api(srv.base, leader.token, 'PUT', `/api/hr/employees/${emp}/org-unit`, { org_unit_id: to })).status, 403);
  }
  assert.equal((await api(srv.base, admin.token, 'PUT', `/api/hr/employees/${emp}/org-unit`, { org_unit_id: t2 })).status, 200);
  await db.query(`UPDATE org_units SET status = 'Không hoạt động' WHERE id = $1`, [t1]);
  assert.equal((await api(srv.base, admin.token, 'PUT', `/api/hr/employees/${emp}/org-unit`, { org_unit_id: t1 })).status, 400);
});

test('#4 người chỉ có hr_config:edit lấy được danh sách tài khoản để gán quản lý (chỉ id, tên)', async () => {
  const r = await api(srv.base, cfgUser.token, 'GET', '/api/hr/assignable-users');
  assert.equal(r.status, 200);
  assert.ok(r.body.length > 0);
  assert.deepEqual(Object.keys(r.body[0]).sort(), ['id', 'name', 'username']);
  assert.equal((await api(srv.base, viewer.token, 'GET', '/api/hr/assignable-users')).status, 403);
});

test('#7 cha phải là Xưởng/Phòng; Tổ không có con; đơn vị có con không đổi được thành Tổ', async () => {
  const x = await makeUnit({ kind: 'XUONG' }); const t = await makeUnit({ parentId: x });
  const toUnderTo = await api(srv.base, cfgUser.token, 'POST', '/api/hr/org-units', { code: `T${uid()}`, name: 'Tổ con', kind: 'TO', parent_id: t });
  assert.equal(toUnderTo.status, 400);
  assert.equal((await api(srv.base, cfgUser.token, 'PUT', `/api/hr/org-units/${x}`, { kind: 'TO', parent_id: await makeUnit({ kind: 'XUONG' }) })).status, 400);
});

test('#8 ngày lễ trùng (kể cả gửi đồng thời) → thông báo đúng ngữ cảnh', async () => {
  const day = `2098-0${1 + Math.floor(Math.random() * 9)}-1${Math.floor(Math.random() * 9)}`;
  await db.query('DELETE FROM holidays WHERE date = $1', [day]);
  const rs = await Promise.all([1, 2, 3].map(() => api(srv.base, cfgUser.token, 'POST', '/api/hr/holidays', { date: day, name: 'Lễ' })));
  assert.equal(rs.filter((r) => r.status === 201).length, 1);
  for (const r of rs.filter((x) => x.status !== 201)) {
    assert.equal(r.status, 400);
    assert.match(r.body.message, /ngày lễ/);
  }
});

test('#9 ca: khung nghỉ chồng lấn → 400; tự nhận ca phải nhập đủ cả 2 mốc', async () => {
  const base = { shift_code: `S${uid()}`, name: 'Ca', start_time: '08:00', end_time: '17:00' };
  const overlap = await api(srv.base, cfgUser.token, 'POST', '/api/hr/shifts',
    { ...base, breaks: [{ start_time: '12:00', end_time: '13:00' }, { start_time: '12:30', end_time: '13:30' }] });
  assert.equal(overlap.status, 400);
  const nightOverlap = await api(srv.base, cfgUser.token, 'POST', '/api/hr/shifts',
    { ...base, shift_code: `S${uid()}`, start_time: '19:00', end_time: '07:00', overnight: true,
      breaks: [{ start_time: '23:30', end_time: '00:30' }, { start_time: '00:00', end_time: '01:00' }] });
  assert.equal(nightOverlap.status, 400);
  const half = await api(srv.base, cfgUser.token, 'POST', '/api/hr/shifts', { ...base, shift_code: `S${uid()}`, auto_detect_from: '05:00' });
  assert.equal(half.status, 400);
});
