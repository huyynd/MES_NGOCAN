// [HR-G5] Bảng công + chốt công API — 2026-10-26, CHƯA PHÁT HÀNH (file mới)
// Dùng tháng ở năm 19xx ngẫu nhiên → không đụng dữ liệu test khác, chạy lại không trùng kỳ đã chốt.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const XLSX = require('xlsx');
const { prepareTestDb, startServer } = require('./helpers/db');
const { makeUser, makeUnit, makeEmployee, api, uid } = require('./helpers/fixtures');
const db = require('../src/core/db');
const { recalcRange } = require('../src/modules/hr/hrRecalc');
const { slotRange } = require('../src/core/lib/leaveRules');
const { LATE_PUNCH_FLAG } = require('../src/core/lib/timesheetRules');

const ALLOW = 'ALLOW';
const Y = 1901 + Math.floor(Math.random() * 98);
const M1 = `${Y}-03`; const M2 = `${Y}-05`; const M3 = `${Y}-07`;
let srv, admin, other, hrNoAll, viewer, exporter, unit, e1, e2, eNoUnit, annual;

const close = (who, ym, body = {}) => api(srv.base, who.token, 'POST', `/api/hr/periods/${ym}/close`, body);
const unlock = (who, ym, reason) => api(srv.base, who.token, 'POST', `/api/hr/periods/${ym}/unlock`, { reason });
const precheck = (who, ym) => api(srv.base, who.token, 'GET', `/api/hr/periods/${ym}/precheck`);

async function putDay(emp, date, status, extra = {}) {
  const x = { worked_min: 0, late_min: 0, ot_status: 'none', flags: '[]', ...extra };
  await db.query(`
    INSERT INTO attendance_days (employee_id, work_date, status, worked_min, late_min, ot_status, flags)
    VALUES ($1, $2, $3, $4, $5, $6, $7)
    ON CONFLICT (employee_id, work_date) DO UPDATE SET status = EXCLUDED.status, worked_min = EXCLUDED.worked_min,
           late_min = EXCLUDED.late_min, ot_status = EXCLUDED.ot_status, flags = EXCLUDED.flags`,
  [emp, date, status, x.worked_min, x.late_min, x.ot_status, x.flags]);
}
async function insertPunch(emp, at, { needsReview = false, workDate } = {}) {
  const { rows: [p] } = await db.query(`
    INSERT INTO attendance_punches (employee_id, punched_at, direction, work_date, source, idempotency_key, needs_review)
    VALUES ($1, $2, 'IN', $3, 'offline', $4, $5) RETURNING id`, [emp, at, workDate || at.slice(0, 10), `t5-${uid()}${uid()}`, needsReview]);
  return p.id;
}
async function insertLeave(emp, date, status = 'Chờ trưởng đơn vị') {
  const [lo, hi] = slotRange({ from_date: date, to_date: date, from_part: 'FULL', to_part: 'FULL' });
  const { rows: [r] } = await db.query(`
    INSERT INTO leave_requests (employee_id, leave_type_id, from_date, to_date, from_part, to_part, days, slots, reason, status, created_by)
    VALUES ($1, $2, $3, $3, 'FULL', 'FULL', 1, int4range($4, $5), 'x', $6, $7) RETURNING id`, [emp, annual, date, lo, hi, status, other.id]);
  return r.id;
}

before(async () => {
  await prepareTestDb(); srv = await startServer();
  admin = await makeUser({ isAdmin: true });
  other = await makeUser({ isAdmin: true });
  hrNoAll = await makeUser({ permissions: { hr_period: { view: ALLOW, approve: ALLOW } } });
  viewer = await makeUser({ permissions: { hr_attendance: { view: ALLOW } } });
  exporter = await makeUser({ permissions: { hr_attendance: { view: ALLOW, export: ALLOW } } });
  const x = await makeUnit({ kind: 'XUONG' }); unit = await makeUnit({ parentId: x, name: `Tổ G5 ${uid()}` });
  e1 = await makeEmployee({ orgUnitId: unit, name: 'NV G5 một' });
  e2 = await makeEmployee({ orgUnitId: unit, name: 'NV G5 hai' });
  eNoUnit = await makeEmployee({ name: 'NV G5 chưa tổ' });
  annual = (await db.query(`SELECT id FROM leave_types WHERE code = 'PHEP_NAM'`)).rows[0].id;

  await putDay(e1, `${M1}-02`, 'Đủ công', { worked_min: 480 });
  await putDay(e1, `${M1}-03`, 'Đi muộn', { worked_min: 460, late_min: 20 });
  await putDay(e1, `${M1}-04`, 'Thiếu giờ ra');
  await putDay(e2, `${M1}-02`, 'Vắng không phép');
  await putDay(eNoUnit, `${M1}-02`, 'Đủ công', { worked_min: 480 });
});
after(async () => { await srv.close(); await db.pool.end(); });

