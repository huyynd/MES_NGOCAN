// [HR-G3] Engine tính công — 2026-10-23, CHƯA PHÁT HÀNH (file mới)
// Bảng ca biên = "hợp đồng" quy tắc tính công (chốt Q1–Q8 ngày 2026-10-23, plan G3).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { computeDay } = require('../src/core/lib/attendanceEngine');

const D = '2026-10-22'; // thứ Năm
const SUN = '2026-10-25'; // Chủ nhật
const t = (hhmm, day = D) => new Date(`${day}T${hhmm}:00+07:00`);
const next = (hhmm) => new Date(new Date(`${D}T${hhmm}:00+07:00`).getTime() + 86400000);

const DAY = { id: 'ca-ngay', start: '08:00', end: '17:00', overnight: false, required_minutes: 480, late_grace_min: 5, early_grace_min: 5,
  ot_enabled: true, ot_requires_approval: true, breaks: [{ start: '12:00', end: '13:00' }] };
const NIGHT = { id: 'ca-dem', start: '19:00', end: '07:00', overnight: true, required_minutes: 600, late_grace_min: 5, early_grace_min: 5,
  ot_enabled: true, ot_requires_approval: true, breaks: [{ start: '23:00', end: '00:00' }, { start: '03:00', end: '04:00' }] };
const CFG = { otNightFrom: '18:00', otMinMinutes: 30, otBlock: 30 };

let n = 0;
const p = (at, extra = {}) => ({ id: `p${++n}`, at, needs_review: false, review: null, ...extra });
const run = (o) => computeDay({ workDate: D, shift: DAY, punches: [], corrections: [], isHoliday: false, isWorkday: true,
  otApproval: null, cfg: CFG, ...o });

// ── Ca ngày ────────────────────────────────────────────────────────────
test('đủ công 08:00–17:00: 480 phút (trừ nghỉ trưa 60)', () => {
  const r = run({ punches: [p(t('07:55')), p(t('17:02'))] });
  assert.equal(r.status, 'Đủ công');
  assert.equal(r.worked_min, 480);
  assert.equal(r.late_min, 0); assert.equal(r.early_min, 0); assert.equal(r.ot_min, 0);
  assert.equal(r.first_in.toISOString(), t('07:55').toISOString());
});

test('Q7 đến sớm 07:30: phần trước 08:00 không tính', () => {
  assert.equal(run({ punches: [p(t('07:30')), p(t('17:00'))] }).worked_min, 480);
});

test('Q3 muộn trong châm chước (5 phút) → không tính muộn', () => {
  const r = run({ punches: [p(t('08:05')), p(t('17:00'))] });
  assert.equal(r.late_min, 0); assert.equal(r.status, 'Đủ công');
  assert.equal(r.worked_min, 475);
});

test('Q3 muộn 8 phút → tính đủ 8 phút', () => {
  const r = run({ punches: [p(t('08:08')), p(t('17:00'))] });
  assert.equal(r.late_min, 8); assert.equal(r.status, 'Đi muộn'); assert.equal(r.worked_min, 472);
});

test('về sớm 16:40 → về sớm 20 phút', () => {
  const r = run({ punches: [p(t('08:00')), p(t('16:40'))] });
  assert.equal(r.early_min, 20); assert.equal(r.status, 'Về sớm'); assert.equal(r.worked_min, 460);
});

test('vừa muộn vừa về sớm', () => {
  assert.equal(run({ punches: [p(t('08:20')), p(t('16:30'))] }).status, 'Đi muộn, về sớm');
});

test('nửa buổi sáng 08:00–12:00: không bị trừ nghỉ trưa', () => {
  const r = run({ punches: [p(t('08:00')), p(t('12:00'))] });
  assert.equal(r.worked_min, 240); assert.equal(r.early_min, 300);
});

test('nửa buổi chiều 13:00–17:00: không bị trừ nghỉ trưa', () => {
  const r = run({ punches: [p(t('13:00')), p(t('17:00'))] });
  assert.equal(r.worked_min, 240); assert.equal(r.late_min, 300);
});

