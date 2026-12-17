// [HR-G2] Kiosk chấm công — 2026-10-23, CHƯA PHÁT HÀNH (file mới)
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const PHOTO_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'hr-kiosk-'));
process.env.PHOTO_STORE = 'local';
process.env.PHOTO_DIR = PHOTO_DIR;
process.env.KIOSK_IDENTIFY_PER_MIN = '10000'; // test gọi identify nhiều lần

const { prepareTestDb, startServer } = require('./helpers/db');
const { makeUser, makeUnit, makeEmployee, api, uid } = require('./helpers/fixtures');
const db = require('../src/core/db');
const { hashPassword } = require('../src/modules/auth/authController');
const { makeDevice, kiosk, punchForm } = require('./helpers/kiosk');
const { purgeExpiredPhotos } = require('../src/modules/hr/photoPurge');

const ALLOW = 'ALLOW';
const PIN = ['24', '68', '13'].join(''); // PIN giả, ghép lúc chạy
const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBPVP8 '), Buffer.alloc(200)]);

let srv, hrAdmin, cfgOnly, thoi, cat, toThoi, empThoi, empThoi2, empCat, dev;

async function setPin(empId) { await db.query('UPDATE employees SET pin_hash = $1 WHERE id = $2', [hashPassword(PIN), empId]); }
async function consent(empId) { await db.query(`UPDATE employees SET face_consent_at = now(), face_consent_version = '2026-10-23' WHERE id = $1`, [empId]); }
const punchCount = async (empId) => (await db.query('SELECT count(*)::int n FROM attendance_punches WHERE employee_id = $1', [empId])).rows[0].n;
async function identify(empId, pin = PIN, device = dev) {
  return kiosk(srv.base, device.token, 'POST', '/api/kiosk/identify', { employee_id: empId, pin });
}

before(async () => {
  await prepareTestDb(); srv = await startServer();
  hrAdmin = await makeUser({ permissions: { hr_config: { view: ALLOW, edit: ALLOW }, hr_all_units: { view: ALLOW },
    hr_attendance: { view: ALLOW }, hr_photo: { view: ALLOW } } });
  cfgOnly = await makeUser({ permissions: { hr_config: { view: ALLOW, edit: ALLOW } } });
  thoi = await makeUnit({ kind: 'XUONG' }); cat = await makeUnit({ kind: 'XUONG' });
  toThoi = await makeUnit({ parentId: thoi });
  empThoi = await makeEmployee({ orgUnitId: toThoi }); empThoi2 = await makeEmployee({ orgUnitId: thoi });
  empCat = await makeEmployee({ orgUnitId: cat });
  for (const e of [empThoi, empThoi2, empCat]) { await setPin(e); await consent(e); }
  dev = await makeDevice(thoi, 0);
});
after(async () => { await srv.close(); await db.pool.end(); fs.rmSync(PHOTO_DIR, { recursive: true, force: true }); });

// ── T3 Đăng ký & duyệt thiết bị ────────────────────────────────────────
test('T3 đăng ký → chờ duyệt → admin duyệt bằng mã → tablet nhận token đúng 1 lần', async () => {
  const reg = await kiosk(srv.base, null, 'POST', '/api/kiosk/register', { name: 'Tablet thử' });
  assert.equal(reg.status, 201, JSON.stringify(reg.body));
  assert.match(reg.body.code, /^[A-Z2-9]{6}$/);
  const claim = () => kiosk(srv.base, null, 'POST', '/api/kiosk/register/claim', { device_id: reg.body.device_id, claim_secret: reg.body.claim_secret });
  assert.equal((await claim()).status, 202);
  assert.equal((await api(srv.base, cfgOnly.token, 'POST', '/api/hr/kiosk-devices/approve', { code: reg.body.code, org_unit_id: thoi })).status, 403);
  const ok = await api(srv.base, hrAdmin.token, 'POST', '/api/hr/kiosk-devices/approve', { code: reg.body.code.toLowerCase(), org_unit_id: thoi, name: 'Tablet Thổi' });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  const c1 = await claim();
  assert.equal(c1.status, 200);
  assert.ok(c1.body.token.length >= 40);
  assert.equal((await claim()).status, 410, 'token chỉ nhận 1 lần');
  const wrongSecret = await kiosk(srv.base, null, 'POST', '/api/kiosk/register/claim', { device_id: reg.body.device_id, claim_secret: 'x'.repeat(43) });
  assert.equal(wrongSecret.status, 404);
  assert.equal((await kiosk(srv.base, c1.body.token, 'GET', '/api/kiosk/time')).status, 200);
  const { rows: [d] } = await db.query('SELECT token_hash FROM kiosk_devices WHERE id = $1', [reg.body.device_id]);
  assert.ok(d.token_hash && !d.token_hash.includes(c1.body.token));
});

