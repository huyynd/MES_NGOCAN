// [HR-G3] Tính công — 2026-10-23, CHƯA PHÁT HÀNH (file mới)
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const PHOTO_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'hr-g3-'));
process.env.PHOTO_STORE = 'local';
process.env.PHOTO_DIR = PHOTO_DIR;
process.env.KIOSK_IDENTIFY_PER_MIN = '10000';

const { prepareTestDb, startServer } = require('./helpers/db');
const { makeUser, makeUnit, makeEmployee, api, uid } = require('./helpers/fixtures');
const db = require('../src/core/db');
const { hashPassword } = require('../src/modules/auth/authController');
const { makeDevice, kiosk, punchForm } = require('./helpers/kiosk');
const { recalcRange } = require('../src/modules/hr/hrRecalc');

const ALLOW = 'ALLOW';
const PIN = ['24', '68', '13'].join('');
const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBPVP8 '), Buffer.alloc(200)]);
const D = '2026-09-15'; // thứ Ba, đã qua
let srv, unit, other, leader, approver, viewer, hr, dayShift, nightShift;

const vn = (date, hhmm, plus = 0) => new Date(Date.parse(`${date}T${hhmm}:00+07:00`) + plus * 86400000);
async function punch(e, at, extra = {}) {
  const { rows: [p] } = await db.query(
    `INSERT INTO attendance_punches (employee_id, punched_at, direction, work_date, source, idempotency_key, pin_verified, needs_review, review_reason)
     VALUES ($1, $2, 'IN', ($2::timestamptz AT TIME ZONE 'Asia/Ho_Chi_Minh')::date, 'online', $3, true, $4, $5) RETURNING id`,
    [e, at, `g3-${uid()}${uid()}`, !!extra.needs_review, extra.needs_review ? 'test' : null]);
  return p.id;
}
const day = async (e, d = D) => (await db.query('SELECT * FROM attendance_days WHERE employee_id = $1 AND work_date = $2', [e, d])).rows[0];

before(async () => {
  await prepareTestDb(); srv = await startServer();
  unit = await makeUnit({ kind: 'XUONG' }); other = await makeUnit({ kind: 'XUONG' });
  const perms = { hr_attendance: { view: ALLOW, create: ALLOW, approve: ALLOW }, hr_photo: { view: ALLOW } };
  leader = await makeUser({ permissions: perms });
  // approver = trưởng xưởng: có thêm quyền duyệt sửa công (Q5); leader (trưởng tổ) thì không
  const corrPerms = { ...perms, hr_attendance: { ...perms.hr_attendance, approve_correction: ALLOW } };
  approver = await makeUser({ permissions: corrPerms });
  viewer = await makeUser({ permissions: { hr_attendance: { view: ALLOW } } });
  hr = await makeUser({ permissions: { ...corrPerms, hr_all_units: { view: ALLOW } } });
  await db.query('INSERT INTO org_unit_managers (user_id, org_unit_id) VALUES ($1, $2), ($3, $2)', [leader.id, unit, approver.id]);
  ({ rows: [{ id: dayShift }] } = await db.query(`SELECT id FROM shifts WHERE shift_code = 'CA_NGAY'`));
  ({ rows: [{ id: nightShift }] } = await db.query(`SELECT id FROM shifts WHERE shift_code = 'CA_DEM'`));
});
after(async () => {
  await db.query(`UPDATE app_settings SET value = '0' WHERE key = 'hr_scope_by_unit'`);
  await srv.close(); await db.pool.end(); fs.rmSync(PHOTO_DIR, { recursive: true, force: true });
});

// ── T3 Tính lại ────────────────────────────────────────────────────────
test('T3 recalc: ca ngày đủ công → attendance_days', async () => {
  const e = await makeEmployee({ orgUnitId: unit });
  await punch(e, vn(D, '07:56')); await punch(e, vn(D, '17:04'));
  await recalcRange(db, e, D, D);
  const r = await day(e);
  assert.equal(r.status, 'Đủ công'); assert.equal(r.worked_min, 480); assert.equal(r.shift_id, dayShift);
});