// ── T5 precheck / close ───────────────────────────────────────────────────
test('T5 tháng chưa qua → không chốt được', async () => {
  const now = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' }).format(new Date()).slice(0, 7);
  const p = await precheck(admin, now);
  assert.equal(p.status, 200);
  assert.ok(p.body.blockers.some((b) => b.key === 'not_past'));
  assert.equal((await close(admin, now, { acknowledge_warnings: true })).status, 409);
});

test('T5 còn việc chờ trong tháng → chặn chốt; xử lý xong + xác nhận cảnh báo → chốt được', async () => {
  const corr = (await db.query(`
    INSERT INTO attendance_corrections (employee_id, work_date, kind, new_time, reason, requested_by, created_on_behalf)
    VALUES ($1, $2, 'add_out', $3, 'quên chấm', $4, true) RETURNING id`, [e2, `${M1}-05`, `${M1}-05T10:00:00Z`, other.id])).rows[0].id;
  const leave = await insertLeave(e2, `${M1}-10`);
  const punch = await insertPunch(e2, `${M1}-06T01:00:00Z`, { needsReview: true });
  await putDay(e2, `${M1}-07`, 'Đủ công', { worked_min: 480, ot_status: 'pending' });
  await db.query('INSERT INTO attendance_recalc_queue (employee_id, work_date) VALUES ($1, $2) ON CONFLICT DO NOTHING', [e2, `${M1}-08`]);

  const p = await precheck(admin, M1);
  assert.equal(p.status, 200);
  const keys = p.body.blockers.map((b) => b.key).sort();
  assert.deepEqual(keys, ['corrections', 'leaves', 'overtime', 'punch_reviews', 'recalc_queue']);
  assert.equal((await close(admin, M1, { acknowledge_warnings: true })).status, 409);

  // xử lý hết việc chờ
  await db.query(`UPDATE attendance_corrections SET status = 'Đã hủy', decided_at = now() WHERE id = $1`, [corr]);
  await db.query(`UPDATE leave_requests SET status = 'Đã hủy', cancelled_by = $2, cancelled_at = now() WHERE id = $1`, [leave, other.id]);
  await db.query(`INSERT INTO punch_reviews (punch_id, decision, reviewed_by) VALUES ($1, 'accept', $2)`, [punch, other.id]);
  await db.query(`UPDATE attendance_days SET ot_status = 'approved' WHERE employee_id = $1 AND work_date = $2`, [e2, `${M1}-07`]);
  await db.query(`DELETE FROM attendance_recalc_queue WHERE employee_id = $1 AND work_date = $2`, [e2, `${M1}-08`]);

  const p2 = await precheck(admin, M1);
  assert.deepEqual(p2.body.blockers, []);
  assert.deepEqual(p2.body.warnings.map((w) => w.key).sort(), ['absent', 'missing_punch']);
  const noAck = await close(admin, M1, {});
  assert.equal(noAck.status, 409);
  assert.ok(noAck.body.warnings?.length);

  const ok = await close(admin, M1, { acknowledge_warnings: true, note: 'Chốt thử' });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  const { rows: [per] } = await db.query('SELECT * FROM attendance_periods WHERE year_month = $1', [M1]);
  assert.equal(per.status, 'Đã chốt'); assert.equal(per.closed_by, admin.id); assert.equal(per.warnings.length, 2);
  const { rows: [{ n }] } = await db.query(
    `SELECT count(*)::int n FROM attendance_days WHERE work_date BETWEEN $1 AND $2 AND NOT locked`, [`${M1}-01`, `${M1}-31`]);
  assert.equal(n, 0);
  const { rows: au } = await db.query(`SELECT 1 FROM hr_audit_logs WHERE action = 'close_period' AND entity_id = $1`, [M1]);
  assert.equal(au.length, 1);
  assert.equal((await close(admin, M1, { acknowledge_warnings: true })).status, 409); // đã chốt
});

