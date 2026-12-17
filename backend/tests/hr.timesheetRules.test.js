// [HR-G5] Bảng công — 2026-10-26, CHƯA PHÁT HÀNH (file mới)
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { cellOf, summarize, anomaliesOf, monthDays, LATE_PUNCH_FLAG } = require('../src/core/lib/timesheetRules');

const day = (status, extra = {}) => ({ status, worked_min: 0, late_min: 0, early_min: 0, ot_min: 0, ot_night_min: 0, ot_holiday_min: 0,
  ot_status: 'none', flags: [], leave_part: null, leave_paid: null, overnight: false, ...extra });

const cases = [
  ['Đủ công', {}, 'X', { work: 1 }],
  ['Đi muộn', { late_min: 12 }, 'M', { work: 1 }],
  ['Về sớm', { early_min: 5 }, 'M', { work: 1 }],
  ['Đi muộn, về sớm', {}, 'M', { work: 1 }],
  ['Nghỉ có phép', { leave_part: 'FULL', leave_paid: true }, 'P', { work: 0, paid: 1 }],
  ['Nghỉ không lương', { leave_part: 'FULL', leave_paid: false }, 'KL', { work: 0, unpaid: 1 }],
  ['Nghỉ nửa ngày', { leave_part: 'AM', leave_paid: true }, 'P/2', { work: 0.5, paid: 0.5 }],
  ['Nghỉ nửa ngày', { leave_part: 'PM', leave_paid: false }, 'KL/2', { work: 0.5, unpaid: 0.5 }],
  ['Đi muộn', { leave_part: 'AM', leave_paid: true }, 'P/2', { work: 0.5, paid: 0.5 }],
  ['Vắng nửa ngày', { leave_part: 'AM', leave_paid: true }, 'V/2', { work: 0, paid: 0.5, absent: 0.5 }],
  ['Vắng không phép', {}, 'V', { work: 0, absent: 1 }],
  ['Thiếu giờ vào', {}, '?', { work: 0, pending: 1 }],
  ['Thiếu giờ ra', {}, '?', { work: 0, pending: 1 }],
  ['Chờ xác nhận', {}, '?', { work: 0, pending: 1 }],
  ['Chưa kết thúc', {}, '?', { work: 0, pending: 1 }],
  ['Nghỉ lễ', {}, 'L', { work: 0, holiday: 1 }],
  ['Nghỉ', {}, 'CN', { work: 0 }],
  ['Làm ngày lễ', {}, 'LL', { work: 0, offday: 1 }],
  ['Làm ngày nghỉ', {}, 'LL', { work: 0, offday: 1 }],
];
for (const [status, extra, sym, v] of cases) {
  test(`ô "${status}" ${JSON.stringify(extra)} → ${sym}`, () => {
    const c = cellOf(day(status, extra));
    assert.equal(c.symbol, sym);
    assert.equal(c.work, v.work);
    assert.equal(c.paid, v.paid ?? 0); assert.equal(c.unpaid, v.unpaid ?? 0); assert.equal(c.absent, v.absent ?? 0);
    assert.equal(c.pending, v.pending ?? 0); assert.equal(c.holiday, v.holiday ?? 0); assert.equal(c.offday, v.offday ?? 0);
  });
}

test('ca đêm có làm → hậu tố Đ; ca đêm vắng thì không', () => {
  assert.equal(cellOf(day('Đủ công', { overnight: true })).symbol, 'XĐ');
  assert.equal(cellOf(day('Làm ngày nghỉ', { overnight: true })).symbol, 'LLĐ');
  assert.equal(cellOf(day('Vắng không phép', { overnight: true })).symbol, 'V');
});

test('chưa có ngày công (null) → ô trống, không cộng gì', () => {
  const c = cellOf(null);
  assert.equal(c.symbol, ''); assert.equal(c.work, 0);
});

test('trạng thái lạ → ? (không im lặng tính 1 công)', () => {
  assert.equal(cellOf(day('Trạng thái mới')).symbol, '?');
  assert.equal(cellOf(day('Trạng thái mới')).work, 0);
});

test('tổng tháng: công, phép, phút; tăng ca chỉ cộng phần đã duyệt (ot_* = 0 khi chờ duyệt)', () => {
  const days = [
    day('Đủ công', { worked_min: 480, ot_min: 60, ot_status: 'approved' }),
    day('Đi muộn', { worked_min: 460, late_min: 20 }),
    day('Đủ công', { worked_min: 480, ot_min: 0, ot_status: 'pending' }), // engine để ot_min = 0 khi chờ duyệt
    day('Nghỉ có phép', { leave_part: 'FULL', leave_paid: true }),
    day('Nghỉ nửa ngày', { worked_min: 240, leave_part: 'PM', leave_paid: true }),
    day('Vắng không phép'),
    day('Làm ngày lễ', { worked_min: 480, ot_holiday_min: 480, ot_status: 'approved', overnight: true }),
    day('Thiếu giờ ra'),
    null,
  ];
  const s = summarize(days.map(cellOf), days);
  assert.equal(s.work, 3.5);
  assert.equal(s.paid, 1.5);
  assert.equal(s.absent, 1);
  assert.equal(s.pending, 1);
  assert.equal(s.offday, 1);
  assert.equal(s.night_shifts, 1);
  assert.equal(s.worked_min, 480 + 460 + 480 + 240 + 480);
  assert.equal(s.late_min, 20); assert.equal(s.late_early_count, 1);
  assert.equal(s.ot_min, 60); assert.equal(s.ot_holiday_min, 480);
  assert.equal(s.ot_pending_days, 1);
});

test('bất thường: thiếu giờ, vắng, muộn / sớm, tăng ca chờ duyệt, có cờ, chấm sau khi chốt', () => {
  assert.deepEqual(anomaliesOf(day('Thiếu giờ vào')), ['Thiếu giờ vào / ra']);
  assert.deepEqual(anomaliesOf(day('Chờ xác nhận')), ['Chờ xác nhận']);
  assert.deepEqual(anomaliesOf(day('Vắng không phép')), ['Vắng không phép']);
  assert.deepEqual(anomaliesOf(day('Đi muộn')), ['Đi muộn / về sớm']);
  assert.deepEqual(anomaliesOf(day('Đủ công', { ot_status: 'pending' })), ['Tăng ca chờ duyệt']);
  assert.deepEqual(anomaliesOf(day('Đủ công', { flags: ['Giờ ra trước giờ vào'] })), ['Có cờ cần xem']);
  assert.deepEqual(anomaliesOf(day('Đủ công', { flags: [LATE_PUNCH_FLAG] })), ['Có lần chấm sau khi chốt']);
  assert.deepEqual(anomaliesOf(day('Đủ công')), []);
  assert.deepEqual(anomaliesOf(null), []);
});

test('monthDays: đủ ngày, đúng thứ (CN = 7), tháng 2 năm nhuận', () => {
  const d = monthDays('2028-02');
  assert.equal(d.length, 29);
  assert.deepEqual(d[0], { date: '2028-02-01', day: 1, weekday: 2 });
  assert.equal(monthDays('2026-10').find((x) => x.date === '2026-10-25').weekday, 7);
  assert.throws(() => monthDays('2026-13'));
});