test('T3 recalc: tự nhận ca đêm theo giờ VÀO 18:55, RA 07:02 hôm sau thuộc ngày D', async () => {
  const e = await makeEmployee({ orgUnitId: unit });
  await punch(e, vn(D, '18:55')); await punch(e, vn(D, '07:02', 1));
  await recalcRange(db, e, D, '2026-09-16');
  const r = await day(e);
  assert.equal(r.shift_id, nightShift); assert.equal(r.worked_min, 600); assert.equal(r.status, 'Đủ công');
  assert.equal((await day(e, '2026-09-16')).status, 'Vắng không phép', 'lần RA 07:02 không bị tính sang ngày hôm sau');
});

test('T3 recalc: ngày làm việc không chấm → Vắng; Chủ nhật → Nghỉ; ngày lễ → Nghỉ lễ', async () => {
  const e = await makeEmployee({ orgUnitId: unit });
  await db.query(`INSERT INTO holidays (date, name) VALUES ('2026-09-02', 'Quốc khánh') ON CONFLICT (date) DO NOTHING`);
  await recalcRange(db, e, '2026-09-01', '2026-09-06');
  assert.equal((await day(e, '2026-09-01')).status, 'Vắng không phép');
  assert.equal((await day(e, '2026-09-02')).status, 'Nghỉ lễ');
  assert.equal((await day(e, '2026-09-06')).status, 'Nghỉ'); // Chủ nhật
});

test('T3 ngày đã chốt (locked) không bị tính lại', async () => {
  const e = await makeEmployee({ orgUnitId: unit });
  await db.query(`INSERT INTO attendance_days (employee_id, work_date, status, locked, worked_min) VALUES ($1, $2, 'Đủ công', true, 480)`, [e, D]);
  await recalcRange(db, e, D, D);
  const r = await day(e);
  assert.equal(r.status, 'Đủ công'); assert.equal(r.worked_min, 480);
});

test('T3 chấm qua kiosk → có ngày công của hôm nay ngay', async () => {
  const d = await makeDevice(unit, 0);
  const e = await makeEmployee({ orgUnitId: unit });
  await db.query(`UPDATE employees SET pin_hash = $1, face_consent_at = now(), face_consent_version = '2026-10-23' WHERE id = $2`, [hashPassword(PIN), e]);
  const s = await kiosk(srv.base, d.token, 'POST', '/api/kiosk/identify', { employee_id: e, pin: PIN });
  const r = await kiosk(srv.base, d.token, 'POST', '/api/kiosk/punch', punchForm({ session: s.body.session, idempotency_key: `k-${uid()}${uid()}` }, WEBP));
  assert.equal(r.status, 201);
  const { rows } = await db.query('SELECT status FROM attendance_days WHERE employee_id = $1 AND work_date = $2', [e, r.body.work_date]);
  assert.equal(rows.length, 1);
});

// ── T4 Phân ca ─────────────────────────────────────────────────────────
test('T4 gán ca đêm cho 1 ngày → tính theo ca đêm; ngoài phạm vi → 404 (khi bật lọc)', async () => {
  const e = await makeEmployee({ orgUnitId: unit });
  await punch(e, vn(D, '19:30')); await punch(e, vn(D, '07:00', 1));
  const r = await api(srv.base, hr.token, 'PUT', '/api/hr/shift-assignments', { items: [{ employee_id: e, work_date: D, shift_id: nightShift }] });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const x = await day(e);
  assert.equal(x.shift_id, nightShift); assert.equal(x.late_min, 30);
  const outsider = await makeEmployee({ orgUnitId: other });
  await db.query(`UPDATE app_settings SET value = '1' WHERE key = 'hr_scope_by_unit'`);
  try {
    const bad = await api(srv.base, leader.token, 'PUT', '/api/hr/shift-assignments', { items: [{ employee_id: outsider, work_date: D, shift_id: nightShift }] });
    assert.equal(bad.status, 404);
  } finally { await db.query(`UPDATE app_settings SET value = '0' WHERE key = 'hr_scope_by_unit'`); }
});

test('T4 bỏ gán ca → quay lại tự nhận', async () => {
  const e = await makeEmployee({ orgUnitId: unit });
  await punch(e, vn(D, '08:00')); await punch(e, vn(D, '17:00'));
  await api(srv.base, hr.token, 'PUT', '/api/hr/shift-assignments', { items: [{ employee_id: e, work_date: D, shift_id: nightShift }] });
  const r = await api(srv.base, hr.token, 'PUT', '/api/hr/shift-assignments', { items: [{ employee_id: e, work_date: D, shift_id: null }] });
  assert.equal(r.status, 200);
  assert.equal((await day(e)).shift_id, dayShift);
});