test('T5 hai lệnh chốt đồng thời → 1 thành công, 1 bị 409', async () => {
  await putDay(e1, `${M2}-04`, 'Đủ công', { worked_min: 480 });
  const rs = await Promise.all([close(admin, M2, { acknowledge_warnings: true }), close(other, M2, { acknowledge_warnings: true })]);
  assert.deepEqual(rs.map((r) => r.status).sort(), [200, 409]);
});

test('T5 quyền: thiếu hr_period → 403; có hr_period nhưng không toàn đơn vị → 403; lý do mở khóa ngắn → 400', async () => {
  assert.equal((await close(viewer, M3, { acknowledge_warnings: true })).status, 403);
  assert.equal((await close(hrNoAll, M3, { acknowledge_warnings: true })).status, 403);
  assert.equal((await unlock(hrNoAll, M1, 'Mở để sửa công')).status, 403);
  assert.equal((await unlock(admin, M1, 'abc')).status, 400);
  assert.equal((await unlock(admin, M3, 'Tháng chưa chốt')).status, 409);
});

// ── T3 chặn ghi khi tháng đã chốt ─────────────────────────────────────────
test('T3 mọi thao tác ghi vào tháng đã chốt → 409', async () => {
  const d = `${M1}-20`; // e1 chưa có ngày công ngày này → không bị chặn bởi kiểm tra từng ngày, phải chặn theo kỳ
  const shift = (await db.query(`SELECT id FROM shifts WHERE is_deleted = FALSE AND start_time IS NOT NULL LIMIT 1`)).rows[0].id;
  const r1 = await api(srv.base, admin.token, 'PUT', '/api/hr/shift-assignments', { items: [{ employee_id: e1, work_date: d, shift_id: shift }] });
  assert.equal(r1.status, 409, JSON.stringify(r1.body));
  const r2 = await api(srv.base, admin.token, 'POST', '/api/hr/corrections', { employee_id: e1, work_date: d, kind: 'add_in', new_time: `${d}T01:00:00Z`, reason: 'x' });
  assert.equal(r2.status, 409, JSON.stringify(r2.body));
  const corr = (await db.query(`
    INSERT INTO attendance_corrections (employee_id, work_date, kind, new_time, reason, requested_by, created_on_behalf)
    VALUES ($1, $2, 'add_in', $3, 'x', $4, true) RETURNING id`, [e1, d, `${d}T01:00:00Z`, other.id])).rows[0].id;
  assert.equal((await api(srv.base, admin.token, 'POST', `/api/hr/corrections/${corr}/approve`, {})).status, 409);
  await db.query(`UPDATE attendance_corrections SET status = 'Đã hủy', decided_at = now() WHERE id = $1`, [corr]);
  const punch = await insertPunch(e1, `${d}T01:00:00Z`, { needsReview: true });
  assert.equal((await api(srv.base, admin.token, 'POST', `/api/hr/punches/${punch}/review`, { decision: 'accept' })).status, 409);
  await db.query(`INSERT INTO punch_reviews (punch_id, decision, reviewed_by) VALUES ($1, 'accept', $2)`, [punch, other.id]);
  assert.equal((await api(srv.base, admin.token, 'POST', `/api/hr/overtime/${e1}/${M1}-02/approve`, { ot_min: 0 })).status, 409);
  const r5 = await api(srv.base, admin.token, 'POST', '/api/hr/leave-requests',
    { employee_id: e1, leave_type_id: annual, from_date: d, to_date: d, reason: 'x' });
  assert.equal(r5.status, 409, JSON.stringify(r5.body));
  // đơn vắt từ tháng trước (mở) sang tháng đã chốt
  const r6 = await api(srv.base, admin.token, 'POST', '/api/hr/leave-requests',
    { employee_id: e1, leave_type_id: annual, from_date: `${Y}-02-27`, to_date: `${M1}-02`, reason: 'x' });
  assert.equal(r6.status, 409, JSON.stringify(r6.body));
  const lv = await insertLeave(e1, `${M1}-21`);
  assert.equal((await api(srv.base, admin.token, 'POST', `/api/hr/leave-requests/${lv}/approve`, {})).status, 409);
  await db.query(`UPDATE leave_requests SET status = 'Đã hủy', cancelled_by = $2, cancelled_at = now() WHERE id = $1`, [lv, other.id]);
  const r7 = await api(srv.base, admin.token, 'POST', '/api/hr/holidays', { date: `${M1}-22`, name: 'Lễ thử G5' });
  assert.equal(r7.status, 409, JSON.stringify(r7.body));
});

