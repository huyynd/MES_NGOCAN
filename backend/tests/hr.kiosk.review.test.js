// [HR-G2] Sửa theo review G2 (docs/ai/reviews/2026-10-23-hr-g2-review.md) — 2026-10-23, CHƯA PHÁT HÀNH (file mới)
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const PHOTO_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'hr-review-'));
process.env.PHOTO_STORE = 'local';
process.env.PHOTO_DIR = PHOTO_DIR;
process.env.KIOSK_IDENTIFY_PER_MIN = '10000';
process.env.KIOSK_OFFLINE_PER_DAY = '3'; // hạn mức nhỏ để test (#1)

const { prepareTestDb, startServer } = require('./helpers/db');
const { makeUser, makeUnit, makeEmployee, api, uid } = require('./helpers/fixtures');
const db = require('../src/core/db');
const { hashPassword } = require('../src/modules/auth/authController');
const { makeDevice, kiosk, punchForm } = require('./helpers/kiosk');
const photoStore = require('../src/core/lib/photoStore');
const { purgeExpiredPhotos, reconcileOrphanPhotos, cleanupExpiredRegistrations } = require('../src/modules/hr/photoPurge');

const PIN = ['24', '68', '13'].join('');
const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBPVP8 '), Buffer.alloc(200)]);
const ALLOW = 'ALLOW';
let srv, unit, hrAdmin;

async function emp(opts = {}) {
  const e = await makeEmployee({ orgUnitId: opts.unit || unit });
  await db.query(`UPDATE employees SET pin_hash = $1, face_consent_at = now(), face_consent_version = '2026-10-23' WHERE id = $2`, [hashPassword(PIN), e]);
  return e;
}
const offlineForm = (e, t, extra = {}, photo = WEBP) => punchForm({ offline: '1', employee_id: e, client_captured_at: t.toISOString(), idempotency_key: `k-${uid()}${uid()}`, ...extra }, photo);
const minsAgo = (m) => new Date(Date.now() - m * 60000);
const count = async (e) => (await db.query('SELECT count(*)::int n FROM attendance_punches WHERE employee_id = $1', [e])).rows[0].n;

before(async () => {
  await prepareTestDb(); srv = await startServer();
  unit = await makeUnit({ kind: 'XUONG' });
  hrAdmin = await makeUser({ permissions: { hr_attendance: { view: ALLOW }, hr_photo: { view: ALLOW }, hr_all_units: { view: ALLOW } } });
});
after(async () => { await srv.close(); await db.pool.end(); fs.rmSync(PHOTO_DIR, { recursive: true, force: true }); });

// ── #1 Lạm dụng chế độ offline ─────────────────────────────────────────
test('#1 offline: nhân viên đã nghỉ → 404', async () => {
  const d = await makeDevice(unit, 0); const e = await emp();
  await db.query(`UPDATE employees SET status = 'Không hoạt động' WHERE id = $1`, [e]);
  assert.equal((await kiosk(srv.base, d.token, 'POST', '/api/kiosk/punch', offlineForm(e, minsAgo(10)))).status, 404);
});

test('#1 offline: cũ hơn 7 ngày → từ chối (400), không ghi', async () => {
  const d = await makeDevice(unit, 0); const e = await emp();
  const r = await kiosk(srv.base, d.token, 'POST', '/api/kiosk/punch', offlineForm(e, new Date(Date.now() - 8 * 86400000)));
  assert.equal(r.status, 400);
  assert.match(r.body.message, /quá cũ/);
  assert.equal(await count(e), 0);
});

test('#1 offline: bắt buộc có ảnh (trừ người đã từ chối chụp)', async () => {
  const d = await makeDevice(unit, 0); const e = await emp();
  assert.equal((await kiosk(srv.base, d.token, 'POST', '/api/kiosk/punch', offlineForm(e, minsAgo(10), {}, null))).status, 400);
});

test('#1 offline: hạn mức số lần chấm offline / tablet / ngày → 429', async () => {
  const d = await makeDevice(unit, 0);
  for (let i = 0; i < 3; i++) {
    const r = await kiosk(srv.base, d.token, 'POST', '/api/kiosk/punch', offlineForm(await emp(), minsAgo(30)));
    assert.equal(r.status, 201, JSON.stringify(r.body));
  }
  const over = await kiosk(srv.base, d.token, 'POST', '/api/kiosk/punch', offlineForm(await emp(), minsAgo(30)));
  assert.equal(over.status, 429);
});

