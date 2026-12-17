// [HR-G2] Kiosk chấm công — 2026-10-23, CHƯA PHÁT HÀNH (file mới)
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { decideDirection, vnDate, resolveOfflineTime } = require('../src/core/lib/punchRules');

const cfg = { dedupeMin: 2, maxOpenHours: 16 };
const at = (s) => new Date(s); // ISO có múi giờ +07:00 cho dễ đọc
const punch = (direction, iso, work_date) => ({ direction, punched_at: at(iso), work_date });

test('vnDate: ngày theo giờ Việt Nam', () => {
  assert.equal(vnDate(at('2026-10-22T23:30:00+07:00')), '2026-10-22');
  assert.equal(vnDate(at('2026-10-22T17:30:00Z')), '2026-10-23'); // 00:30 giờ VN
});

test('lần đầu (chưa có lần chấm nào) → VÀO, work_date = hôm nay', () => {
  assert.deepEqual(decideDirection(null, at('2026-10-22T07:52:00+07:00'), cfg),
    { duplicate: false, direction: 'IN', work_date: '2026-10-22' });
});

test('VÀO rồi → lần sau là RA, cùng work_date', () => {
  const r = decideDirection(punch('IN', '2026-10-22T07:52:00+07:00', '2026-10-22'), at('2026-10-22T17:05:00+07:00'), cfg);
  assert.deepEqual(r, { duplicate: false, direction: 'OUT', work_date: '2026-10-22' });
});

test('RA rồi → lần sau là VÀO (ngày mới)', () => {
  const r = decideDirection(punch('OUT', '2026-10-22T17:05:00+07:00', '2026-10-22'), at('2026-10-23T07:45:00+07:00'), cfg);
  assert.deepEqual(r, { duplicate: false, direction: 'IN', work_date: '2026-10-23' });
});

test('ca đêm 19:00 → 07:00: RA sáng hôm sau vẫn thuộc ngày bắt đầu ca', () => {
  const r = decideDirection(punch('IN', '2026-10-22T18:55:00+07:00', '2026-10-22'), at('2026-10-23T07:02:00+07:00'), cfg);
  assert.deepEqual(r, { duplicate: false, direction: 'OUT', work_date: '2026-10-22' });
});

test('quên chấm RA: VÀO đã quá 16 giờ → lần này là VÀO mới', () => {
  const r = decideDirection(punch('IN', '2026-10-22T07:50:00+07:00', '2026-10-22'), at('2026-10-23T07:48:00+07:00'), cfg);
  assert.deepEqual(r, { duplicate: false, direction: 'IN', work_date: '2026-10-23' });
});

test('chấm lại trong 2 phút → trùng, không tạo bản ghi', () => {
  const last = punch('IN', '2026-10-22T07:52:00+07:00', '2026-10-22');
  assert.equal(decideDirection(last, at('2026-10-22T07:53:30+07:00'), cfg).duplicate, true);
  assert.equal(decideDirection(last, at('2026-10-22T07:54:01+07:00'), cfg).duplicate, false);
});

test('dedupeMin = 0 tắt chặn trùng', () => {
  const last = punch('IN', '2026-10-22T07:52:00+07:00', '2026-10-22');
  assert.equal(decideDirection(last, at('2026-10-22T07:52:10+07:00'), { ...cfg, dedupeMin: 0 }).direction, 'OUT');
});

// ── Giờ của lần chấm offline (quyết định Q1) ──────────────────────────
const NOW = at('2026-10-22T12:00:00+07:00');

test('offline: trừ độ lệch đồng hồ tablet đo ở lần online gần nhất', () => {
  // tablet chạy nhanh 90 giây
  const r = resolveOfflineTime({ clientTime: at('2026-10-22T08:01:30+07:00'), skewMs: 90000, now: NOW });
  assert.equal(r.time.toISOString(), at('2026-10-22T08:00:00+07:00').toISOString());
  assert.equal(r.needsReview, false);
});

test('offline: chưa đo được độ lệch → vẫn nhận giờ tablet nhưng cần xác nhận', () => {
  const r = resolveOfflineTime({ clientTime: at('2026-10-22T08:00:00+07:00'), skewMs: null, now: NOW });
  assert.equal(r.needsReview, true);
  assert.match(r.reason, /độ lệch/);
});

test('offline: cũ hơn 24 giờ → cần xác nhận', () => {
  const r = resolveOfflineTime({ clientTime: at('2026-10-21T07:00:00+07:00'), skewMs: 0, now: NOW });
  assert.equal(r.needsReview, true);
  assert.match(r.reason, /24 giờ/);
});

test('offline: giờ ở tương lai → dùng giờ server, cần xác nhận', () => {
  const r = resolveOfflineTime({ clientTime: at('2026-10-22T13:00:00+07:00'), skewMs: 0, now: NOW });
  assert.equal(r.time.toISOString(), NOW.toISOString());
  assert.equal(r.needsReview, true);
});

test('offline: giờ không hợp lệ → dùng giờ server, cần xác nhận', () => {
  const r = resolveOfflineTime({ clientTime: new Date('x'), skewMs: 0, now: NOW });
  assert.equal(r.time.toISOString(), NOW.toISOString());
  assert.equal(r.needsReview, true);
});