// ── T4 lần chấm đến sau khi chốt ──────────────────────────────────────────
test('T4 lần chấm đồng bộ sau khi chốt: ngày công không đổi + có cờ', async () => {
  const d = `${M2}-04`;
  await insertPunch(e1, `${d}T01:00:00Z`, { workDate: d });
  await recalcRange(db, e1, d, d);
  const { rows: [x] } = await db.query('SELECT status, worked_min, flags, locked FROM attendance_days WHERE employee_id = $1 AND work_date = $2', [e1, d]);
  assert.equal(x.locked, true); assert.equal(x.status, 'Đủ công'); assert.equal(x.worked_min, 480);
  assert.ok(x.flags.includes(LATE_PUNCH_FLAG), JSON.stringify(x.flags));
  await recalcRange(db, e1, d, d); // chạy lại không gắn cờ trùng
  const { rows: [y] } = await db.query('SELECT flags FROM attendance_days WHERE employee_id = $1 AND work_date = $2', [e1, d]);
  assert.equal(y.flags.filter((f) => f === LATE_PUNCH_FLAG).length, 1);
});

// ── T6 bảng công + bất thường ─────────────────────────────────────────────
test('T6 bảng công tháng: ký hiệu, tổng, lọc tổ, trạng thái chốt', async () => {
  const r = await api(srv.base, viewer.token, 'GET', `/api/hr/reports/timesheet?month=${M1}&org_unit_id=${unit}`);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.days.length, 31);
  assert.equal(r.body.period.status, 'Đã chốt');
  const a = r.body.employees.find((x) => x.id === e1);
  assert.equal(a.cells[1].s, 'X'); assert.equal(a.cells[2].s, 'M'); assert.equal(a.cells[3].s, '?'); assert.equal(a.cells[0].s, '');
  assert.equal(a.summary.work, 2); assert.equal(a.summary.late_min, 20);
  assert.ok(!r.body.employees.some((x) => x.id === eNoUnit), 'lọc tổ không lẫn nhân viên ngoài tổ');
  const all = await api(srv.base, viewer.token, 'GET', `/api/hr/reports/timesheet?month=${M1}`);
  const n = all.body.employees.find((x) => x.id === eNoUnit);
  assert.ok(n); assert.equal(n.unit_name, null);
  assert.equal((await api(srv.base, viewer.token, 'GET', '/api/hr/reports/timesheet?month=2026-13')).status, 400);
  assert.equal((await api(srv.base, hrNoAll.token, 'GET', `/api/hr/reports/timesheet?month=${M1}`)).status, 403);
});

test('T6 bất thường: thiếu giờ ra + vắng + đi muộn', async () => {
  const r = await api(srv.base, viewer.token, 'GET', `/api/hr/reports/anomalies?month=${M1}&org_unit_id=${unit}`);
  assert.equal(r.status, 200);
  const types = r.body.data.flatMap((x) => x.types);
  for (const t of ['Thiếu giờ vào / ra', 'Vắng không phép', 'Đi muộn / về sớm']) assert.ok(types.includes(t), t);
  assert.ok(r.body.data.every((x) => x.employee_id !== eNoUnit));
});