// ── #3 Chặn trùng 2 phía cho bản offline đến trễ ───────────────────────
test('#3 offline đến trễ, cách lần chấm SAU < 2 phút → báo trùng, không ghi', async () => {
  const d = await makeDevice(unit, 0); const e = await emp();
  await db.query(`INSERT INTO attendance_punches (employee_id, device_id, punched_at, direction, work_date, source, idempotency_key, pin_verified)
                  VALUES ($1, $2, now() - interval '10 minutes', 'IN', current_date, 'online', $3, true)`, [e, d.id, `x-${uid()}`]);
  const r = await kiosk(srv.base, d.token, 'POST', '/api/kiosk/punch', offlineForm(e, minsAgo(11)));
  assert.equal(r.status, 200);
  assert.equal(r.body.duplicate, true);
  assert.equal(await count(e), 1);
});

test('#22 offline đến trễ có lần chấm sau (> 2 phút) → ghi nhưng cần xác nhận', async () => {
  const d = await makeDevice(unit, 0); const e = await emp();
  await db.query(`INSERT INTO attendance_punches (employee_id, device_id, punched_at, direction, work_date, source, idempotency_key, pin_verified)
                  VALUES ($1, $2, now() - interval '10 minutes', 'IN', current_date, 'online', $3, true)`, [e, d.id, `y-${uid()}`]);
  const r = await kiosk(srv.base, d.token, 'POST', '/api/kiosk/punch', offlineForm(e, minsAgo(60)));
  assert.equal(r.status, 201);
  const { rows: [p] } = await db.query('SELECT review_reason FROM attendance_punches WHERE id = $1', [r.body.id]);
  assert.match(p.review_reason, /lần chấm sau/);
});

test('#22 hai request đồng thời cùng idempotency_key → 1 bản ghi', async () => {
  const d = await makeDevice(unit, 0); const e = await emp();
  const key = `same-${uid()}${uid()}`;
  const t = minsAgo(5).toISOString();
  const rs = await Promise.all([1, 2, 3].map(() => kiosk(srv.base, d.token, 'POST', '/api/kiosk/punch',
    punchForm({ offline: '1', employee_id: e, client_captured_at: t, idempotency_key: key }, WEBP))));
  assert.ok(rs.every((r) => r.status === 201 || r.status === 200), JSON.stringify(rs.map((r) => r.status)));
  assert.equal(new Set(rs.map((r) => r.body.id)).size, 1);
  assert.equal(await count(e), 1);
});

test('#22 offline của người đã từ chối chụp ảnh: không ảnh vẫn ghi, cần xác nhận', async () => {
  const d = await makeDevice(unit, 0); const e = await emp();
  await db.query('UPDATE employees SET face_consent_refused_at = now() + interval \'1 second\' WHERE id = $1', [e]);
  const r = await kiosk(srv.base, d.token, 'POST', '/api/kiosk/punch', offlineForm(e, minsAgo(5), {}, null));
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.needs_review, true);
});

// ── #5 #7 Trigger bất biến ─────────────────────────────────────────────
test('#5 TRUNCATE attendance_punches bị chặn', async () => {
  // Chạy trong transaction + ROLLBACK: nếu chưa có trigger chặn (bước RED) cũng không xóa thật dữ liệu DB test
  const c = await db.pool.connect();
  try {
    await c.query('BEGIN');
    // Bị chặn bởi trigger "bất biến" hoặc (từ G3) bởi khóa ngoại của punch_reviews / attendance_corrections
    await assert.rejects(c.query('TRUNCATE attendance_punches'), /bất biến|foreign key/);
  } finally { await c.query('ROLLBACK'); c.release(); }
});

test('#7 photo_id chỉ được gắn khi đang NULL và ảnh phải cùng nhân viên', async () => {
  const d = await makeDevice(unit, 0); const e = await emp(); const other = await emp();
  const r = await kiosk(srv.base, d.token, 'POST', '/api/kiosk/punch', offlineForm(e, minsAgo(5)));
  await assert.rejects(db.query('UPDATE attendance_punches SET photo_id = NULL WHERE id = $1', [r.body.id]), /bất biến/);
  const { rows: [ph] } = await db.query(
    `INSERT INTO punch_photos (storage_key, mime, bytes, taken_at, employee_id) VALUES ($1, 'image/webp', 10, now(), $2) RETURNING id`,
    [photoStore.makeKey(new Date(), 'image/webp'), other]);
  const { rows: [noPhoto] } = await db.query(
    `INSERT INTO attendance_punches (employee_id, punched_at, direction, work_date, source, idempotency_key)
     VALUES ($1, now() - interval '3 hours', 'IN', (now() - interval '3 hours')::date, 'online', $2) RETURNING id`, [e, `np-${uid()}`]);
  await assert.rejects(db.query('UPDATE attendance_punches SET photo_id = $1 WHERE id = $2', [ph.id, noPhoto.id]), /cùng nhân viên/);
});

