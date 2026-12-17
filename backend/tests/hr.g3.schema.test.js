// [HR-G3] Tính công — 2026-10-23, CHƯA PHÁT HÀNH (file mới)
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { prepareTestDb } = require('./helpers/db');
const { makeEmployee, makeUser } = require('./helpers/fixtures');
const db = require('../src/core/db');

before(prepareTestDb);
after(() => db.pool.end());

const cols = async (t) => (await db.query(
  `SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1`, [t])).rows.map((r) => r.column_name);

test('các bảng G3 có đủ cột', async () => {
  const need = {
    shift_assignments: ['employee_id', 'work_date', 'shift_id', 'assigned_by'],
    punch_reviews: ['punch_id', 'decision', 'reason', 'reviewed_by', 'reviewed_at'],
    attendance_corrections: ['employee_id', 'work_date', 'kind', 'new_time', 'punch_id', 'reason', 'status', 'requested_by', 'created_on_behalf', 'decided_by', 'decided_at', 'reject_reason'],
    overtime_approvals: ['employee_id', 'work_date', 'approved_ot_min', 'approved_ot_night_min', 'approved_ot_holiday_min', 'approved_by'],
    attendance_days: ['employee_id', 'work_date', 'shift_id', 'first_in', 'last_out', 'worked_min', 'late_min', 'early_min',
      'ot_min', 'ot_night_min', 'ot_holiday_min', 'ot_calc_min', 'ot_calc_night_min', 'ot_calc_holiday_min', 'ot_status', 'status', 'flags',
      'calc_version', 'calculated_at', 'locked'],
  };
  for (const [t, cs] of Object.entries(need)) {
    const have = await cols(t);
    for (const c of cs) assert.ok(have.includes(c), `${t} thiếu ${c}`);
  }
});

test('sửa công: người duyệt phải khác người tạo; bắt buộc lý do; add_in/add_out phải có giờ', async () => {
  const e = await makeEmployee(); const u = await makeUser();
  const { rows: [c] } = await db.query(
    `INSERT INTO attendance_corrections (employee_id, work_date, kind, new_time, reason, requested_by)
     VALUES ($1, current_date, 'add_out', now(), 'Quên chấm ra', $2) RETURNING id`, [e, u.id]);
  await assert.rejects(db.query(`UPDATE attendance_corrections SET status = 'Đã duyệt', decided_by = requested_by, decided_at = now() WHERE id = $1`, [c.id]));
  await assert.rejects(db.query(`INSERT INTO attendance_corrections (employee_id, work_date, kind, reason, requested_by)
     VALUES ($1, current_date, 'add_in', 'x', $2)`, [e, u.id]));
  await assert.rejects(db.query(`INSERT INTO attendance_corrections (employee_id, work_date, kind, new_time, reason, requested_by)
     VALUES ($1, current_date, 'add_in', now(), '  ', $2)`, [e, u.id]));
});

test('attendance_days: 1 dòng / nhân viên / ngày', async () => {
  const e = await makeEmployee();
  const ins = () => db.query(`INSERT INTO attendance_days (employee_id, work_date, status) VALUES ($1, current_date, 'Vắng không phép')`, [e]);
  await ins();
  await assert.rejects(ins());
});

test('cài đặt G3 có mặc định', async () => {
  const { rows } = await db.query(`SELECT key FROM app_settings WHERE key IN ('hr_default_shift_code', 'hr_workdays', 'hr_ot_night_from', 'hr_ot_min_minutes', 'hr_ot_block_minutes')`);
  assert.equal(rows.length, 5);
});