// ── T7 Excel ──────────────────────────────────────────────────────────────
test('T7 xuất Excel: 3 sheet, tiêu đề đã chốt, ô đúng ký hiệu, có audit; thiếu quyền export → 403', async () => {
  assert.equal((await api(srv.base, viewer.token, 'GET', `/api/hr/reports/timesheet/export.xlsx?month=${M1}`)).status, 403);
  const res = await fetch(`${srv.base}/api/hr/reports/timesheet/export.xlsx?month=${M1}&org_unit_id=${unit}`, { headers: { Authorization: `Bearer ${exporter.token}` } });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /spreadsheetml/);
  assert.match(res.headers.get('content-disposition'), new RegExp(`bang-cong-${M1}\\.xlsx`));
  const wb = XLSX.read(Buffer.from(await res.arrayBuffer()), { type: 'buffer' });
  assert.deepEqual(wb.SheetNames, ['Bảng công', 'Tổng hợp', 'Bất thường']);
  const rows = XLSX.utils.sheet_to_json(wb.Sheets['Bảng công'], { header: 1, defval: '' });
  assert.match(String(rows[1][0]), /ĐÃ CHỐT/);
  const row = rows.find((x) => x.includes('NV G5 một'));
  assert.ok(row);
  const head = rows.find((x) => x[0] === 'Mã NV');
  assert.equal(row[head.indexOf('2')], 'X');
  assert.equal(row[head.indexOf('3')], 'M');
  const { rows: au } = await db.query(`SELECT 1 FROM hr_audit_logs WHERE action = 'export_timesheet' AND actor_user_id = $1`, [exporter.id]);
  assert.equal(au.length, 1);
});

// ── T5 mở khóa ────────────────────────────────────────────────────────────
test('T5 mở khóa: bắt buộc lý do, ghi lịch sử, mở ngày công, xếp hàng tính lại; chốt lại được', async () => {
  const r = await unlock(admin, M1, 'Bổ sung sửa công tổ G5');
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const { rows: [per] } = await db.query('SELECT status FROM attendance_periods WHERE year_month = $1', [M1]);
  assert.equal(per.status, 'Mở');
  const { rows: ul } = await db.query('SELECT reason, unlocked_by FROM period_unlocks WHERE year_month = $1', [M1]);
  assert.equal(ul.length, 1); assert.equal(ul[0].unlocked_by, admin.id);
  const { rows: [{ n }] } = await db.query(
    `SELECT count(*)::int n FROM attendance_days WHERE work_date BETWEEN $1 AND $2 AND locked`, [`${M1}-01`, `${M1}-31`]);
  assert.equal(n, 0);
  const { rows: q } = await db.query(`SELECT 1 FROM attendance_recalc_queue WHERE employee_id = $1 AND work_date = $2`, [e1, `${M1}-02`]);
  assert.equal(q.length, 1);
  const list = await api(srv.base, admin.token, 'GET', `/api/hr/periods?year=${Y}`);
  assert.equal(list.status, 200);
  assert.equal(list.body.data.length, 12);
  assert.equal(list.body.data.find((x) => x.year_month === M1).unlocks.length, 1);
  await db.query(`DELETE FROM attendance_recalc_queue WHERE work_date BETWEEN $1 AND $2`, [`${M1}-01`, `${M1}-31`]);
});

// ── Review G5 ─────────────────────────────────────────────────────────────
test('R1 chấm muộn vào ngày CHƯA có ngày công trong tháng đã chốt → không tạo dòng mới', async () => {
  const d = `${M2}-11`;
  const e = await makeEmployee({ orgUnitId: unit });
  await insertPunch(e, `${d}T01:00:00Z`, { workDate: d });
  await recalcRange(db, e, d, d);
  const { rows } = await db.query('SELECT 1 FROM attendance_days WHERE employee_id = $1 AND work_date = $2', [e, d]);
  assert.equal(rows.length, 0);
});

