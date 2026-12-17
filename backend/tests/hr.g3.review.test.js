// [HR-G3] Sửa theo review G3 (docs/ai/reviews/2026-10-23-hr-g3-review.md) — 2026-10-23, CHƯA PHÁT HÀNH (file mới)
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { prepareTestDb, startServer } = require('./helpers/db');
const { makeUser, makeUnit, makeEmployee, api, uid } = require('./helpers/fixtures');
const db = require('../src/core/db');
const { processRecalcQueue } = require('../src/modules/hr/hrRecalc');

const ALLOW = 'ALLOW';
const D = '2026-09-22'; // thứ Ba, đã qua
const vn = (date, hhmm, plus = 0) => new Date(Date.parse(`${date}T${hhmm}:00+07:00`) + plus * 86400000);
const todayVn = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' }).format(new Date());
let srv, unit, leader, approver, hr, viewer, nightShift;

async function punch(e, at, extra = {}) {
  const { rows: [p] } = await db.query(
    `INSERT INTO attendance_punches (employee_id, punched_at, direction, work_date, source, idempotency_key, pin_verified, needs_review, review_reason)
     VALUES ($1, $2, 'IN', ($2::timestamptz AT TIME ZONE 'Asia/Ho_Chi_Minh')::date, 'online', $3, true, $4, $5) RETURNING id`,
    [e, at, `g3r-${uid()}${uid()}`, !!extra.needs_review, extra.needs_review ? 'test' : null]);
  return p.id;
}
const day = async (e, d = D) => (await db.query('SELECT * FROM attendance_days WHERE employee_id = $1 AND work_date = $2', [e, d])).rows[0];
const queued = async (e) => (await db.query('SELECT to_char(work_date, \'YYYY-MM-DD\') d FROM attendance_recalc_queue WHERE employee_id = $1 ORDER BY 1', [e])).rows.map((r) => r.d);

before(async () => {
  await prepareTestDb(); srv = await startServer();
  unit = await makeUnit({ kind: 'XUONG' });
  const perms = { hr_attendance: { view: ALLOW, create: ALLOW, approve: ALLOW }, hr_photo: { view: ALLOW } };
  leader = await makeUser({ permissions: perms });
  // approver = trưởng xưởng: có thêm quyền duyệt sửa công (Q5); leader (trưởng tổ) thì không
  const corrPerms = { ...perms, hr_attendance: { ...perms.hr_attendance, approve_correction: ALLOW } };
  approver = await makeUser({ permissions: corrPerms });
  viewer = await makeUser({ permissions: { hr_attendance: { view: ALLOW } } });
  hr = await makeUser({ permissions: { ...corrPerms, hr_all_units: { view: ALLOW }, hr_config: { view: ALLOW } } });
  await db.query('INSERT INTO org_unit_managers (user_id, org_unit_id) VALUES ($1, $2), ($3, $2)', [leader.id, unit, approver.id]);
  ({ rows: [{ id: nightShift }] } = await db.query(`SELECT id FROM shifts WHERE shift_code = 'CA_DEM'`));
});
after(async () => { await srv.close(); await db.pool.end(); });

// ── SEC-1 Đổi ca lùi ngày ──────────────────────────────────────────────
test('SEC-1 trưởng tổ không gán ca cho ngày đã qua (403); nhân sự thì được', async () => {
  const e = await makeEmployee({ orgUnitId: unit });
  const items = [{ employee_id: e, work_date: D, shift_id: nightShift }];
  assert.equal((await api(srv.base, leader.token, 'PUT', '/api/hr/shift-assignments', { items })).status, 403);
  assert.equal((await api(srv.base, hr.token, 'PUT', '/api/hr/shift-assignments', { items })).status, 200);
});

test('SEC-1 trưởng tổ vẫn gán ca cho hôm nay / ngày tới (đơn gấp)', async () => {
  const e = await makeEmployee({ orgUnitId: unit });
  const r = await api(srv.base, leader.token, 'PUT', '/api/hr/shift-assignments', { items: [{ employee_id: e, work_date: todayVn(), shift_id: nightShift }] });
  assert.equal(r.status, 200, JSON.stringify(r.body));
});