test('#18 work_date phải khớp punched_at (cùng ngày hoặc ngày trước, giờ VN)', async () => {
  const e = await emp();
  await assert.rejects(db.query(
    `INSERT INTO attendance_punches (employee_id, punched_at, direction, work_date, source, idempotency_key)
     VALUES ($1, now(), 'IN', current_date - 5, 'online', $2)`, [e, `wd-${uid()}`]));
});

// ── #6 Dò mã nhân viên / dò PIN ────────────────────────────────────────
test('#6 "Người xưởng khác": mã không tồn tại / chưa có PIN / sai PIN → cùng 1 thông báo 401', async () => {
  const d = await makeDevice(unit, 0);
  const noPin = await makeEmployee({ orgUnitId: unit });
  const { rows: [np] } = await db.query('SELECT employee_code FROM employees WHERE id = $1', [noPin]);
  const e = await emp();
  const { rows: [ok] } = await db.query('SELECT employee_code FROM employees WHERE id = $1', [e]);
  const rs = [
    await kiosk(srv.base, d.token, 'POST', '/api/kiosk/identify', { employee_code: `KHONGCO${uid()}`, pin: '111111' }),
    await kiosk(srv.base, d.token, 'POST', '/api/kiosk/identify', { employee_code: np.employee_code, pin: '111111' }),
    await kiosk(srv.base, d.token, 'POST', '/api/kiosk/identify', { employee_code: ok.employee_code, pin: '111111' }),
  ];
  assert.deepEqual(rs.map((r) => r.status), [401, 401, 401]);
  assert.equal(new Set(rs.map((r) => r.body.message)).size, 1);
});

test('#6 khóa tăng dần: bộ đếm không reset sau khóa, lần khóa 2 dài gấp đôi', async () => {
  const d = await makeDevice(unit, 0); const e = await emp();
  const wrong = () => kiosk(srv.base, d.token, 'POST', '/api/kiosk/identify', { employee_id: e, pin: '000000' });
  for (let i = 0; i < 5; i++) await wrong();
  const { rows: [a] } = await db.query(`SELECT pin_failed_count, extract(epoch from pin_locked_until - now()) s FROM employees WHERE id = $1`, [e]);
  assert.equal(a.pin_failed_count, 5);
  assert.ok(a.s > 14 * 60 && a.s <= 15 * 60);
  await db.query('UPDATE employees SET pin_locked_until = now() - interval \'1 second\' WHERE id = $1', [e]);
  for (let i = 0; i < 5; i++) await wrong();
  const { rows: [b] } = await db.query(`SELECT extract(epoch from pin_locked_until - now()) s FROM employees WHERE id = $1`, [e]);
  assert.ok(b.s > 29 * 60 && b.s <= 30 * 60, String(b.s));
});

test('#6 tablet nhập sai PIN quá nhiều trong 10 phút → 429 cho cả tablet', async () => {
  const d = await makeDevice(unit, 0);
  let last;
  for (let i = 0; i < 21; i++) {
    last = await kiosk(srv.base, d.token, 'POST', '/api/kiosk/identify', { employee_id: await emp(), pin: '000000' });
  }
  assert.equal(last.status, 429);
});

// ── #13 #15 Phiên ──────────────────────────────────────────────────────
test('#13 mỗi phiên chỉ trả lời đồng ý chụp ảnh 1 lần', async () => {
  const d = await makeDevice(unit, 0); const e = await emp();
  await db.query('UPDATE employees SET face_consent_at = NULL WHERE id = $1', [e]);
  const s = await kiosk(srv.base, d.token, 'POST', '/api/kiosk/identify', { employee_id: e, pin: PIN });
  assert.equal((await kiosk(srv.base, d.token, 'POST', '/api/kiosk/consent', { session: s.body.session, accept: true })).status, 200);
  assert.equal((await kiosk(srv.base, d.token, 'POST', '/api/kiosk/consent', { session: s.body.session, accept: false })).status, 409);
});