test('R1 tính lại khi lệnh chốt đang chờ: chốt phải đợi tính lại xong (khóa kỳ công)', async () => {
  const ym = `${Y}-09`; const d = `${ym}-03`;
  const e = await makeEmployee({ orgUnitId: unit });
  await putDay(e, d, 'Đủ công', { worked_min: 480 });
  const c = await db.pool.connect();
  try {
    await c.query('BEGIN');
    await c.query(`INSERT INTO attendance_periods (year_month) VALUES ($1) ON CONFLICT DO NOTHING`, [ym]);
    await c.query(`SELECT 1 FROM attendance_periods WHERE year_month = $1 FOR UPDATE`, [ym]); // giả lập lệnh chốt đang giữ khóa
    let done = false;
    const p = recalcRange(db, e, d, d).then(() => { done = true; });
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(done, false, 'tính lại phải chờ khóa kỳ công');
    await c.query('COMMIT');
    await p;
  } finally { c.release(); }
});

test('R-sec precheck chỉ cho người được chốt; danh sách kỳ không lộ lý do mở khóa cho người khác', async () => {
  assert.equal((await precheck(hrNoAll, M1)).status, 403);
  const l = await api(srv.base, hrNoAll.token, 'GET', `/api/hr/periods?year=${Y}`);
  assert.equal(l.status, 200);
  assert.ok(l.body.data.every((x) => !x.unlocks || x.unlocks.length === 0));
});

test('R-sec Excel: ô bắt đầu bằng = + - @ được thêm dấu nháy (chống chèn công thức)', async () => {
  const e = await makeEmployee({ orgUnitId: unit, name: '=HYPERLINK("x")' });
  await putDay(e, `${M1}-02`, 'Đủ công', { worked_min: 480 });
  const res = await fetch(`${srv.base}/api/hr/reports/timesheet/export.xlsx?month=${M1}&org_unit_id=${unit}`, { headers: { Authorization: `Bearer ${exporter.token}` } });
  const wb = XLSX.read(Buffer.from(await res.arrayBuffer()), { type: 'buffer' });
  const rows = XLSX.utils.sheet_to_json(wb.Sheets['Bảng công'], { header: 1, defval: '' });
  assert.ok(rows.some((r) => r[1] === `'=HYPERLINK("x")`));
  assert.match(String(rows[0][0]), /Tổ G5/);
});

test('R3 chốt xóa hàng đợi tính lại của tháng còn sót (không chặn lần chốt sau)', async () => {
  const ym = `${Y}-11`;
  await putDay(e1, `${ym}-02`, 'Đủ công', { worked_min: 480 });
  assert.equal((await close(admin, ym, { acknowledge_warnings: true })).status, 200);
  await db.query('INSERT INTO attendance_recalc_queue (employee_id, work_date) VALUES ($1, $2) ON CONFLICT DO NOTHING', [e1, `${ym}-03`]);
  assert.equal((await unlock(admin, ym, 'Thử mở lại')).status, 200);
  const { rows: q } = await db.query(`SELECT 1 FROM attendance_recalc_queue WHERE employee_id = $1 AND work_date = $2`, [e1, `${ym}-20`]);
  assert.equal(q.length, 1, 'mở khóa xếp hàng cả ngày chưa có dòng của nhân viên đang làm');
  await db.query(`DELETE FROM attendance_recalc_queue WHERE work_date BETWEEN $1 AND $2`, [`${ym}-01`, `${ym}-30`]);
});

test('R13 xuất Excel quá 5 lần / phút / người → 429', async () => {
  const u = await makeUser({ permissions: { hr_attendance: { view: ALLOW, export: ALLOW } } });
  const codes = [];
  for (let i = 0; i < 6; i++) {
    const r = await fetch(`${srv.base}/api/hr/reports/timesheet/export.xlsx?month=${M1}&org_unit_id=${unit}`, { headers: { Authorization: `Bearer ${u.token}` } });
    await r.arrayBuffer(); codes.push(r.status);
  }
  assert.deepEqual(codes, [200, 200, 200, 200, 200, 429]);
});

test('R15 index lần chấm chờ xác nhận theo ngày', async () => {
  const { rows } = await db.query(`SELECT 1 FROM pg_indexes WHERE indexname = 'attendance_punches_review_idx'`);
  assert.equal(rows.length, 1);
});