// ── T5 Duyệt lần chấm cần xác nhận ─────────────────────────────────────
test('T5 duyệt lần chấm cần xác nhận → tính công; duyệt lại → 409; không quyền approve → 403', async () => {
  const e = await makeEmployee({ orgUnitId: unit });
  const pin = await punch(e, vn(D, '08:00'), { needs_review: true }); await punch(e, vn(D, '17:00'));
  await recalcRange(db, e, D, D);
  assert.equal((await day(e)).status, 'Chờ xác nhận');
  const pending = await api(srv.base, leader.token, 'GET', `/api/hr/punch-reviews/pending?from=2026-09-01&to=2026-09-30`);
  assert.ok(pending.body.data.some((x) => x.id === pin));
  assert.equal((await api(srv.base, viewer.token, 'POST', `/api/hr/punches/${pin}/review`, { decision: 'accept' })).status, 403);
  const r = await api(srv.base, leader.token, 'POST', `/api/hr/punches/${pin}/review`, { decision: 'accept', reason: 'Đã đối chiếu ảnh' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal((await day(e)).status, 'Đủ công');
  assert.equal((await api(srv.base, leader.token, 'POST', `/api/hr/punches/${pin}/review`, { decision: 'reject', reason: 'Đổi ý' })).status, 409);
});

test('T5 từ chối bắt buộc có lý do', async () => {
  const e = await makeEmployee({ orgUnitId: unit });
  const pin = await punch(e, vn(D, '08:00'), { needs_review: true });
  assert.equal((await api(srv.base, leader.token, 'POST', `/api/hr/punches/${pin}/review`, { decision: 'reject' })).status, 400);
});

// ── T6 Sửa công ────────────────────────────────────────────────────────
test('T6 quên chấm RA: trưởng tổ tạo → người khác duyệt → đủ công; lần chấm gốc không đổi', async () => {
  const e = await makeEmployee({ orgUnitId: unit });
  await punch(e, vn(D, '07:58'));
  await recalcRange(db, e, D, D);
  assert.equal((await day(e)).status, 'Thiếu giờ ra');
  const c = await api(srv.base, leader.token, 'POST', '/api/hr/corrections',
    { employee_id: e, work_date: D, kind: 'add_out', new_time: vn(D, '17:00').toISOString(), reason: 'Quên chấm ra, trưởng tổ xác nhận' });
  assert.equal(c.status, 201, JSON.stringify(c.body));
  assert.equal((await day(e)).status, 'Thiếu giờ ra', 'chưa duyệt thì chưa tính');
  const self = await api(srv.base, leader.token, 'POST', `/api/hr/corrections/${c.body.id}/approve`);
  assert.equal(self.status, 403);
  const ok = await api(srv.base, approver.token, 'POST', `/api/hr/corrections/${c.body.id}/approve`);
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal((await day(e)).status, 'Đủ công');
  const { rows } = await db.query('SELECT count(*)::int n FROM attendance_punches WHERE employee_id = $1', [e]);
  assert.equal(rows[0].n, 1);
  assert.equal((await api(srv.base, approver.token, 'POST', `/api/hr/corrections/${c.body.id}/reject`, { reject_reason: 'x' })).status, 409);
});

test('T6 giờ bổ sung cách xa ngày công > 1 ngày → 400; thiếu lý do → 400', async () => {
  const e = await makeEmployee({ orgUnitId: unit });
  const far = await api(srv.base, leader.token, 'POST', '/api/hr/corrections',
    { employee_id: e, work_date: D, kind: 'add_in', new_time: vn(D, '08:00', 3).toISOString(), reason: 'x' });
  assert.equal(far.status, 400);
  const noReason = await api(srv.base, leader.token, 'POST', '/api/hr/corrections',
    { employee_id: e, work_date: D, kind: 'add_in', new_time: vn(D, '08:00').toISOString(), reason: ' ' });
  assert.equal(noReason.status, 400);
});

test('T6 bỏ 1 lần chấm sai: lần chấm phải thuộc đúng nhân viên', async () => {
  const e = await makeEmployee({ orgUnitId: unit }); const e2 = await makeEmployee({ orgUnitId: unit });
  const wrong = await punch(e2, vn(D, '20:00'));
  const r = await api(srv.base, leader.token, 'POST', '/api/hr/corrections',
    { employee_id: e, work_date: D, kind: 'ignore_punch', punch_id: wrong, reason: 'Chấm nhầm' });
  assert.equal(r.status, 400);
});

test('T6 từ chối cần lý do; người tạo hủy được khi còn chờ', async () => {
  const e = await makeEmployee({ orgUnitId: unit });
  const mk = () => api(srv.base, leader.token, 'POST', '/api/hr/corrections',
    { employee_id: e, work_date: D, kind: 'add_in', new_time: vn(D, '08:00').toISOString(), reason: 'Quên chấm vào' });
  const a = await mk();
  assert.equal((await api(srv.base, approver.token, 'POST', `/api/hr/corrections/${a.body.id}/reject`, {})).status, 400);
  assert.equal((await api(srv.base, approver.token, 'POST', `/api/hr/corrections/${a.body.id}/reject`, { reject_reason: 'Không đúng' })).status, 200);
  const b = await mk();
  assert.equal((await api(srv.base, approver.token, 'POST', `/api/hr/corrections/${b.body.id}/cancel`)).status, 403);
  assert.equal((await api(srv.base, leader.token, 'POST', `/api/hr/corrections/${b.body.id}/cancel`)).status, 200);
});

// ── T7 Tăng ca ─────────────────────────────────────────────────────────
test('T7 duyệt tăng ca: không vượt số phút tính được; duyệt xong ot_status approved', async () => {
  const e = await makeEmployee({ orgUnitId: unit });
  await punch(e, vn(D, '08:00')); await punch(e, vn(D, '20:10'));
  await recalcRange(db, e, D, D);
  const x = await day(e);
  assert.equal(x.ot_status, 'pending'); assert.equal(x.ot_calc_min, 60); assert.equal(x.ot_calc_night_min, 120);
  const over = await api(srv.base, leader.token, 'POST', `/api/hr/overtime/${e}/${D}/approve`, { ot_min: 90, ot_night_min: 0 });
  assert.equal(over.status, 400);
  const ok = await api(srv.base, leader.token, 'POST', `/api/hr/overtime/${e}/${D}/approve`, { ot_min: 60, ot_night_min: 60 });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  const y = await day(e);
  assert.equal(y.ot_status, 'approved'); assert.equal(y.ot_min, 60); assert.equal(y.ot_night_min, 60);
});

// ── T8 API ngày công ───────────────────────────────────────────────────
test('T8 danh sách + chi tiết ngày công; tính lại hàng loạt chỉ nhân sự', async () => {
  const e = await makeEmployee({ orgUnitId: unit });
  await punch(e, vn(D, '08:10')); await punch(e, vn(D, '17:00'));
  await recalcRange(db, e, D, D);
  const list = await api(srv.base, viewer.token, 'GET', `/api/hr/attendance-days?from=${D}&to=${D}&employee_id=${e}`);
  assert.equal(list.status, 200);
  assert.equal(list.body.data[0].status, 'Đi muộn');
  const detail = await api(srv.base, viewer.token, 'GET', `/api/hr/attendance-days/${e}/${D}`);
  assert.equal(detail.status, 200);
  assert.equal(detail.body.punches.length, 2);
  assert.ok('corrections' in detail.body && 'day' in detail.body);
  assert.equal((await api(srv.base, leader.token, 'POST', '/api/hr/attendance-days/recalculate', { from: D, to: D })).status, 403);
  const rc = await api(srv.base, hr.token, 'POST', '/api/hr/attendance-days/recalculate', { from: D, to: D, employee_id: e });
  assert.equal(rc.status, 202, JSON.stringify(rc.body)); // [Review G3] xếp hàng, worker tính
});

test('T9 người chỉ có hr_attendance.view đọc được đơn vị / ca / nhân viên (cho màn Phân ca), không sửa được', async () => {
  for (const p of ['/api/hr/org-units', '/api/hr/shifts', '/api/hr/employees']) {
    assert.equal((await api(srv.base, viewer.token, 'GET', p)).status, 200, p);
  }
  assert.equal((await api(srv.base, viewer.token, 'POST', '/api/hr/org-units', { code: `V${uid()}`, name: 'x', kind: 'XUONG' })).status, 403);
});
