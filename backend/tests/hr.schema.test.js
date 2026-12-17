// [HR-G1] Module Chấm công — 2026-10-22, CHƯA PHÁT HÀNH (file mới)
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { execFileSync } = require('child_process');
const { prepareTestDb } = require('./helpers/db');
const db = require('../src/core/db');

before(prepareTestDb);
after(() => db.pool.end());

const cols = async (table) => (await db.query(
  `SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name=$1`, [table]
)).rows.map((r) => r.column_name);

test('các bảng HR nền đã tồn tại', async () => {
  for (const t of ['org_units', 'org_unit_managers', 'shift_breaks', 'leave_types', 'holidays', 'hr_audit_logs']) {
    assert.ok((await cols(t)).length > 0, `thiếu bảng ${t}`);
  }
});

test('employees và shifts có cột HR mới', async () => {
  const e = await cols('employees');
  for (const c of ['org_unit_id', 'pin_hash', 'pin_failed_count', 'pin_locked_until', 'face_consent_at', 'face_consent_version', 'user_id']) {
    assert.ok(e.includes(c), `employees thiếu ${c}`);
  }
  const s = await cols('shifts');
  for (const c of ['overnight', 'required_minutes', 'late_grace_min', 'early_grace_min', 'rounding_min', 'ot_enabled', 'ot_requires_approval', 'auto_detect_from', 'auto_detect_to']) {
    assert.ok(s.includes(c), `shifts thiếu ${c}`);
  }
});

test('org_units: mã trùng bị chặn, không tự làm cha của chính mình', async () => {
  const code = 'T' + Date.now();
  const { rows: [u] } = await db.query(`INSERT INTO org_units (code, name, kind) VALUES ($1, 'Tạm', 'XUONG') RETURNING id`, [code]);
  await assert.rejects(db.query(`INSERT INTO org_units (code, name, kind) VALUES ($1, 'Trùng', 'XUONG')`, [code]));
  await assert.rejects(db.query(`UPDATE org_units SET parent_id = id WHERE id = $1`, [u.id]));
  await db.query(`DELETE FROM org_units WHERE id = $1`, [u.id]);
});

test('migrate chạy lại lần 2 không lỗi (idempotent)', () => {
  execFileSync(process.execPath, [path.join(__dirname, '../scripts/migrate.js')], { env: process.env, stdio: 'pipe' });
});

test('nhân viên cũ được gán đơn vị theo factory, không ghi đè đơn vị đã xếp', async () => {
  const code = 'NV' + Date.now();
  const { rows: [e] } = await db.query(
    `INSERT INTO employees (employee_code, name, factory) VALUES ($1, 'NV test', 'Nhà máy thổi') RETURNING id`, [code]);
  execFileSync(process.execPath, [path.join(__dirname, '../scripts/migrate.js')], { env: process.env, stdio: 'pipe' });
  const unit = async () => (await db.query(
    `SELECT u.code FROM employees e JOIN org_units u ON u.id = e.org_unit_id WHERE e.id = $1`, [e.id])).rows[0]?.code;
  assert.equal(await unit(), 'THOI');
  await db.query(`UPDATE employees SET org_unit_id = (SELECT id FROM org_units WHERE code = 'CAT') WHERE id = $1`, [e.id]);
  execFileSync(process.execPath, [path.join(__dirname, '../scripts/migrate.js')], { env: process.env, stdio: 'pipe' });
  assert.equal(await unit(), 'CAT');
  await db.query(`DELETE FROM employees WHERE id = $1`, [e.id]);
});

const runMigrate = () => execFileSync(process.execPath, [path.join(__dirname, '../scripts/migrate.js')], { env: process.env, stdio: 'pipe' });
const insertOldNightShift = async (requiredMinutes) => {
  const { rows: [s] } = await db.query(
    `INSERT INTO shifts (shift_code, name, start_time, end_time, required_minutes) VALUES ($1, 'Ca 3 cũ', '22:00', '06:00', $2) RETURNING id`,
    ['OLD' + Date.now().toString().slice(-8) + Math.floor(Math.random() * 10), requiredMinutes]);
  return s.id;
};

test('#5 migrate: ca cũ qua đêm được bật overnight; giờ công mặc định 480 → theo độ dài ca', async () => {
  const id = await insertOldNightShift(480);
  runMigrate();
  const { rows: [r] } = await db.query('SELECT overnight, required_minutes FROM shifts WHERE id = $1', [id]);
  assert.equal(r.overnight, true);
  assert.equal(r.required_minutes, 480); // 22:00 → 06:00 = 8 giờ
  await db.query('DELETE FROM shifts WHERE id = $1', [id]);
});

test('#5 migrate: không ghi đè giờ công đã được đặt khác mặc định', async () => {
  const id = await insertOldNightShift(420);
  runMigrate();
  const { rows: [r] } = await db.query('SELECT overnight, required_minutes FROM shifts WHERE id = $1', [id]);
  assert.equal(r.overnight, true);
  assert.equal(r.required_minutes, 420);
  await db.query('DELETE FROM shifts WHERE id = $1', [id]);
});

test('#9 có index / ràng buộc bổ sung', async () => {
  const idx = (await db.query(`SELECT indexname FROM pg_indexes WHERE schemaname = 'public'`)).rows.map((r) => r.indexname);
  for (const i of ['org_unit_managers_unit_idx', 'employees_user_id_uq', 'shift_breaks_shift_start_uq']) assert.ok(idx.includes(i), `thiếu ${i}`);
  const cons = (await db.query(`SELECT conname FROM pg_constraint`)).rows.map((r) => r.conname);
  for (const c of ['shifts_auto_detect_pair', 'employees_pin_failed_nonneg']) assert.ok(cons.includes(c), `thiếu ${c}`);
});