test('T3 token sai / thiết bị thu hồi → 401', async () => {
  assert.equal((await kiosk(srv.base, 'khong-dung', 'GET', '/api/kiosk/time')).status, 401);
  assert.equal((await kiosk(srv.base, null, 'GET', '/api/kiosk/time')).status, 401);
  const d = await makeDevice(thoi);
  assert.equal((await api(srv.base, hrAdmin.token, 'POST', `/api/hr/kiosk-devices/${d.id}/revoke`)).status, 200);
  assert.equal((await kiosk(srv.base, d.token, 'GET', '/api/kiosk/roster')).status, 401);
});

test('T3 /kiosk/time đo độ lệch đồng hồ tablet', async () => {
  const d = await makeDevice(thoi);
  const fast = new Date(Date.now() + 120000).toISOString();
  const r = await kiosk(srv.base, d.token, 'GET', '/api/kiosk/time', undefined, { 'X-Client-Time': fast });
  assert.equal(r.status, 200);
  const { rows: [x] } = await db.query('SELECT clock_skew_ms FROM kiosk_devices WHERE id = $1', [d.id]);
  assert.ok(Math.abs(x.clock_skew_ms - 120000) < 5000, String(x.clock_skew_ms));
});

// ── T4 Danh sách tên ───────────────────────────────────────────────────
test('T4 roster: chỉ nhân viên xưởng của tablet (gồm tổ con), không có PIN/hash/SĐT', async () => {
  const r = await kiosk(srv.base, dev.token, 'GET', '/api/kiosk/roster');
  assert.equal(r.status, 200);
  const ids = r.body.employees.map((e) => e.id);
  assert.ok(ids.includes(empThoi) && ids.includes(empThoi2));
  assert.ok(!ids.includes(empCat));
  for (const e of r.body.employees) {
    for (const k of Object.keys(e)) assert.ok(['id', 'name', 'employee_code', 'consent_refused'].includes(k), `lộ trường ${k}`);
  }
  assert.ok(r.body.consent_version);
});

// ── T5 Xác thực PIN ────────────────────────────────────────────────────
test('T5 PIN đúng → phiên chấm + chiều dự kiến VÀO', async () => {
  const r = await identify(empThoi);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.ok(r.body.session);
  assert.equal(r.body.expected_direction, 'IN');
  assert.equal(r.body.needs_consent, false);
});

test('T5 sai PIN tăng đếm, sai lần 5 khóa; đang khóa thì PIN đúng vẫn bị chặn', async () => {
  const e = await makeEmployee({ orgUnitId: thoi }); await setPin(e);
  for (let i = 1; i <= 4; i++) {
    const r = await identify(e, '000000');
    assert.equal(r.status, 401);
    assert.match(r.body.message, new RegExp(`còn ${5 - i} lần`));
  }
  assert.equal((await identify(e, '000000')).status, 423);
  const locked = await identify(e);
  assert.equal(locked.status, 423);
  assert.match(locked.body.message, /khóa/);
});

test('T5 nhân viên xưởng khác chọn theo id → 404; theo mã NV (người xưởng khác, Q5) → 200', async () => {
  assert.equal((await identify(empCat)).status, 404);
  const { rows: [c] } = await db.query('SELECT employee_code FROM employees WHERE id = $1', [empCat]);
  const r = await kiosk(srv.base, dev.token, 'POST', '/api/kiosk/identify', { employee_code: c.employee_code, pin: PIN });
  assert.equal(r.status, 200);
});

test('T5 nhân viên chưa có PIN → 400 hướng dẫn', async () => {
  const e = await makeEmployee({ orgUnitId: thoi });
  const r = await identify(e, '123456');
  assert.equal(r.status, 400);
  assert.match(r.body.message, /chưa có PIN/);
});