test('ra giữa giờ nghỉ 12:30: chỉ trừ phần nghỉ đã có mặt (30 phút)', () => {
  assert.equal(run({ punches: [p(t('08:00')), p(t('12:30'))] }).worked_min, 240);
});

test('quên chấm RA: chỉ 1 lần sáng → Thiếu giờ ra, 0 phút', () => {
  const r = run({ punches: [p(t('07:58'))] });
  assert.equal(r.status, 'Thiếu giờ ra'); assert.equal(r.worked_min, 0);
  assert.ok(r.first_in); assert.equal(r.last_out, null);
});

test('quên chấm VÀO: chỉ 1 lần chiều → Thiếu giờ vào', () => {
  const r = run({ punches: [p(t('17:03'))] });
  assert.equal(r.status, 'Thiếu giờ vào'); assert.equal(r.first_in, null); assert.ok(r.last_out);
});

test('chấm nhiều lần trong ngày: lấy sớm nhất làm VÀO, muộn nhất làm RA', () => {
  const r = run({ punches: [p(t('12:01')), p(t('07:57')), p(t('13:02')), p(t('17:01'))] });
  assert.equal(r.worked_min, 480);
  assert.equal(r.first_in.toISOString(), t('07:57').toISOString());
  assert.equal(r.last_out.toISOString(), t('17:01').toISOString());
});

// ── Ca đêm 19:00–07:00, nghỉ 23–0h và 3–4h ─────────────────────────────
test('ca đêm đủ công: 720 − 120 phút nghỉ = 600', () => {
  const r = run({ shift: NIGHT, punches: [p(t('18:55')), p(next('07:01'))] });
  assert.equal(r.worked_min, 600); assert.equal(r.status, 'Đủ công'); assert.equal(r.ot_min + r.ot_night_min, 0);
});

test('ca đêm về 02:30 (ốm): làm 19–23 + 0–2:30 = 390 phút, về sớm', () => {
  const r = run({ shift: NIGHT, punches: [p(t('19:00')), p(next('02:30'))] });
  assert.equal(r.worked_min, 390); assert.equal(r.status, 'Về sớm');
});

test('ca đêm ở lại tới 07:45 → tăng ca thường (ban ngày) 30 phút (block)', () => {
  const r = run({ shift: NIGHT, punches: [p(t('19:00')), p(next('07:45'))] });
  assert.equal(r.ot_calc_min, 30); assert.equal(r.ot_calc_night_min, 0); assert.equal(r.ot_status, 'pending');
  assert.equal(r.ot_min, 0, 'chưa duyệt → không tính công tăng ca');
});

// ── Tăng ca (Q1, Q6) ───────────────────────────────────────────────────
test('Q1 ở lại 17:00–17:25 (< 30 phút) → không tính tăng ca', () => {
  const r = run({ punches: [p(t('08:00')), p(t('17:25'))] });
  assert.equal(r.ot_min, 0); assert.equal(r.ot_status, 'none');
});

test('Q1 ở lại tới 18:00 → tăng ca thường 60', () => {
  const r = run({ punches: [p(t('08:00')), p(t('18:00'))] });
  assert.equal(r.ot_calc_min, 60); assert.equal(r.ot_calc_night_min, 0);
});

test('Q1 ở lại tới 20:10 → thường 60 (17–18) + đêm 120 (18–20, block 30)', () => {
  const r = run({ punches: [p(t('08:00')), p(t('20:10'))] });
  assert.equal(r.ot_calc_min, 60); assert.equal(r.ot_calc_night_min, 120); assert.equal(r.ot_min + r.ot_night_min, 0);
  assert.equal(r.ot_status, 'pending');
});

test('Q6 block 30: ở lại tới 17:50 → 30 phút', () => {
  assert.equal(run({ punches: [p(t('08:00')), p(t('17:50'))] }).ot_calc_min, 30);
});

test('tăng ca đã duyệt một phần: lấy min(tính được, được duyệt)', () => {
  const r = run({ punches: [p(t('08:00')), p(t('20:10'))], otApproval: { ot_min: 60, ot_night_min: 60, ot_holiday_min: 0 } });
  assert.equal(r.ot_status, 'approved'); assert.equal(r.ot_min, 60); assert.equal(r.ot_night_min, 60);
  assert.equal(r.ot_calc_night_min, 120, 'giữ số phút tính được để đối chiếu');
});

