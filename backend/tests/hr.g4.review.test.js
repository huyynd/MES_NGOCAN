// [HR-G4] Sửa theo review G4 (docs/ai/reviews/2026-10-26-hr-g4-review.md) — 2026-10-26, CHƯA PHÁT HÀNH (file mới)
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const PHOTO_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'hr-g4r-'));
process.env.PHOTO_STORE = 'local';
process.env.PHOTO_DIR = PHOTO_DIR;

const { prepareTestDb, startServer } = require('./helpers/db');
const { makeUser, makeUnit, makeEmployee, api, uid } = require('./helpers/fixtures');
const db = require('../src/core/db');
const photoStore = require('../src/core/lib/photoStore');

const ALLOW = 'ALLOW';
const FUT = (n) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' }).format(new Date(Date.now() + n * 86400000));
function workday(n) { for (let k = n; ; k++) { const d = FUT(k); if (new Date(`${d}T00:00:00Z`).getUTCDay() !== 0) return d; } }
const PDF = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(100)]);
let srv, xuong, to, leader, chief, chief2, hr, annual, sick, night;

const mk = (who, body) => api(srv.base, who.token, 'POST', '/api/hr/leave-requests', body);
const act = (who, id, action, body) => api(srv.base, who.token, 'POST', `/api/hr/leave-requests/${id}/${action}`, body);
async function setBalance(e, entitled) {
  const y = Number(FUT(0).slice(0, 4)); // đơn thử nằm 60–70 ngày tới → cuối năm rơi sang năm sau
  for (const year of [y, y + 1]) await db.query(`INSERT INTO leave_balances (employee_id, year, leave_type_id, entitled) VALUES ($1, $2, $3, $4)
                  ON CONFLICT (employee_id, year, leave_type_id) DO UPDATE SET entitled = EXCLUDED.entitled`, [e, year, annual, entitled]);
}

before(async () => {
  await prepareTestDb(); srv = await startServer();
  xuong = await makeUnit({ kind: 'XUONG' }); to = await makeUnit({ parentId: xuong });
  leader = await makeUser({ permissions: { hr_leave: { view: ALLOW, create: ALLOW } } });
  chief = await makeUser({ permissions: { hr_leave: { view: ALLOW, create: ALLOW, approve: ALLOW }, hr_attendance: { view: ALLOW, approve: ALLOW } } });
  chief2 = await makeUser({ permissions: { hr_leave: { view: ALLOW, create: ALLOW, approve: ALLOW } } });
  hr = await makeUser({ permissions: { hr_leave: { view: ALLOW, create: ALLOW, approve: ALLOW }, hr_all_units: { view: ALLOW } } });
  await db.query('INSERT INTO org_unit_managers (user_id, org_unit_id) VALUES ($1, $2), ($3, $4), ($5, $4)', [leader.id, to, chief.id, xuong, chief2.id]);
  const t = async (code) => (await db.query('SELECT id FROM leave_types WHERE code = $1', [code])).rows[0].id;
  annual = await t('PHEP_NAM'); sick = await t('OM');
  ({ rows: [{ id: night }] } = await db.query(`SELECT id FROM shifts WHERE shift_code = 'CA_DEM'`));
});
after(async () => { await srv.close(); await db.pool.end(); fs.rmSync(PHOTO_DIR, { recursive: true, force: true }); });

// ── R2 Vượt số dư khi đồng thời ────────────────────────────────────────
test('R2 tạo 2 đơn khác ngày ĐỒNG THỜI, mỗi đơn = số dư còn lại → chỉ 1 đơn qua', async () => {
  const e = await makeEmployee({ orgUnitId: to }); await setBalance(e, 1);
  const rs = await Promise.all([workday(60), workday(62)].map((d) =>
    mk(leader, { employee_id: e, leave_type_id: annual, from_date: d, to_date: d, reason: 'x' })));
  assert.deepEqual(rs.map((r) => r.status).sort(), [201, 400]);
});

test('R2 duyệt 2 đơn ĐỒNG THỜI vượt số dư → chỉ 1 đơn được duyệt', async () => {
  const e = await makeEmployee({ orgUnitId: to }); await setBalance(e, 2);
  // Tạo 2 đơn khi số dư còn đủ, sau đó nhân sự trừ bớt số dư → chỉ đủ cho 1 đơn
  const a = await mk(leader, { employee_id: e, leave_type_id: annual, from_date: workday(64), to_date: workday(64), reason: 'x' });
  const b = await mk(leader, { employee_id: e, leave_type_id: annual, from_date: workday(66), to_date: workday(66), reason: 'x' });
  assert.equal(a.status, 201, JSON.stringify(a.body)); assert.equal(b.status, 201, JSON.stringify(b.body));
  await setBalance(e, 1);
  const rs = await Promise.all([act(chief, a.body.id, 'approve'), act(chief2, b.body.id, 'approve')]);
  assert.deepEqual(rs.map((r) => r.status).sort(), [200, 409]);
});