// ── T6 Đồng ý NĐ13 ─────────────────────────────────────────────────────
test('T6 lần đầu cần đồng ý; đồng ý → lưu phiên bản + audit; từ chối → lưu refused_at', async () => {
  const e = await makeEmployee({ orgUnitId: thoi }); await setPin(e);
  const s = await identify(e);
  assert.equal(s.body.needs_consent, true);
  const a = await kiosk(srv.base, dev.token, 'POST', '/api/kiosk/consent', { session: s.body.session, accept: true });
  assert.equal(a.status, 200, JSON.stringify(a.body));
  const { rows: [x] } = await db.query('SELECT face_consent_at, face_consent_version FROM employees WHERE id = $1', [e]);
  assert.ok(x.face_consent_at); assert.ok(x.face_consent_version);
  const { rows: [log] } = await db.query(`SELECT count(*)::int n FROM hr_audit_logs WHERE entity = 'employee' AND entity_id = $1 AND action = 'face_consent'`, [e]);
  assert.equal(log.n, 1);
  const e2 = await makeEmployee({ orgUnitId: thoi }); await setPin(e2);
  const s2 = await identify(e2);
  await kiosk(srv.base, dev.token, 'POST', '/api/kiosk/consent', { session: s2.body.session, accept: false });
  const { rows: [y] } = await db.query('SELECT face_consent_refused_at FROM employees WHERE id = $1', [e2]);
  assert.ok(y.face_consent_refused_at);
});

// ── T7 Chấm công ───────────────────────────────────────────────────────
test('T7 chấm VÀO có ảnh; gửi lại cùng idempotency_key → cùng bản ghi', async () => {
  const e = await makeEmployee({ orgUnitId: toThoi }); await setPin(e); await consent(e);
  const s = await identify(e);
  const key = `idem-${uid()}${uid()}`;
  const r1 = await kiosk(srv.base, dev.token, 'POST', '/api/kiosk/punch', punchForm({ session: s.body.session, idempotency_key: key }, WEBP));
  assert.equal(r1.status, 201, JSON.stringify(r1.body));
  assert.equal(r1.body.direction, 'IN');
  assert.ok(r1.body.punched_at);
  const r2 = await kiosk(srv.base, dev.token, 'POST', '/api/kiosk/punch', punchForm({ session: s.body.session, idempotency_key: key }, WEBP));
  assert.equal(r2.status, 200);
  assert.equal(r2.body.id, r1.body.id);
  assert.equal(await punchCount(e), 1);
  const { rows: [p] } = await db.query('SELECT p.pin_verified, p.source, ph.storage_key FROM attendance_punches p JOIN punch_photos ph ON ph.id = p.photo_id WHERE p.id = $1', [r1.body.id]);
  assert.equal(p.pin_verified, true); assert.equal(p.source, 'online');
  assert.ok(fs.existsSync(path.join(PHOTO_DIR, ...p.storage_key.split('/'))));
});

test('T7 phiên đã dùng → 401; chấm lại trong 2 phút → báo trùng, không tạo bản ghi', async () => {
  const e = await makeEmployee({ orgUnitId: thoi }); await setPin(e); await consent(e);
  const s = await identify(e);
  await kiosk(srv.base, dev.token, 'POST', '/api/kiosk/punch', punchForm({ session: s.body.session, idempotency_key: `a-${uid()}` }, WEBP));
  const reuse = await kiosk(srv.base, dev.token, 'POST', '/api/kiosk/punch', punchForm({ session: s.body.session, idempotency_key: `b-${uid()}` }, WEBP));
  assert.equal(reuse.status, 401);
  const s2 = await identify(e);
  const dup = await kiosk(srv.base, dev.token, 'POST', '/api/kiosk/punch', punchForm({ session: s2.body.session, idempotency_key: `c-${uid()}` }, WEBP));
  assert.equal(dup.status, 200);
  assert.equal(dup.body.duplicate, true);
  assert.match(dup.body.message, /vừa chấm/);
  assert.equal(await punchCount(e), 1);
});

test('T7 đã VÀO 3 giờ trước → lần này RA', async () => {
  const e = await makeEmployee({ orgUnitId: thoi }); await setPin(e); await consent(e);
  await db.query(`INSERT INTO attendance_punches (employee_id, punched_at, direction, work_date, source, idempotency_key, pin_verified)
                  VALUES ($1, now() - interval '3 hours', 'IN', ((now() - interval '3 hours') AT TIME ZONE 'Asia/Ho_Chi_Minh')::date, 'online', $2, true)`, [e, `old-${uid()}`]);
  const s = await identify(e);
  assert.equal(s.body.expected_direction, 'OUT');
  const r = await kiosk(srv.base, dev.token, 'POST', '/api/kiosk/punch', punchForm({ session: s.body.session, idempotency_key: `o-${uid()}` }, WEBP));
  assert.equal(r.body.direction, 'OUT');
});

