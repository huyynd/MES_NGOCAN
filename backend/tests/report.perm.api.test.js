// Q8 / S1-25 — QUYỀN XEM BÁO CÁO KPI / MÁY / NHÂN VIÊN.
// Plan: docs/ai/plans/2026-12-05-q8-quyen-bao-cao.md · Quyết định: D11.
//
// Trước bản này: trong 7 route báo cáo chỉ 2 route có chốt quyền (/reports/director, /reports/output).
// Năm route còn lại AI ĐĂNG NHẬP CŨNG GỌI ĐƯỢC:
//   • /reports/kpi, /reports/detailed, /reports/machines — không chốt gì.
//   • /reports/employees — có lọc "tự xem mình" NHƯNG chỉ khi tài khoản gắn công nhân
//     (linked_worker). Tài khoản KHÔNG gắn và KHÔNG có quyền gì vẫn xem HẾT hiệu suất mọi người.
//   • /reports/employees/:worker/tasks — chỉ chặn khi tài khoản gắn công nhân mà đòi xem người khác.
//
// Q8 chốt 2026-12-05: giám đốc + quản lý xem hết; nhân viên chỉ xem số của CHÍNH MÌNH.
process.env.TEST_PGDATABASE = process.env.TEST_PGDATABASE || 'mes_test_report_perm';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { prepareTestDb, startServer } = require('./helpers/db');
const { makeUser, api, uid, testCode } = require('./helpers/fixtures');
const db = require('../src/core/db');

let srv, nobody, kpiUser, directorUser, empUser, admin, congNhan;
const TEN_CN = 'Công nhân Q8';
const TEN_CN_KHAC = 'Công nhân khác Q8';

/** Tài khoản gắn cố định với một công nhân (nhân viên xưởng, chỉ được xem số của mình). */
async function makeLinkedUser(tenCongNhan, permissions = {}) {
  const u = await makeUser({ permissions });
  await db.query(`UPDATE users SET linked_worker = $1 WHERE id = $2`, [tenCongNhan, u.id]);
  return u;
}

before(async () => {
  await prepareTestDb();
  srv = await startServer();
  nobody       = await makeUser({ permissions: { production: { view: 'ALLOW' } } });   // đăng nhập được, không quyền báo cáo
  kpiUser      = await makeUser({ permissions: { reports: { view: 'ALLOW' } } });
  directorUser = await makeUser({ permissions: { rep_director: { view: 'ALLOW' } } });
  empUser      = await makeUser({ permissions: { rep_employee: { view: 'ALLOW' } } });
  admin        = await makeUser({ isAdmin: true });
  congNhan     = await makeLinkedUser(TEN_CN);                                        // nhân viên xưởng, KHÔNG quyền báo cáo
});
after(async () => { await srv?.close(); await db.pool.end(); });

const call = (who, path) => api(srv.base, who.token, 'GET', path);

// Ba báo cáo "của cả xưởng": KPI, chi tiết, máy.
const BAO_CAO_XUONG = ['/api/reports/kpi', '/api/reports/detailed', '/api/reports/machines'];
// Hai báo cáo nhân viên.
const BAO_CAO_NV = ['/api/reports/employees', `/api/reports/employees/${encodeURIComponent(TEN_CN)}/tasks`];

