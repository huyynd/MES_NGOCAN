// [HR-G4] Đơn nghỉ — 2026-10-26, CHƯA PHÁT HÀNH (file mới)
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { normalizeParts, slotRange, countDays, daysByYear, partOnDate } = require('../src/core/lib/leaveRules');

// Lịch: làm thứ 2–7, Chủ nhật nghỉ; ngày lễ 2026-09-02
const WORKDAYS = new Set([1, 2, 3, 4, 5, 6]);
const HOLIDAYS = new Set(['2026-09-02']);
const cal = { workdays: WORKDAYS, holidays: HOLIDAYS };
const req = (from, to, fromPart = 'FULL', toPart = 'FULL') => ({ from_date: from, to_date: to, from_part: fromPart, to_part: toPart });

// ── Buổi hợp lệ ────────────────────────────────────────────────────────
test('1 ngày: FULL / AM / PM hợp lệ; 1 ngày phải cùng buổi đầu–cuối', () => {
  assert.deepEqual(normalizeParts(req('2026-10-27', '2026-10-27', 'AM', 'AM')), { from_part: 'AM', to_part: 'AM' });
  assert.throws(() => normalizeParts(req('2026-10-27', '2026-10-27', 'AM', 'PM')), /cả ngày/);
});

test('nhiều ngày: ngày đầu chỉ FULL hoặc PM (bắt đầu từ chiều); ngày cuối chỉ FULL hoặc AM', () => {
  assert.ok(normalizeParts(req('2026-10-26', '2026-10-28', 'PM', 'AM')));
  assert.throws(() => normalizeParts(req('2026-10-26', '2026-10-28', 'AM', 'FULL')), /ngày đầu/i);
  assert.throws(() => normalizeParts(req('2026-10-26', '2026-10-28', 'FULL', 'PM')), /ngày cuối/i);
});

test('đến ngày trước từ ngày → lỗi', () => {
  assert.throws(() => normalizeParts(req('2026-10-28', '2026-10-27')), /trước/);
});

// ── Khung nửa ngày (chống chồng lấn) ───────────────────────────────────
test('sáng và chiều cùng ngày là 2 khung KHÔNG chồng nhau', () => {
  const am = slotRange(req('2026-10-27', '2026-10-27', 'AM', 'AM'));
  const pm = slotRange(req('2026-10-27', '2026-10-27', 'PM', 'PM'));
  assert.equal(am[1], pm[0]);
  assert.equal(am[1] - am[0], 1); assert.equal(pm[1] - pm[0], 1);
});

test('cả ngày chồng với nửa buổi cùng ngày', () => {
  const full = slotRange(req('2026-10-27', '2026-10-27'));
  const pm = slotRange(req('2026-10-27', '2026-10-27', 'PM', 'PM'));
  assert.ok(full[0] < pm[1] && pm[0] < full[1]);
});

test('nhiều ngày từ chiều thứ 2 đến sáng thứ 4 = 4 khung nửa ngày', () => {
  const r = slotRange(req('2026-10-26', '2026-10-28', 'PM', 'AM'));
  assert.equal(r[1] - r[0], 4);
});

// ── Đếm ngày (Q4) ──────────────────────────────────────────────────────
test('1 ngày làm việc = 1; nửa buổi = 0,5', () => {
  assert.equal(countDays(req('2026-10-27', '2026-10-27'), cal), 1);
  assert.equal(countDays(req('2026-10-27', '2026-10-27', 'AM', 'AM'), cal), 0.5);
});

test('Q4 thứ 6 → thứ 2 bỏ Chủ nhật = 3 ngày', () => {
  assert.equal(countDays(req('2026-10-23', '2026-10-26'), cal), 3);
});

test('Q4 khoảng có ngày lễ → không trừ ngày lễ', () => {
  assert.equal(countDays(req('2026-09-01', '2026-09-03'), cal), 2);
});

test('chiều thứ 2 → sáng thứ 4 = 2 ngày', () => {
  assert.equal(countDays(req('2026-10-26', '2026-10-28', 'PM', 'AM'), cal), 2);
});

test('đơn chỉ gồm Chủ nhật / ngày lễ = 0 ngày', () => {
  assert.equal(countDays(req('2026-10-25', '2026-10-25'), cal), 0);
  assert.equal(countDays(req('2026-09-02', '2026-09-02'), cal), 0);
});

test('nửa buổi rơi vào Chủ nhật không tính (đơn bắt đầu chiều Chủ nhật)', () => {
  assert.equal(countDays(req('2026-10-25', '2026-10-26', 'PM', 'FULL'), cal), 1);
});

// ── Số dư theo năm ─────────────────────────────────────────────────────
test('đơn vắt qua 2 năm được tách theo năm', () => {
  // 30, 31/12/2026 (thứ 4, 5) = 2; 01/01/2027 (thứ 6) + 02/01 (thứ 7) = 2 (lịch test không coi 01/01 là lễ)
  assert.deepEqual(daysByYear(req('2026-12-30', '2027-01-02'), cal), { 2026: 2, 2027: 2 });
});

test('đơn trong 1 năm → 1 khóa năm', () => {
  assert.deepEqual(daysByYear(req('2026-10-27', '2026-10-28'), cal), { 2026: 2 });
});

// ── Buổi nghỉ của từng ngày (cho engine ngày công) ─────────────────────
test('partOnDate: ngày đầu / giữa / cuối / ngoài đơn', () => {
  const r = req('2026-10-26', '2026-10-28', 'PM', 'AM');
  assert.equal(partOnDate(r, '2026-10-26'), 'PM');
  assert.equal(partOnDate(r, '2026-10-27'), 'FULL');
  assert.equal(partOnDate(r, '2026-10-28'), 'AM');
  assert.equal(partOnDate(r, '2026-10-29'), null);
  assert.equal(partOnDate(req('2026-10-27', '2026-10-27', 'AM', 'AM'), '2026-10-27'), 'AM');
});

test('buổi không hợp lệ → lỗi', () => {
  assert.throws(() => normalizeParts(req('2026-10-27', '2026-10-27', 'XX', 'XX')), /Buổi/);
});
