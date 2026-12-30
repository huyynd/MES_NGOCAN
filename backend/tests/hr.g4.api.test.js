// [HR-G4] Đơn nghỉ API — 2026-10-26, CHƯA PHÁT HÀNH (file mới)
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const PHOTO_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'hr-g4-'));
process.env.PHOTO_STORE = 'local';
process.env.PHOTO_DIR = PHOTO_DIR;

const { prepareTestDb, startServer } = require('./helpers/db');
const { makeUser, makeUnit, makeEmployee, api } = require('./helpers/fixtures');
const db = require('../src/core/db');
const { processRecalcQueue } = require('../src/modules/hr/hrRecalc');

const ALLOW = 'ALLOW';
const FUT = (n) => { const d = new Date(Date.now() + n * 86400000); return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' }).format(d); };
const PDF = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(100)]);
let srv, xuong, to, leader, chief, hr, viewer, annual, sick, unpaid;

const mk = (who, body) => api(srv.base, who.token, 'POST', '/api/hr/leave-requests', body);
const act = (who, id, action, body) => api(srv.base, who.token, 'POST', `/api/hr/leave-requests/${id}/${action}`, body);
const lr = async (id) => (await db.query('SELECT * FROM leave_requests WHERE id = $1', [id])).rows[0];
/** Ngày làm việc (thứ 2–7) gần nhất sau n ngày */
function workday(n) { for (let k = n; ; k++) { const d = FUT(k); if (new Date(`${d}T00:00:00Z`).getUTCDay() !== 0) return d; } }

async function upload(who, id, buf, name = 'giay-kham.pdf', type = 'application/pdf') {
  const f = new FormData(); f.append('file', new Blob([buf], { type }), name);
  const res = await fetch(`${srv.base}/api/hr/leave-requests/${id}/attachments`, { method: 'POST', headers: { Authorization: `Bearer ${who.token}` }, body: f });
  return { status: res.status, body: await res.json().catch(() => null) };
}

before(async () => {
  await prepareTestDb(); srv = await startServer();
  xuong = await makeUnit({ kind: 'XUONG' }); to = await makeUnit({ parentId: xuong });
  leader = await makeUser({ permissions: { hr_leave: { view: ALLOW, create: ALLOW } } });
  chief = await makeUser({ permissions: { hr_leave: { view: ALLOW, create: ALLOW, approve: ALLOW } } });
  hr = await makeUser({ permissions: { hr_leave: { view: ALLOW, create: ALLOW, approve: ALLOW }, hr_all_units: { view: ALLOW } } });
  viewer = await makeUser({ permissions: { hr_leave: { view: ALLOW } } });
  await db.query('INSERT INTO org_unit_managers (user_id, org_unit_id) VALUES ($1, $2), ($3, $4)', [leader.id, to, chief.id, xuong]);
  const t = async (code) => (await db.query('SELECT id FROM leave_types WHERE code = $1', [code])).rows[0].id;
  annual = await t('PHEP_NAM'); sick = await t('OM'); unpaid = await t('KHONG_LUONG');
});
after(async () => { await srv.close(); await db.pool.end(); fs.rmSync(PHOTO_DIR, { recursive: true, force: true }); });

// ── T4 Tạo đơn ─────────────────────────────────────────────────────────
test('T4 trưởng tổ tạo đơn hộ → Chờ trưởng đơn vị, số ngày do server tính; trưởng xưởng nhận thông báo', async () => {
  const e = await makeEmployee({ orgUnitId: to });
  const d = workday(10);
  const r = await mk(leader, { employee_id: e, leave_type_id: annual, from_date: d, to_date: d, from_part: 'FULL', to_part: 'FULL', reason: 'Việc gia đình', days: 99 });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const x = await lr(r.body.id);
  assert.equal(x.status, 'Chờ trưởng đơn vị'); assert.equal(Number(x.days), 1); assert.equal(x.created_by, leader.id);
  const { rows } = await db.query(`SELECT 1 FROM notifications WHERE user_id = $1 AND ref_id = $2`, [chief.id, r.body.id]);
  assert.equal(rows.length, 1);
});