test('ca không cần duyệt tăng ca → tự approved', () => {
  const r = run({ shift: { ...DAY, ot_requires_approval: false }, punches: [p(t('08:00')), p(t('18:00'))] });
  assert.equal(r.ot_status, 'approved'); assert.equal(r.ot_min, 60);
});

test('ca tắt tăng ca → không tính', () => {
  assert.equal(run({ shift: { ...DAY, ot_enabled: false }, punches: [p(t('08:00')), p(t('20:00'))] }).ot_min, 0);
});

// ── Lần chấm cần xác nhận / sửa công ───────────────────────────────────
test('lần chấm cần xác nhận chưa duyệt → không tính, trạng thái Chờ xác nhận', () => {
  const r = run({ punches: [p(t('08:00'), { needs_review: true }), p(t('17:00'))] });
  assert.equal(r.status, 'Chờ xác nhận'); assert.equal(r.worked_min, 0);
});

test('lần chấm cần xác nhận đã duyệt → tính bình thường', () => {
  assert.equal(run({ punches: [p(t('08:00'), { needs_review: true, review: 'accept' }), p(t('17:00'))] }).status, 'Đủ công');
});

test('lần chấm cần xác nhận bị từ chối → bỏ qua (thành thiếu giờ vào)', () => {
  assert.equal(run({ punches: [p(t('08:00'), { needs_review: true, review: 'reject' }), p(t('17:00'))] }).status, 'Thiếu giờ vào');
});

test('sửa công bổ sung giờ RA → đủ công', () => {
  const r = run({ punches: [p(t('07:58'))], corrections: [{ kind: 'add_out', new_time: t('17:00') }] });
  assert.equal(r.status, 'Đủ công'); assert.equal(r.worked_min, 480);
  assert.ok(r.flags.includes('Có sửa công'));
});

test('sửa công bổ sung giờ VÀO', () => {
  assert.equal(run({ punches: [p(t('17:02'))], corrections: [{ kind: 'add_in', new_time: t('08:00') }] }).worked_min, 480);
});

test('sửa công bỏ 1 lần chấm sai (chấm nhầm 20:00) → không thành tăng ca', () => {
  const wrong = p(t('20:00'));
  const r = run({ punches: [p(t('08:00')), p(t('17:00')), wrong], corrections: [{ kind: 'ignore_punch', punch_id: wrong.id }] });
  assert.equal(r.ot_min + r.ot_night_min, 0); assert.equal(r.status, 'Đủ công');
});

// ── Ngày nghỉ / lễ (Q4, Q8) ────────────────────────────────────────────
test('Q8 ngày làm việc không chấm → Vắng không phép', () => {
  assert.equal(run({}).status, 'Vắng không phép');
});

test('Q8 Chủ nhật không chấm → Nghỉ', () => {
  assert.equal(run({ workDate: SUN, isWorkday: false }).status, 'Nghỉ');
});

test('Q8 ngày lễ không chấm → Nghỉ lễ', () => {
  assert.equal(run({ isHoliday: true }).status, 'Nghỉ lễ');
});

test('Q4 đi làm Chủ nhật 08–17 → tăng ca ngày nghỉ 480 (trừ nghỉ trưa), worked 0', () => {
  const r = run({ workDate: SUN, isWorkday: false, punches: [p(t('08:00', SUN)), p(t('17:00', SUN))] });
  assert.equal(r.status, 'Làm ngày nghỉ'); assert.equal(r.worked_min, 0);
  assert.equal(r.ot_calc_holiday_min, 480); assert.equal(r.ot_holiday_min, 0); assert.equal(r.ot_status, 'pending');
});

test('Q4 đi làm ngày lễ 08–12:10 → tăng ca lễ 240 (block 30)', () => {
  const r = run({ isHoliday: true, punches: [p(t('08:00')), p(t('12:10'))] });
  assert.equal(r.status, 'Làm ngày lễ'); assert.equal(r.ot_calc_holiday_min, 240);
});