test('T7 ảnh sai định dạng → 400; ảnh quá 300 KB → 413; thiếu ảnh khi đã đồng ý → 400', async () => {
  const e = await makeEmployee({ orgUnitId: thoi }); await setPin(e); await consent(e);
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
  const s1 = await identify(e);
  assert.equal((await kiosk(srv.base, dev.token, 'POST', '/api/kiosk/punch', punchForm({ session: s1.body.session, idempotency_key: `p-${uid()}` }, png))).status, 400);
  const s2 = await identify(e);
  const big = Buffer.concat([WEBP, Buffer.alloc(310 * 1024)]);
  assert.equal((await kiosk(srv.base, dev.token, 'POST', '/api/kiosk/punch', punchForm({ session: s2.body.session, idempotency_key: `q-${uid()}` }, big))).status, 413);
  const s3 = await identify(e);
  assert.equal((await kiosk(srv.base, dev.token, 'POST', '/api/kiosk/punch', punchForm({ session: s3.body.session, idempotency_key: `r-${uid()}` }))).status, 400);
  assert.equal(await punchCount(e), 0);
});

test('T7 từ chối chụp ảnh (Q4) → chấm được không ảnh, cần xác nhận', async () => {
  const e = await makeEmployee({ orgUnitId: thoi }); await setPin(e);
  await db.query('UPDATE employees SET face_consent_refused_at = now() WHERE id = $1', [e]);
  const s = await identify(e);
  assert.equal(s.body.needs_consent, false);
  const r = await kiosk(srv.base, dev.token, 'POST', '/api/kiosk/punch', punchForm({ session: s.body.session, idempotency_key: `n-${uid()}` }));
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.needs_review, true);
});

test('T7 phiên của tablet này không dùng được ở tablet khác', async () => {
  const other = await makeDevice(thoi, 0);
  const s = await identify(empThoi2);
  const r = await kiosk(srv.base, other.token, 'POST', '/api/kiosk/punch', punchForm({ session: s.body.session, idempotency_key: `z-${uid()}` }, WEBP));
  assert.equal(r.status, 401);
});

// ── T8 Offline ─────────────────────────────────────────────────────────
test('T8 offline (Q1, Q2): không PIN → pin_verified=false, cần xác nhận; giờ đã trừ độ lệch; gửi lại không trùng', async () => {
  const d = await makeDevice(thoi, 60000); // tablet nhanh 60 giây
  const e = await makeEmployee({ orgUnitId: thoi }); await consent(e);
  const clientTime = new Date(Date.now() - 30 * 60000 + 60000); // chấm 30 phút trước theo giờ thật
  const key = `off-${uid()}${uid()}`;
  const form = () => punchForm({ offline: '1', employee_id: e, client_captured_at: clientTime.toISOString(), idempotency_key: key }, WEBP);
  const r = await kiosk(srv.base, d.token, 'POST', '/api/kiosk/punch', form());
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const { rows: [p] } = await db.query('SELECT * FROM attendance_punches WHERE id = $1', [r.body.id]);
  assert.equal(p.source, 'offline'); assert.equal(p.pin_verified, false); assert.equal(p.needs_review, true);
  assert.match(p.review_reason, /PIN/);
  assert.ok(Math.abs(new Date(p.punched_at) - (Date.now() - 30 * 60000)) < 10000);
  assert.equal((await kiosk(srv.base, d.token, 'POST', '/api/kiosk/punch', form())).status, 200);
  assert.equal(await punchCount(e), 1);
});

test('T8 offline: nhân viên không thuộc xưởng của tablet → 404', async () => {
  const r = await kiosk(srv.base, dev.token, 'POST', '/api/kiosk/punch',
    punchForm({ offline: '1', employee_id: empCat, client_captured_at: new Date().toISOString(), idempotency_key: `x-${uid()}` }, WEBP));
  assert.equal(r.status, 404);
});