// ── SEC-2 Tự xử lý ngày công của chính mình ────────────────────────────
test('SEC-2 người duyệt không tự duyệt lần chấm / tăng ca / sửa công / gán ca của chính mình', async () => {
  const self = await makeEmployee({ orgUnitId: unit });
  await db.query('UPDATE employees SET user_id = $1 WHERE id = $2', [approver.id, self]);
  const pin = await punch(self, vn(D, '08:00'), { needs_review: true });
  await punch(self, vn(D, '20:10'));
  assert.equal((await api(srv.base, approver.token, 'POST', `/api/hr/punches/${pin}/review`, { decision: 'accept' })).status, 403);
  assert.equal((await api(srv.base, leader.token, 'POST', `/api/hr/punches/${pin}/review`, { decision: 'accept' })).status, 200);
  assert.equal((await api(srv.base, approver.token, 'POST', `/api/hr/overtime/${self}/${D}/approve`, { ot_min: 60 })).status, 403);
  const c = await api(srv.base, leader.token, 'POST', '/api/hr/corrections',
    { employee_id: self, work_date: D, kind: 'ignore_punch', punch_id: pin, reason: 'thử' });
  assert.equal((await api(srv.base, approver.token, 'POST', `/api/hr/corrections/${c.body.id}/approve`)).status, 403);
  const r = await api(srv.base, approver.token, 'PUT', '/api/hr/shift-assignments', { items: [{ employee_id: self, work_date: todayVn(), shift_id: nightShift }] });
  assert.equal(r.status, 403);
});

// ── SEC-4 Cây đơn vị ───────────────────────────────────────────────────
test('SEC-4 người chỉ có hr_attendance.view: org-units lọc theo phạm vi, không có managers / employee_count', async () => {
  await db.query(`UPDATE app_settings SET value = '1' WHERE key = 'hr_scope_by_unit'`);
  try {
    const leaderOnly = await makeUser({ permissions: { hr_attendance: { view: ALLOW } } });
    await db.query('INSERT INTO org_unit_managers (user_id, org_unit_id) VALUES ($1, $2)', [leaderOnly.id, unit]);
    const r = await api(srv.base, leaderOnly.token, 'GET', '/api/hr/org-units');
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.map((u) => u.id), [unit]);
    assert.ok(!('managers' in r.body[0]) && !('employee_count' in r.body[0]));
    const full = await api(srv.base, hr.token, 'GET', '/api/hr/org-units');
    assert.ok(full.body.length > 1 && 'managers' in full.body[0]);
  } finally { await db.query(`UPDATE app_settings SET value = '0' WHERE key = 'hr_scope_by_unit'`); }
});