test('T4 trùng ngày với đơn khác → 409; sáng + chiều cùng ngày thì được', async () => {
  const e = await makeEmployee({ orgUnitId: to });
  const d = workday(12);
  const base = { employee_id: e, leave_type_id: annual, from_date: d, to_date: d, reason: 'x' };
  assert.equal((await mk(leader, { ...base, from_part: 'AM', to_part: 'AM' })).status, 201);
  assert.equal((await mk(leader, { ...base, from_part: 'PM', to_part: 'PM' })).status, 201);
  assert.equal((await mk(leader, { ...base, from_part: 'FULL', to_part: 'FULL' })).status, 409);
});

test('T4 Q2 hết phép năm → 400 (gợi ý nghỉ không lương); nghỉ không lương thì vẫn tạo được', async () => {
  const e = await makeEmployee({ orgUnitId: to });
  const d1 = workday(14); const d2 = workday(16);
  for (const year of new Set([d1, d2].map((d) => Number(d.slice(0, 4))))) await db.query(`INSERT INTO leave_balances (employee_id, year, leave_type_id, entitled) VALUES ($1, $2, $3, 1)`, [e, year, annual]);
  if (d1.slice(0, 4) !== d2.slice(0, 4)) return; // hai ngày rơi vào hai năm (cuối tháng 12): số dư tính riêng từng năm
  assert.equal((await mk(leader, { employee_id: e, leave_type_id: annual, from_date: d1, to_date: d1, reason: 'x' })).status, 201);
  const over = await mk(leader, { employee_id: e, leave_type_id: annual, from_date: d2, to_date: d2, reason: 'x' });
  assert.equal(over.status, 400); assert.match(over.body.message, /không lương/);
  assert.equal((await mk(leader, { employee_id: e, leave_type_id: unpaid, from_date: d2, to_date: d2, reason: 'x' })).status, 201);
});

test('T4 khoảng chỉ gồm Chủ nhật / lễ → 400; ngoài phạm vi (bật lọc) → 404; không quyền tạo → 403', async () => {
  const e = await makeEmployee({ orgUnitId: to });
  let sun = null;
  for (let k = 20; k < 27 && !sun; k++) if (new Date(`${FUT(k)}T00:00:00Z`).getUTCDay() === 0) sun = FUT(k);
  assert.equal((await mk(leader, { employee_id: e, leave_type_id: annual, from_date: sun, to_date: sun, reason: 'x' })).status, 400);
  assert.equal((await mk(viewer, { employee_id: e, leave_type_id: annual, from_date: workday(30), to_date: workday(30), reason: 'x' })).status, 403);
  const outsider = await makeEmployee({ orgUnitId: await makeUnit({ kind: 'XUONG' }) });
  await db.query(`UPDATE app_settings SET value = '1' WHERE key = 'hr_scope_by_unit'`);
  try {
    assert.equal((await mk(leader, { employee_id: outsider, leave_type_id: annual, from_date: workday(30), to_date: workday(30), reason: 'x' })).status, 404);
  } finally { await db.query(`UPDATE app_settings SET value = '0' WHERE key = 'hr_scope_by_unit'`); }
});

test('T4 Q3 nửa buổi vào ngày đã gán ca đêm → 400', async () => {
  const e = await makeEmployee({ orgUnitId: to });
  const d = workday(32);
  const { rows: [n] } = await db.query(`SELECT id FROM shifts WHERE shift_code = 'CA_DEM'`);
  await db.query('INSERT INTO shift_assignments (employee_id, work_date, shift_id) VALUES ($1, $2, $3)', [e, d, n.id]);
  const r = await mk(leader, { employee_id: e, leave_type_id: annual, from_date: d, to_date: d, from_part: 'AM', to_part: 'AM', reason: 'x' });
  assert.equal(r.status, 400); assert.match(r.body.message, /ca đêm/);
});

// ── T5 Duyệt ───────────────────────────────────────────────────────────
test('T5 trưởng xưởng duyệt → Đã duyệt → ngày công Nghỉ có phép; người tạo nhận thông báo; duyệt lại → 409', async () => {
  const e = await makeEmployee({ orgUnitId: to });
  const d = workday(3);
  const c = await mk(leader, { employee_id: e, leave_type_id: annual, from_date: d, to_date: d, reason: 'x' });
  assert.equal((await act(leader, c.body.id, 'approve')).status, 403, 'trưởng tổ không có quyền duyệt');
  const ok = await act(chief, c.body.id, 'approve');
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal((await lr(c.body.id)).status, 'Đã duyệt');
  // (ngày công của đơn được tính ngay sau duyệt — kiểm ở test "duyệt xong + worker" với ngày đã qua)
  const { rows: n } = await db.query(`SELECT 1 FROM notifications WHERE user_id = $1 AND ref_id = $2 AND type = 'leave_approved'`, [leader.id, c.body.id]);
  assert.equal(n.length, 1);
  assert.equal((await act(chief, c.body.id, 'approve')).status, 409);
});