// ── Khác ───────────────────────────────────────────────────────────────
test('#21 (review G2) khoảng VÀO–RA dài bất thường (> ca + 4 giờ) → gắn cờ cần kiểm tra', () => {
  const r = run({ shift: NIGHT, punches: [p(t('18:00')), p(next('11:30'))] });
  assert.ok(r.flags.includes('Khoảng vào–ra dài bất thường'));
});

test('kết quả không phụ thuộc thứ tự lần chấm đưa vào', () => {
  const a = run({ punches: [p(t('08:00')), p(t('17:00'))] });
  const b = run({ punches: [p(t('17:00')), p(t('08:00'))] });
  assert.equal(a.worked_min, b.worked_min); assert.equal(a.status, b.status);
});

// ── Ngày chưa kết thúc (tham số now) ───────────────────────────────────
test('đang trong ca, mới chấm VÀO → Chưa kết thúc (không phải thiếu giờ ra)', () => {
  const r = run({ punches: [p(t('07:58'))], now: t('10:00') });
  assert.equal(r.status, 'Chưa kết thúc');
});

test('chưa tới giờ / đang trong ca, chưa chấm → Chưa kết thúc (không phải vắng)', () => {
  assert.equal(run({ now: t('09:00') }).status, 'Chưa kết thúc');
});

test('ca đã kết thúc + 4 giờ mà vẫn chỉ có VÀO → Thiếu giờ ra', () => {
  assert.equal(run({ punches: [p(t('07:58'))], now: t('21:01') }).status, 'Thiếu giờ ra');
});

test('ca đêm: 02:00 sáng hôm sau, có VÀO → Chưa kết thúc', () => {
  assert.equal(run({ shift: NIGHT, punches: [p(t('18:58'))], now: next('02:00') }).status, 'Chưa kết thúc');
});

// ── Sửa theo review G3 ─────────────────────────────────────────────────
test('C3 vào SAU giờ ra ca (18:00–21:00): tăng ca chỉ tính thời gian có mặt (180 → đêm 180), không tính 17–18', () => {
  const r = run({ punches: [p(t('18:00')), p(t('21:00'))] });
  assert.equal(r.ot_calc_min, 0); assert.equal(r.ot_calc_night_min, 180);
});

test('C8 hôm nay là Chủ nhật / ngày lễ, chưa chấm → Nghỉ / Nghỉ lễ (không phải Chưa kết thúc)', () => {
  assert.equal(run({ isWorkday: false, now: t('09:00') }).status, 'Nghỉ');
  assert.equal(run({ isHoliday: true, now: t('09:00') }).status, 'Nghỉ lễ');
});

test('C6 2 yêu cầu bổ sung giờ RA cùng được duyệt → lấy yêu cầu duyệt SAU CÙNG', () => {
  const r = run({ punches: [p(t('08:00'))], corrections: [
    { kind: 'add_out', new_time: t('17:00'), decided_at: t('18:00', '2026-10-23') },
    { kind: 'add_out', new_time: t('17:30'), decided_at: t('09:00', '2026-10-24') }] });
  assert.equal(r.last_out.toISOString(), t('17:30').toISOString());
});

// ── [HR-G4] Đơn nghỉ đã duyệt (Q3, Q4 chốt 2026-10-26) ───────────────
const PAID = { part: 'FULL', paid: true };
test('G4 nghỉ cả ngày có lương → Nghỉ có phép, 0 phút, không vắng', () => {
  const r = run({ leave: PAID });
  assert.equal(r.status, 'Nghỉ có phép'); assert.equal(r.worked_min, 0);
});

test('G4 nghỉ cả ngày không lương → Nghỉ không lương', () => {
  assert.equal(run({ leave: { part: 'FULL', paid: false } }).status, 'Nghỉ không lương');
});

test('G4 nghỉ cả ngày nhưng vẫn có chấm công → gắn cờ để trưởng tổ xem', () => {
  const r = run({ leave: PAID, punches: [p(t('08:00')), p(t('17:00'))] });
  assert.equal(r.status, 'Nghỉ có phép');
  assert.ok(r.flags.includes('Có chấm công trong ngày nghỉ'));
});