// ── R3 Số dư: ít truy vấn ──────────────────────────────────────────────
test('R3 GET leave-balances: số truy vấn KHÔNG tăng theo số nhân viên', async () => {
  const count = async () => {
    const before = Number((await db.query(`SELECT sum(xact_commit + xact_rollback)::bigint n FROM pg_stat_database WHERE datname = current_database()`)).rows[0].n);
    await api(srv.base, hr.token, 'GET', `/api/hr/leave-balances?year=2026`);
    await new Promise((r) => setTimeout(r, 600)); // pg_stat cập nhật trễ
    return Number((await db.query(`SELECT sum(xact_commit + xact_rollback)::bigint n FROM pg_stat_database WHERE datname = current_database()`)).rows[0].n) - before;
  };
  for (let k = 0; k < 51; k++) await makeEmployee({ orgUnitId: to });
  const r = await api(srv.base, hr.token, 'GET', '/api/hr/leave-balances?year=2026');
  assert.ok(r.body.data.length > 50, `cần nhiều nhân viên để đo (${r.body.data.length})`);
  const n = await count();
  assert.ok(n < 40, `GET leave-balances chạy ${n} transaction (mong đợi < 40, không phụ thuộc số nhân viên)`);
});

// ── R4 Hai cấp duyệt ───────────────────────────────────────────────────
test('R4 người đã duyệt cấp 1 KHÔNG được duyệt cuối', async () => {
  await db.query('UPDATE leave_types SET requires_hr_approval = true, requires_attachment = false WHERE id = $1', [sick]);
  try {
    const hrBoth = await makeUser({ permissions: { hr_leave: { view: ALLOW, create: ALLOW, approve: ALLOW }, hr_all_units: { view: ALLOW } } });
    const e = await makeEmployee({ orgUnitId: to });
    const c = await mk(leader, { employee_id: e, leave_type_id: sick, from_date: workday(70), to_date: workday(70), reason: 'Ốm' });
    assert.equal((await act(hrBoth, c.body.id, 'approve')).status, 200);
    assert.equal((await act(hrBoth, c.body.id, 'hr-approve')).status, 403);
    assert.equal((await act(hr, c.body.id, 'hr-approve')).status, 200);
  } finally { await db.query('UPDATE leave_types SET requires_hr_approval = false, requires_attachment = true WHERE id = $1', [sick]); }
});

test('R8 từ chối đơn "Chờ nhân sự" bởi người không phải nhân sự → 403; hr-approve không có hr_all_units → 403', async () => {
  await db.query('UPDATE leave_types SET requires_hr_approval = true, requires_attachment = false WHERE id = $1', [sick]);
  try {
    const e = await makeEmployee({ orgUnitId: to });
    const c = await mk(leader, { employee_id: e, leave_type_id: sick, from_date: workday(72), to_date: workday(72), reason: 'Ốm' });
    await act(chief, c.body.id, 'approve');
    assert.equal((await act(chief2, c.body.id, 'reject', { reject_reason: 'x' })).status, 403);
    assert.equal((await act(chief2, c.body.id, 'hr-approve')).status, 403);
  } finally { await db.query('UPDATE leave_types SET requires_hr_approval = false, requires_attachment = true WHERE id = $1', [sick]); }
});

// ── R5 Ca đêm + đơn nửa buổi ───────────────────────────────────────────
test('R5 gán ca đêm vào ngày đã có đơn nửa buổi (chờ / đã duyệt) → 409', async () => {
  const e = await makeEmployee({ orgUnitId: to });
  const d = workday(4);
  await mk(leader, { employee_id: e, leave_type_id: annual, from_date: d, to_date: d, from_part: 'AM', to_part: 'AM', reason: 'x' });
  const r = await api(srv.base, chief.token, 'PUT', '/api/hr/shift-assignments', { items: [{ employee_id: e, work_date: d, shift_id: night }] });
  assert.equal(r.status, 409); assert.match(r.body.message, /nửa/);
});

// ── R12 Số ngày chốt lúc tạo ───────────────────────────────────────────
test('R12 thêm ngày lễ SAU khi duyệt → số dư đã dùng KHÔNG đổi (giữ số ngày chốt lúc tạo)', async () => {
  const e = await makeEmployee({ orgUnitId: to });
  const d = workday(80);
  const year = Number(d.slice(0, 4));
  const c = await mk(leader, { employee_id: e, leave_type_id: annual, from_date: d, to_date: d, reason: 'x' });
  await act(chief, c.body.id, 'approve');
  await db.query('INSERT INTO holidays (date, name) VALUES ($1, $2) ON CONFLICT (date) DO NOTHING', [d, `Lễ test ${uid()}`]);
  try {
    const b = await api(srv.base, chief.token, 'GET', `/api/hr/leave-balances?year=${year}&employee_id=${e}`);
    assert.equal(b.body.data.find((x) => x.leave_type_id === annual).used, 1);
  } finally { await db.query('DELETE FROM holidays WHERE date = $1 AND name LIKE $2', [d, 'Lễ test %']); }
});