test('T5 không tự duyệt đơn do mình tạo', async () => {
  const e = await makeEmployee({ orgUnitId: to });
  const d = workday(5);
  const c = await mk(chief, { employee_id: e, leave_type_id: annual, from_date: d, to_date: d, reason: 'x' });
  assert.equal((await act(chief, c.body.id, 'approve')).status, 403);
});

test('T5 Q6 loại cần giấy: chưa có đính kèm → duyệt 409; bổ sung PDF → duyệt được → Chờ nhân sự nếu loại cần nhân sự duyệt cuối', async () => {
  await db.query(`UPDATE leave_types SET requires_hr_approval = true WHERE id = $1`, [sick]);
  try {
    const e = await makeEmployee({ orgUnitId: to });
    const d = workday(6);
    const c = await mk(leader, { employee_id: e, leave_type_id: sick, from_date: d, to_date: d, reason: 'Ốm' });
    assert.equal(c.status, 201, JSON.stringify(c.body));
    assert.equal((await act(chief, c.body.id, 'approve')).status, 409);
    const bad = await upload(leader, c.body.id, Buffer.from('<html>'), 'x.html', 'text/html');
    assert.equal(bad.status, 400);
    const up = await upload(leader, c.body.id, PDF);
    assert.equal(up.status, 201, JSON.stringify(up.body));
    assert.equal((await act(chief, c.body.id, 'approve')).status, 200);
    assert.equal((await lr(c.body.id)).status, 'Chờ nhân sự');
    assert.equal((await act(chief, c.body.id, 'hr-approve')).status, 403, 'trưởng xưởng không duyệt cuối được');
    assert.equal((await act(hr, c.body.id, 'hr-approve')).status, 200);
    assert.equal((await lr(c.body.id)).status, 'Đã duyệt');
    const url = await api(srv.base, chief.token, 'GET', `/api/hr/leave-attachments/${up.body.id}/url`);
    assert.equal(url.status, 200);
    const raw = await fetch(srv.base + url.body.url);
    assert.equal(raw.status, 200); assert.equal(raw.headers.get('content-type'), 'application/pdf');
  } finally { await db.query(`UPDATE leave_types SET requires_hr_approval = false WHERE id = $1`, [sick]); }
});

test('T5 từ chối cần lý do; người tạo hủy được đơn đang chờ; người khác không hủy được', async () => {
  const e = await makeEmployee({ orgUnitId: to });
  const a = await mk(leader, { employee_id: e, leave_type_id: annual, from_date: workday(40), to_date: workday(40), reason: 'x' });
  assert.equal((await act(chief, a.body.id, 'reject', {})).status, 400);
  assert.equal((await act(chief, a.body.id, 'reject', { reject_reason: 'Đang cao điểm' })).status, 200);
  assert.equal((await lr(a.body.id)).status, 'Từ chối');
  const b = await mk(leader, { employee_id: e, leave_type_id: annual, from_date: workday(42), to_date: workday(42), reason: 'x' });
  assert.equal((await act(chief, b.body.id, 'cancel')).status, 403);
  assert.equal((await act(leader, b.body.id, 'cancel')).status, 200);
  assert.equal((await lr(b.body.id)).status, 'Đã hủy');
});

test('T5 Q5 hủy đơn ĐÃ DUYỆT: chỉ nhân sự, chỉ trước ngày nghỉ → hoàn số dư + tính lại', async () => {
  const e = await makeEmployee({ orgUnitId: to });
  const d = workday(8);
  const c = await mk(leader, { employee_id: e, leave_type_id: annual, from_date: d, to_date: d, reason: 'x' });
  await act(chief, c.body.id, 'approve');
  assert.equal((await act(leader, c.body.id, 'cancel')).status, 403);
  assert.equal((await act(hr, c.body.id, 'cancel')).status, 200);
  assert.equal((await lr(c.body.id)).status, 'Đã hủy');
  const past = await mk(leader, { employee_id: e, leave_type_id: annual, from_date: '2026-09-15', to_date: '2026-09-15', reason: 'x' });
  await act(chief, past.body.id, 'approve');
  assert.equal((await act(hr, past.body.id, 'cancel')).status, 409, 'ngày nghỉ đã qua → sửa công thay vì hủy');
});

