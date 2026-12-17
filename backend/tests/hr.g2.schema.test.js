// [HR-G2] Kiosk chấm công — 2026-10-23, CHƯA PHÁT HÀNH (file mới)
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { prepareTestDb } = require('./helpers/db');
const { makeEmployee, makeUnit } = require('./helpers/fixtures');
const db = require('../src/core/db');

before(prepareTestDb);
after(() => db.pool.end());

const cols = async (t) => (await db.query(
  `SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1`, [t])).rows.map((r) => r.column_name);

test('bảng kiosk_devices, attendance_punches, punch_photos có đủ cột', async () => {
  const need = {
    kiosk_devices: ['id', 'name', 'org_unit_id', 'token_hash', 'register_code', 'register_expires_at', 'status', 'approved_by', 'approved_at', 'last_seen_at', 'clock_skew_ms'],
    attendance_punches: ['id', 'employee_id', 'device_id', 'punched_at', 'direction', 'work_date', 'source', 'client_captured_at',
      'idempotency_key', 'photo_id', 'pin_verified', 'needs_review', 'review_reason', 'created_at'],
    punch_photos: ['id', 'storage_key', 'mime', 'bytes', 'taken_at', 'device_id', 'employee_id', 'purged_at', 'face_embedding_ref'],
  };
  for (const [t, cs] of Object.entries(need)) {
    const have = await cols(t);
    for (const c of cs) assert.ok(have.includes(c), `${t} thiếu ${c}`);
  }
  assert.ok((await cols('employees')).includes('face_consent_refused_at'));
});

async function insertPunch(empId, key) {
  const { rows: [p] } = await db.query(
    `INSERT INTO attendance_punches (employee_id, punched_at, direction, work_date, source, idempotency_key, pin_verified)
     VALUES ($1, now(), 'IN', current_date, 'online', $2, true) RETURNING id`, [empId, key]);
  return p.id;
}

test('attendance_punches bất biến: không sửa giờ/chiều, không xóa; idempotency_key duy nhất', async () => {
  const emp = await makeEmployee({ orgUnitId: await makeUnit({ kind: 'XUONG' }) });
  const key = `k-${Date.now()}-${Math.random()}`;
  const id = await insertPunch(emp, key);
  await assert.rejects(db.query(`UPDATE attendance_punches SET punched_at = now() - interval '1 hour' WHERE id = $1`, [id]), /bất biến/);
  await assert.rejects(db.query(`UPDATE attendance_punches SET direction = 'OUT' WHERE id = $1`, [id]), /bất biến/);
  await assert.rejects(db.query(`DELETE FROM attendance_punches WHERE id = $1`, [id]), /bất biến/);
  await assert.rejects(insertPunch(emp, key));
});

test('attendance_punches: direction / source chỉ nhận giá trị hợp lệ', async () => {
  const emp = await makeEmployee();
  await assert.rejects(db.query(
    `INSERT INTO attendance_punches (employee_id, punched_at, direction, work_date, source, idempotency_key)
     VALUES ($1, now(), 'XX', current_date, 'online', $2)`, [emp, `x-${Date.now()}`]));
  await assert.rejects(db.query(
    `INSERT INTO attendance_punches (employee_id, punched_at, direction, work_date, source, idempotency_key)
     VALUES ($1, now(), 'IN', current_date, 'fax', $2)`, [emp, `y-${Date.now()}`]));
});

test('cài đặt G2 có mặc định', async () => {
  const { rows } = await db.query(`SELECT key FROM app_settings WHERE key IN ('hr_consent_version', 'hr_kiosk_result_seconds')`);
  assert.equal(rows.length, 2);
});