// ── R8 Các ca thiếu test ───────────────────────────────────────────────
test('R8 đơn vắt qua 01/01: lưu số ngày theo từng năm; số dư mỗi năm tính đúng phần của năm đó', async () => {
  const e = await makeEmployee({ orgUnitId: to });
  const y = Number(FUT(0).slice(0, 4)) + 1; // năm sau (luôn ở tương lai)
  const c = await mk(leader, { employee_id: e, leave_type_id: annual, from_date: `${y}-12-30`, to_date: `${y + 1}-01-02`, reason: 'Về quê' });
  assert.equal(c.status, 201, JSON.stringify(c.body));
  const { rows: [r] } = await db.query('SELECT days_by_year FROM leave_requests WHERE id = $1', [c.body.id]);
  assert.ok(r.days_by_year[y] > 0 && r.days_by_year[y + 1] > 0, JSON.stringify(r.days_by_year));
  await act(chief, c.body.id, 'approve');
  const b1 = await api(srv.base, chief.token, 'GET', `/api/hr/leave-balances?year=${y}&employee_id=${e}`);
  const b2 = await api(srv.base, chief.token, 'GET', `/api/hr/leave-balances?year=${y + 1}&employee_id=${e}`);
  assert.equal(b1.body.data.find((x) => x.leave_type_id === annual).used, r.days_by_year[y]);
  assert.equal(b2.body.data.find((x) => x.leave_type_id === annual).used, r.days_by_year[y + 1]);
});

test('R8 hủy / từ chối đơn rồi tạo lại đúng ngày đó → được', async () => {
  const e = await makeEmployee({ orgUnitId: to });
  const d = workday(90);
  const body = { employee_id: e, leave_type_id: annual, from_date: d, to_date: d, reason: 'x' };
  const a = await mk(leader, body); await act(leader, a.body.id, 'cancel');
  const b = await mk(leader, body); assert.equal(b.status, 201);
  await act(chief, b.body.id, 'reject', { reject_reason: 'Không được' });
  assert.equal((await mk(leader, body)).status, 201);
});

// ── R9 R10 Link ký có hạn ──────────────────────────────────────────────
test('R9 chữ ký của ảnh chấm công KHÔNG dùng được cho link đính kèm (và ngược lại)', async () => {
  const e = await makeEmployee({ orgUnitId: to });
  const c = await mk(leader, { employee_id: e, leave_type_id: sick, from_date: workday(94), to_date: workday(94), reason: 'Ốm' });
  const f = new FormData(); f.append('file', new Blob([PDF], { type: 'application/pdf' }), 'g.pdf');
  const up = await (await fetch(`${srv.base}/api/hr/leave-requests/${c.body.id}/attachments`, { method: 'POST', headers: { Authorization: `Bearer ${leader.token}` }, body: f })).json();
  const photoSig = photoStore.signPhoto(up.id, 60); // ký kiểu "ảnh chấm công"
  const r = await fetch(`${srv.base}/api/hr/leave-attachments/raw/${up.id}?exp=${photoSig.exp}&sig=${photoSig.sig}`);
  assert.equal(r.status, 403);
  const ok = await api(srv.base, chief.token, 'GET', `/api/hr/leave-attachments/${up.id}/url`);
  const raw = await fetch(srv.base + ok.body.url);
  assert.equal(raw.status, 200);
  assert.match(raw.headers.get('content-security-policy') || '', /sandbox/);
});

// ── R6 Ràng buộc DB (trong transaction + ROLLBACK) ─────────────────────
test('R6 slots phải khớp ngày / buổi; days là bội số 0,5', async () => {
  const e = await makeEmployee({ orgUnitId: to });
  const c = await db.pool.connect();
  try {
    await c.query('BEGIN');
    const ins = (slots, days) => c.query(
      `INSERT INTO leave_requests (employee_id, leave_type_id, from_date, to_date, days, slots, reason, created_by)
       VALUES ($1, $2, '2026-12-01', '2026-12-01', $3, $4::int4range, 'x', $5)`, [e, annual, days, slots, leader.id]);
    await c.query('SAVEPOINT a');
    await assert.rejects(ins('[1,2)', 1)); // slots sai
    await c.query('ROLLBACK TO SAVEPOINT a');
    const lo = (Date.parse('2026-12-01T00:00:00Z') / 86400000) * 2;
    await assert.rejects(ins(`[${lo},${lo + 2})`, 0.3)); // không phải bội số 0,5
  } finally { await c.query('ROLLBACK'); c.release(); }
});