// ── T6 Số dư ───────────────────────────────────────────────────────────
test('T6 số dư: được hưởng 12, đã dùng = đơn đã duyệt, chờ duyệt tách riêng; nhân sự chỉnh có lý do', async () => {
  const e = await makeEmployee({ orgUnitId: to });
  const year = Number(FUT(0).slice(0, 4));
  const d1 = workday(50); const d2 = workday(52);
  if (Number(d1.slice(0, 4)) !== year || Number(d2.slice(0, 4)) !== year) return; // cuối năm: bỏ qua
  const a = await mk(leader, { employee_id: e, leave_type_id: annual, from_date: d1, to_date: d1, reason: 'x' });
  await act(chief, a.body.id, 'approve');
  await mk(leader, { employee_id: e, leave_type_id: annual, from_date: d2, to_date: d2, from_part: 'AM', to_part: 'AM', reason: 'x' });
  const b = await api(srv.base, chief.token, 'GET', `/api/hr/leave-balances?year=${year}&employee_id=${e}`);
  assert.equal(b.status, 200);
  const row = b.body.data.find((x) => x.leave_type_id === annual);
  assert.equal(row.entitled, 12); assert.equal(row.used, 1); assert.equal(row.pending, 0.5); assert.equal(row.remaining, 11);
  assert.equal((await api(srv.base, chief.token, 'PUT', `/api/hr/leave-balances/${e}/${year}/${annual}`, { adjusted: 2, reason: 'x' })).status, 403);
  assert.equal((await api(srv.base, hr.token, 'PUT', `/api/hr/leave-balances/${e}/${year}/${annual}`, { adjusted: 2 })).status, 400);
  assert.equal((await api(srv.base, hr.token, 'PUT', `/api/hr/leave-balances/${e}/${year}/${annual}`, { adjusted: 2, reason: 'Thưởng thâm niên' })).status, 200);
  const b2 = await api(srv.base, chief.token, 'GET', `/api/hr/leave-balances?year=${year}&employee_id=${e}`);
  assert.equal(b2.body.data.find((x) => x.leave_type_id === annual).remaining, 13);
});

// ── T7 Thông báo ───────────────────────────────────────────────────────
test('T7 thông báo: chỉ của mình, đánh dấu đã đọc', async () => {
  const n = await api(srv.base, chief.token, 'GET', '/api/notifications');
  assert.equal(n.status, 200);
  assert.ok(n.body.unread >= 1);
  const id = n.body.data[0].id;
  assert.equal((await api(srv.base, leader.token, 'POST', `/api/notifications/${id}/read`)).status, 404, 'không đọc được thông báo của người khác');
  assert.equal((await api(srv.base, chief.token, 'POST', `/api/notifications/${id}/read`)).status, 200);
  assert.equal((await api(srv.base, chief.token, 'POST', '/api/notifications/read-all')).status, 200);
  assert.equal((await api(srv.base, chief.token, 'GET', '/api/notifications')).body.unread, 0);
});

test('T5 duyệt xong + worker → ngày công thật sự là Nghỉ có phép', async () => {
  const e = await makeEmployee({ orgUnitId: to });
  const c = await mk(leader, { employee_id: e, leave_type_id: annual, from_date: '2026-09-29', to_date: '2026-09-29', reason: 'x' });
  await act(chief, c.body.id, 'approve');
  await processRecalcQueue(db);
  const { rows: [x] } = await db.query(`SELECT status FROM attendance_days WHERE employee_id = $1 AND work_date = '2026-09-29'`, [e]);
  assert.equal(x.status, 'Nghỉ có phép');
});

test('T8 người chỉ có hr_leave.view đọc được loại nghỉ / nhân viên / đơn vị (cho form tạo đơn), không sửa được', async () => {
  for (const p of ['/api/hr/leave-types', '/api/hr/employees', '/api/hr/org-units']) {
    assert.equal((await api(srv.base, viewer.token, 'GET', p)).status, 200, p);
  }
  assert.equal((await api(srv.base, viewer.token, 'POST', '/api/hr/leave-types', { code: 'X', name: 'X' })).status, 403);
});