test('G4 Q4 đơn phủ Chủ nhật → ngày đó vẫn là Nghỉ (không tính nghỉ phép)', () => {
  assert.equal(run({ workDate: SUN, isWorkday: false, leave: PAID }).status, 'Nghỉ');
});

test('G4 nghỉ sáng, làm chiều 13:00–17:00 → Nghỉ nửa ngày, 240 phút, không đi muộn', () => {
  const r = run({ leave: { part: 'AM', paid: true }, punches: [p(t('12:58')), p(t('17:01'))] });
  assert.equal(r.status, 'Nghỉ nửa ngày'); assert.equal(r.worked_min, 240); assert.equal(r.late_min, 0);
});

test('G4 nghỉ sáng, chiều đến 13:20 → Đi muộn 20 phút (tính từ 13:00)', () => {
  const r = run({ leave: { part: 'AM', paid: true }, punches: [p(t('13:20')), p(t('17:00'))] });
  assert.equal(r.status, 'Đi muộn'); assert.equal(r.late_min, 20);
});

test('G4 nghỉ chiều, làm sáng 08:00–12:00 → Nghỉ nửa ngày, 240 phút, không về sớm', () => {
  const r = run({ leave: { part: 'PM', paid: true }, punches: [p(t('07:58')), p(t('12:01'))] });
  assert.equal(r.status, 'Nghỉ nửa ngày'); assert.equal(r.worked_min, 240); assert.equal(r.early_min, 0);
});

test('G4 nghỉ chiều, buổi sáng không chấm → Vắng nửa ngày', () => {
  assert.equal(run({ leave: { part: 'PM', paid: true } }).status, 'Vắng nửa ngày');
});

test('G4 nghỉ sáng, đang buổi sáng chưa chấm → Chưa kết thúc', () => {
  assert.equal(run({ leave: { part: 'AM', paid: true }, now: t('10:00') }).status, 'Chưa kết thúc');
});

test('G4 Q3 ca đêm + đơn nửa buổi (không hỗ trợ) → coi như nghỉ cả ca', () => {
  assert.equal(run({ shift: NIGHT, leave: { part: 'AM', paid: true } }).status, 'Nghỉ có phép');
});

// ── [HR-G4] Sửa theo review G4 ────────────────────────────────────────
test('R1 nghỉ chiều nhưng vẫn chấm ra 17:00 → KHÔNG thành tăng ca; gắn cờ có mặt trong buổi nghỉ', () => {
  const r = run({ leave: { part: 'PM', paid: true }, punches: [p(t('08:00')), p(t('17:00'))] });
  assert.equal(r.ot_calc_min + r.ot_calc_night_min, 0);
  assert.equal(r.worked_min, 240); assert.equal(r.status, 'Nghỉ nửa ngày');
  assert.ok(r.flags.includes('Có mặt trong buổi nghỉ'));
});

test('R1 nghỉ chiều, ở lại tới 18:30 → tăng ca chỉ tính sau 17:00 (giờ ra ca gốc)', () => {
  const r = run({ leave: { part: 'PM', paid: true }, punches: [p(t('08:00')), p(t('18:30'))] });
  assert.equal(r.ot_calc_min, 60); assert.equal(r.ot_calc_night_min, 30);
});

test('R1 nghỉ sáng nhưng đến từ 08:00 → không tính giờ buổi sáng, gắn cờ', () => {
  const r = run({ leave: { part: 'AM', paid: true }, punches: [p(t('08:00')), p(t('17:00'))] });
  assert.equal(r.worked_min, 240); assert.ok(r.flags.includes('Có mặt trong buổi nghỉ'));
});

test('R5 đơn nửa buổi trên ca đêm → coi như cả ca NHƯNG gắn cờ để xem lại', () => {
  const r = run({ shift: NIGHT, leave: { part: 'AM', paid: true } });
  assert.equal(r.status, 'Nghỉ có phép');
  assert.ok(r.flags.includes('Đơn nửa ngày trên ca đêm — cần xem lại'));
});