// ── 1. Không quyền → 403 ở cả 5 route ───────────────────────────────────────
test('Q8: tài khoản KHÔNG có quyền báo cáo → 403 ở cả 5 route', async () => {
  for (const path of [...BAO_CAO_XUONG, ...BAO_CAO_NV]) {
    const r = await call(nobody, path);
    assert.equal(r.status, 403, `${path} → ${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
  }
});

// ── 2. Có quyền → vào được ──────────────────────────────────────────────────
test('Q8: quyền "Báo cáo KPI" (reports.view) → xem được KPI / chi tiết / máy', async () => {
  for (const path of BAO_CAO_XUONG) {
    const r = await call(kpiUser, path);
    assert.equal(r.status, 200, `${path} → ${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
  }
});

test('Q8: quyền "Báo cáo giám đốc" (rep_director.view) → xem được cả 5 báo cáo', async () => {
  for (const path of [...BAO_CAO_XUONG, ...BAO_CAO_NV]) {
    const r = await call(directorUser, path);
    assert.equal(r.status, 200, `${path} → ${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
  }
});

test('Q8: quyền "Hiệu suất nhân viên" (rep_employee.view) → xem được báo cáo nhân viên', async () => {
  for (const path of BAO_CAO_NV) {
    const r = await call(empUser, path);
    assert.equal(r.status, 200, `${path} → ${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
  }
});

test('Q8: admin luôn xem được cả 5 báo cáo', async () => {
  for (const path of [...BAO_CAO_XUONG, ...BAO_CAO_NV]) {
    const r = await call(admin, path);
    assert.equal(r.status, 200, `${path} → ${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
  }
});

test('Q8: quyền "Hiệu suất nhân viên" KHÔNG mở được báo cáo KPI / máy (quyền tách riêng)', async () => {
  for (const path of BAO_CAO_XUONG) {
    assert.equal((await call(empUser, path)).status, 403, `${path} không được mở bằng rep_employee`);
  }
});

// ── 3. "Tự xem mình" của nhân viên xưởng KHÔNG bị vỡ ───────────────────────
test('Q8: nhân viên gắn công nhân, không quyền báo cáo → xem được ĐÚNG dòng của mình', async () => {
  const r = await call(congNhan, '/api/reports/employees');
  assert.equal(r.status, 200, `phải cho qua để tự xem mình: ${JSON.stringify(r.body).slice(0, 200)}`);
  const ten = (r.body.data || []).map((x) => x.worker);
  assert.ok(!ten.some((t) => t && t !== TEN_CN),
    `chỉ được thấy "${TEN_CN}", đang thấy: ${ten.join(' | ')}`);
});

test('Q8: nhân viên gắn công nhân xem chi tiết CỦA MÌNH → 200', async () => {
  const r = await call(congNhan, `/api/reports/employees/${encodeURIComponent(TEN_CN)}/tasks`);
  assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 200));
});

test('Q8: nhân viên gắn công nhân xem chi tiết NGƯỜI KHÁC → 403', async () => {
  const r = await call(congNhan, `/api/reports/employees/${encodeURIComponent(TEN_CN_KHAC)}/tasks`);
  assert.equal(r.status, 403, `xem người khác phải bị chặn, đang là ${r.status}`);
});

test('Q8: nhân viên gắn công nhân KHÔNG vào được KPI / chi tiết / máy', async () => {
  // Số của cả xưởng không phải "số của mình" — quyết định Q8.
  for (const path of BAO_CAO_XUONG) {
    const r = await call(congNhan, path);
    assert.equal(r.status, 403, `${path} → ${r.status}: nhân viên xưởng chỉ được xem số của mình`);
  }
});

test('Q8: nhân viên gắn công nhân mà ĐƯỢC cấp quyền thì xem được hết', async () => {
  // Không khóa cứng theo linked_worker: cấp quyền là xem được, như mọi chốt quyền khác.
  const cnCoQuyen = await makeLinkedUser(`${TEN_CN} ${uid()}`, { rep_employee: { view: 'ALLOW' }, reports: { view: 'ALLOW' } });
  for (const path of BAO_CAO_XUONG) {
    assert.equal((await call(cnCoQuyen, path)).status, 200, `${path} phải mở khi đã cấp reports.view`);
  }
});

// ── 4. Chưa đăng nhập ───────────────────────────────────────────────────────
test('Q8: không có token → 401 ở cả 5 route', async () => {
  for (const path of [...BAO_CAO_XUONG, ...BAO_CAO_NV]) {
    const r = await api(srv.base, null, 'GET', path);
    assert.ok([401, 403].includes(r.status), `${path} → ${r.status}, phải 401/403`);
  }
});