test('#15 nhân viên bị đánh dấu xóa trong lúc phiên còn hạn → 404, không 500', async () => {
  const d = await makeDevice(unit, 0); const e = await emp();
  const s = await kiosk(srv.base, d.token, 'POST', '/api/kiosk/identify', { employee_id: e, pin: PIN });
  await db.query('UPDATE employees SET is_deleted = TRUE WHERE id = $1', [e]);
  const r = await kiosk(srv.base, d.token, 'POST', '/api/kiosk/punch', punchForm({ session: s.body.session, idempotency_key: `d-${uid()}` }, WEBP));
  assert.equal(r.status, 404);
});

// ── #14 Đăng ký rác ────────────────────────────────────────────────────
test('#14 dọn yêu cầu đăng ký hết hạn; quá nhiều yêu cầu đang chờ → 429', async () => {
  await db.query(`INSERT INTO kiosk_devices (register_code, register_expires_at, claim_hash) VALUES ($1, now() - interval '2 days', $2)`,
    [`E${uid()}`.slice(0, 8), 'a'.repeat(64)]);
  const r = await cleanupExpiredRegistrations(db);
  assert.ok(r.deleted >= 1);
  await db.query(`INSERT INTO kiosk_devices (register_code, register_expires_at, claim_hash)
                  SELECT 'P' || substr(md5(random()::text), 1, 7), now() + interval '10 minutes', repeat('b', 64) FROM generate_series(1, 50)`);
  const over = await kiosk(srv.base, null, 'POST', '/api/kiosk/register', { name: 'x' });
  assert.equal(over.status, 429);
  await db.query(`DELETE FROM kiosk_devices WHERE status = 'Chờ duyệt' AND register_code LIKE 'P%'`);
});

// ── #8 Danh sách lần chấm ──────────────────────────────────────────────
test('#8 lần chấm: khoảng ngày > 62 ngày → 400; trả {data, truncated}', async () => {
  const bad = await api(srv.base, hrAdmin.token, 'GET', '/api/hr/punches?from=2026-01-01&to=2026-06-01');
  assert.equal(bad.status, 400);
  const ok = await api(srv.base, hrAdmin.token, 'GET', '/api/hr/punches');
  assert.equal(ok.status, 200);
  assert.ok(Array.isArray(ok.body.data));
  assert.equal(typeof ok.body.truncated, 'boolean');
});

// ── #9 #16 Ảnh ─────────────────────────────────────────────────────────
test('#9 file ảnh mồ côi (không có trong DB, cũ hơn 1 giờ) bị dọn; ảnh có trong DB giữ nguyên', async () => {
  const orphan = photoStore.makeKey(new Date(), 'image/webp');
  await photoStore.save(orphan, WEBP, 'image/webp');
  const old = new Date(Date.now() - 2 * 3600000);
  fs.utimesSync(path.join(PHOTO_DIR, ...orphan.split('/')), old, old);
  const fresh = photoStore.makeKey(new Date(), 'image/webp');
  await photoStore.save(fresh, WEBP, 'image/webp');
  const r = await reconcileOrphanPhotos(db);
  assert.ok(r.removed >= 1);
  assert.ok(!fs.existsSync(path.join(PHOTO_DIR, ...orphan.split('/'))));
  assert.ok(fs.existsSync(path.join(PHOTO_DIR, ...fresh.split('/'))), 'file mới (< 1 giờ) có thể đang ghi dở — không xóa');
});

test('#16 purge: đánh dấu purged_at trước khi xóa file; file đã mất vẫn đánh dấu được', async () => {
  const e = await emp();
  const key = photoStore.makeKey(new Date(), 'image/webp');
  const { rows: [ph] } = await db.query(
    `INSERT INTO punch_photos (storage_key, mime, bytes, taken_at, employee_id) VALUES ($1, 'image/webp', 10, now() - interval '400 days', $2) RETURNING id`, [key, e]);
  await purgeExpiredPhotos(db);
  const { rows: [x] } = await db.query('SELECT purged_at FROM punch_photos WHERE id = $1', [ph.id]);
  assert.ok(x.purged_at);
});

// ── #17 last_seen_at ───────────────────────────────────────────────────
test('#17 last_seen_at chỉ ghi lại khi đã cũ hơn 1 phút', async () => {
  const d = await makeDevice(unit, 0);
  await kiosk(srv.base, d.token, 'GET', '/api/kiosk/time');
  const { rows: [a] } = await db.query('SELECT last_seen_at FROM kiosk_devices WHERE id = $1', [d.id]);
  await kiosk(srv.base, d.token, 'GET', '/api/kiosk/time');
  const { rows: [b] } = await db.query('SELECT last_seen_at FROM kiosk_devices WHERE id = $1', [d.id]);
  assert.equal(String(a.last_seen_at), String(b.last_seen_at));
});