// ── DB-2 Hàng đợi tính lại ─────────────────────────────────────────────
test('DB-2 thao tác ghi vào hàng đợi trong cùng transaction; worker tính xong thì xóa khỏi hàng đợi', async () => {
  const e = await makeEmployee({ orgUnitId: unit });
  await punch(e, vn(D, '08:00')); await punch(e, vn(D, '17:00'));
  await db.query(`INSERT INTO attendance_recalc_queue (employee_id, work_date) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [e, D]);
  assert.deepEqual(await queued(e), [D]);
  const r = await processRecalcQueue(db);
  assert.ok(r.employees >= 1);
  assert.deepEqual(await queued(e), []);
  assert.equal((await day(e)).status, 'Đủ công');
});

test('DB-2 duyệt sửa công: nếu tính lại ngay bị lỗi thì vẫn còn trong hàng đợi (không mất)', async () => {
  const e = await makeEmployee({ orgUnitId: unit });
  await punch(e, vn(D, '07:58'));
  const c = await api(srv.base, leader.token, 'POST', '/api/hr/corrections',
    { employee_id: e, work_date: D, kind: 'add_out', new_time: vn(D, '17:00').toISOString(), reason: 'Quên chấm ra' });
  process.env.HR_RECALC_FAIL_FOR_TEST = e; // giả lập tính lại lỗi
  try {
    assert.equal((await api(srv.base, approver.token, 'POST', `/api/hr/corrections/${c.body.id}/approve`)).status, 200);
  } finally { delete process.env.HR_RECALC_FAIL_FOR_TEST; }
  assert.ok((await queued(e)).includes(D), 'phải còn trong hàng đợi để job tính lại sau');
  await processRecalcQueue(db);
  assert.equal((await day(e)).status, 'Đủ công');
});

test('DB-3 tính lại hàng loạt: trả 202, đưa vào hàng đợi (không chạy trong request)', async () => {
  const e = await makeEmployee({ orgUnitId: unit });
  const r = await api(srv.base, hr.token, 'POST', '/api/hr/attendance-days/recalculate', { from: '2026-09-21', to: '2026-09-23', employee_id: e });
  assert.equal(r.status, 202, JSON.stringify(r.body));
  assert.deepEqual(await queued(e), ['2026-09-21', '2026-09-22', '2026-09-23']);
  await processRecalcQueue(db);
  assert.deepEqual(await queued(e), []);
});

// ── DB-6 Ràng buộc ─────────────────────────────────────────────────────
test('DB-6 sửa công Đã duyệt / Từ chối phải có người xử lý', async () => {
  const e = await makeEmployee({ orgUnitId: unit });
  const { rows: [c] } = await db.query(
    `INSERT INTO attendance_corrections (employee_id, work_date, kind, new_time, reason, requested_by)
     VALUES ($1, $2, 'add_in', now() - interval '1 day', 'x', $3) RETURNING id`, [e, D, leader.id]);
  // Transaction + ROLLBACK: nếu chưa có CHECK (bước RED) cũng không để lại dòng sai trong DB test
  const cl = await db.pool.connect();
  try {
    await cl.query('BEGIN');
    await assert.rejects(cl.query(`UPDATE attendance_corrections SET status = 'Đã duyệt' WHERE id = $1`, [c.id]));
  } finally { await cl.query('ROLLBACK'); cl.release(); }
});

// ── Phát hiện của code-reviewer ────────────────────────────────────────
async function punchDir(e, at, direction, workDate) {
  await db.query(
    `INSERT INTO attendance_punches (employee_id, punched_at, direction, work_date, source, idempotency_key, pin_verified)
     VALUES ($1, $2, $3, $4, 'online', $5, true)`, [e, at, direction, workDate, `cr-${uid()}${uid()}`]);
}
const { recalcRange, nightlyEnqueue } = require('../src/modules/hr/hrRecalc');

test('C1 3 ca đêm liên tiếp KHÔNG gán ca → mỗi ngày đều nhận đúng ca đêm, 600 phút', async () => {
  const e = await makeEmployee({ orgUnitId: unit });
  // Có cả ca đêm 13→14: lần RA 07:02 ngày 14 (ngày ĐỆM của khoảng 15–16) là lần chấm đầu tiên của ngày 14
  for (const [d, n] of [['2026-09-13', '2026-09-14'], ['2026-09-14', '2026-09-15'], ['2026-09-15', '2026-09-16'], ['2026-09-16', '2026-09-17']]) {
    await punchDir(e, vn(d, '18:57'), 'IN', d);
    await punchDir(e, vn(n, '07:02'), 'OUT', d); // kiosk: lần RA giữ work_date của lần VÀO
  }
  await recalcRange(db, e, '2026-09-15', '2026-09-16');
  for (const d of ['2026-09-15', '2026-09-16']) {
    const x = await day(e, d);
    assert.equal(x.shift_id, nightShift, d); assert.equal(x.worked_min, 600, d); assert.equal(x.ot_calc_min + x.ot_calc_night_min, 0, d);
  }
});

test('C2 ca đêm quên RA: job đêm đưa cả hôm kia + ngày "Chưa kết thúc" cũ vào hàng đợi → thành Thiếu giờ ra', async () => {
  const e = await makeEmployee({ orgUnitId: unit });
  await db.query(`INSERT INTO attendance_days (employee_id, work_date, status) VALUES ($1, '2026-09-10', 'Chưa kết thúc')`, [e]);
  await punchDir(e, vn('2026-09-10', '19:00'), 'IN', '2026-09-10');
  await nightlyEnqueue(db, { now: vn('2026-09-12', '02:30') });
  assert.ok((await queued(e)).includes('2026-09-10'));
  await processRecalcQueue(db);
  assert.equal((await day(e, '2026-09-10')).status, 'Thiếu giờ ra');
});

test('C5 Q5: trưởng tổ (chỉ có approve) KHÔNG duyệt được sửa công; cần quyền approve_correction', async () => {
  const e = await makeEmployee({ orgUnitId: unit });
  const otherLeader = await makeUser({ permissions: { hr_attendance: { view: ALLOW, create: ALLOW, approve: ALLOW } } });
  await db.query('INSERT INTO org_unit_managers (user_id, org_unit_id) VALUES ($1, $2)', [otherLeader.id, unit]);
  const c = await api(srv.base, leader.token, 'POST', '/api/hr/corrections',
    { employee_id: e, work_date: D, kind: 'add_in', new_time: vn(D, '08:00').toISOString(), reason: 'Quên chấm vào' });
  assert.equal((await api(srv.base, otherLeader.token, 'POST', `/api/hr/corrections/${c.body.id}/approve`)).status, 403);
  assert.equal((await api(srv.base, hr.token, 'POST', `/api/hr/corrections/${c.body.id}/approve`)).status, 200);
});

test('C6 đã có yêu cầu cùng loại đang chờ duyệt cho ngày đó → 409', async () => {
  const e = await makeEmployee({ orgUnitId: unit });
  const mk = () => api(srv.base, leader.token, 'POST', '/api/hr/corrections',
    { employee_id: e, work_date: D, kind: 'add_out', new_time: vn(D, '17:00').toISOString(), reason: 'Quên chấm ra' });
  assert.equal((await mk()).status, 201);
  assert.equal((await mk()).status, 409);
});

test('C7 chấm VÀO rất sớm (03:50) cho ca ngày → vẫn thuộc ngày đó', async () => {
  const e = await makeEmployee({ orgUnitId: unit });
  await punchDir(e, vn(D, '03:50'), 'IN', D); await punchDir(e, vn(D, '17:00'), 'OUT', D);
  await recalcRange(db, e, D, D);
  const x = await day(e);
  assert.ok(x.first_in); assert.equal(x.worked_min, 480);
});

test('C9 bỏ lần chấm: lần chấm phải nằm trong ngày công (± 1 ngày)', async () => {
  const e = await makeEmployee({ orgUnitId: unit });
  const far = await punch(e, vn(D, '08:00', 5));
  const r = await api(srv.base, leader.token, 'POST', '/api/hr/corrections', { employee_id: e, work_date: D, kind: 'ignore_punch', punch_id: far, reason: 'x' });
  assert.equal(r.status, 400);
});

test('C11 sửa giờ / khung nghỉ của ca → các ngày công (chưa chốt, 62 ngày gần nhất) dùng ca đó vào hàng đợi', async () => {
  const cfgUser = await makeUser({ permissions: { hr_config: { view: ALLOW, edit: ALLOW } } });
  const s = await api(srv.base, cfgUser.token, 'POST', '/api/hr/shifts', { shift_code: `S${uid()}`, name: 'Ca thử', start_time: '07:00', end_time: '16:00' });
  const e = await makeEmployee({ orgUnitId: unit });
  const recent = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' }).format(new Date(Date.now() - 3 * 86400000));
  await db.query(`INSERT INTO attendance_days (employee_id, work_date, shift_id, status) VALUES ($1, $2, $3, 'Đủ công')`, [e, recent, s.body.id]);
  assert.equal((await api(srv.base, cfgUser.token, 'PUT', `/api/hr/shifts/${s.body.id}`, { late_grace_min: 15 })).status, 200);
  assert.ok((await queued(e)).includes(recent));
});