// ── T9 Xem lần chấm & ảnh ──────────────────────────────────────────────
test('T9 danh sách lần chấm + link ảnh ký có hạn + audit; chữ ký sai → 403; không quyền ảnh → 403', async () => {
  const e = await makeEmployee({ orgUnitId: thoi }); await setPin(e); await consent(e);
  const s = await identify(e);
  const pr = await kiosk(srv.base, dev.token, 'POST', '/api/kiosk/punch', punchForm({ session: s.body.session, idempotency_key: `v-${uid()}` }, WEBP));
  const list = await api(srv.base, hrAdmin.token, 'GET', `/api/hr/punches?employee_id=${e}`);
  assert.equal(list.status, 200, JSON.stringify(list.body));
  const row = list.body.data.find((x) => x.id === pr.body.id);
  assert.ok(row.photo_id);
  const u = await api(srv.base, hrAdmin.token, 'GET', `/api/hr/photos/${row.photo_id}/url`);
  assert.equal(u.status, 200);
  const raw = await fetch(srv.base + u.body.url);
  assert.equal(raw.status, 200);
  assert.equal(raw.headers.get('content-type'), 'image/webp');
  assert.ok(Buffer.from(await raw.arrayBuffer()).equals(WEBP));
  const bad = await fetch(srv.base + u.body.url.replace(/sig=[^&]+/, 'sig=AAAA'));
  assert.equal(bad.status, 403);
  const { rows: [log] } = await db.query(`SELECT count(*)::int n FROM hr_audit_logs WHERE action = 'view_photo' AND entity_id = $1`, [row.photo_id]);
  assert.equal(log.n, 1);
  const noPhotoPerm = await makeUser({ permissions: { hr_attendance: { view: ALLOW } } });
  assert.equal((await api(srv.base, noPhotoPerm.token, 'GET', `/api/hr/photos/${row.photo_id}/url`)).status, 403);
});

test('T9 bật lọc theo tổ: không xem được ảnh nhân viên ngoài phạm vi (404)', async () => {
  const leader = await makeUser({ permissions: { hr_attendance: { view: ALLOW }, hr_photo: { view: ALLOW } } });
  await db.query('INSERT INTO org_unit_managers (user_id, org_unit_id) VALUES ($1, $2)', [leader.id, cat]);
  const s = await identify(empThoi2);
  const pr = await kiosk(srv.base, dev.token, 'POST', '/api/kiosk/punch', punchForm({ session: s.body.session, idempotency_key: `w-${uid()}` }, WEBP));
  const { rows: [p] } = await db.query('SELECT photo_id FROM attendance_punches WHERE id = $1', [pr.body.id]);
  await db.query(`UPDATE app_settings SET value = '1' WHERE key = 'hr_scope_by_unit'`);
  try {
    assert.equal((await api(srv.base, leader.token, 'GET', `/api/hr/photos/${p.photo_id}/url`)).status, 404);
    const list = await api(srv.base, leader.token, 'GET', `/api/hr/punches?employee_id=${empThoi2}`);
    assert.deepEqual(list.body.data, []);
  } finally { await db.query(`UPDATE app_settings SET value = '0' WHERE key = 'hr_scope_by_unit'`); }
});

// ── T10 Dọn ảnh quá hạn ────────────────────────────────────────────────
test('T10 ảnh quá hạn bị xóa file + đánh dấu purged_at; ảnh còn hạn giữ nguyên; xem ảnh đã xóa → 410', async () => {
  const e = await makeEmployee({ orgUnitId: thoi }); await setPin(e); await consent(e);
  const s = await identify(e);
  const pr = await kiosk(srv.base, dev.token, 'POST', '/api/kiosk/punch', punchForm({ session: s.body.session, idempotency_key: `t-${uid()}` }, WEBP));
  const { rows: [p] } = await db.query('SELECT ph.id, ph.storage_key FROM attendance_punches a JOIN punch_photos ph ON ph.id = a.photo_id WHERE a.id = $1', [pr.body.id]);
  const file = path.join(PHOTO_DIR, ...p.storage_key.split('/'));
  await purgeExpiredPhotos(db, { now: new Date() });
  assert.ok(fs.existsSync(file), 'ảnh còn hạn không được xóa');
  const r = await purgeExpiredPhotos(db, { now: new Date(Date.now() + 181 * 86400000) });
  assert.ok(r.purged >= 1);
  assert.ok(!fs.existsSync(file));
  const { rows: [x] } = await db.query('SELECT purged_at FROM punch_photos WHERE id = $1', [p.id]);
  assert.ok(x.purged_at);
  const u = await api(srv.base, hrAdmin.token, 'GET', `/api/hr/photos/${p.id}/url`);
  assert.equal(u.status, 410);
});
