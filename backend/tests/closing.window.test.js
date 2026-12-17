// S1-10 (docs/specs/01-execution-roadmap.md) — test THUẦN cho khoảng ngày mở chốt.
// Vì sao tách khỏi closing.api.test.js: không thể cấu hình cho "ngoài khoảng ngày" vào ngày cuối
// tháng (open_day bị kẹp về ngày cuối tháng), nên biên và phép kẹp phải kiểm qua hàm thuần
// closeWindow(settings, now) với `now` giả. Không chạm CSDL, không mở server.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { closeWindow, assertCloseWindow, isCloseWindowOpen, CloseWindowError } = require('../src/core/lib/monthClose');

// Giờ VN = UTC+7 → đặt 03:00Z để ngày VN luôn bằng ngày trong chuỗi, không lệch múi giờ.
const at = (ymd) => new Date(`${ymd}T03:00:00Z`);
const win = (open_day, ymd) => closeWindow({ month_close_open_day: open_day }, at(ymd));
// assertCloseWindow/isCloseWindowOpen nhan `conn` va tu doc app_settings -> conn gia, khong can CSDL.
const fakeConn = (open_day) => ({ query: async () => ({ rows: [{ key: 'month_close_open_day', value: open_day }] }) });

test('Trước ngày mở → đóng; đúng ngày mở và sau đó → mở, đến hết ngày cuối tháng', () => {
  assert.equal(win(25, '2026-03-24').open, false);
  assert.equal(win(25, '2026-03-25').open, true, 'đúng ngày mở phải được chốt');
  assert.equal(win(25, '2026-03-31').open, true, 'ngày cuối tháng vẫn trong khoảng');
  assert.equal(win(25, '2026-04-01').open, false, 'sang tháng mới thì khoảng tính lại');
});

test('Kẹp ngày cấu hình về ngày cuối tháng (31 vào tháng 2)', () => {
  const feb = win(31, '2026-02-28');
  assert.equal(feb.open_day, 28);
  assert.equal(feb.from, '2026-02-28');
  assert.equal(feb.to, '2026-02-28');
  assert.equal(feb.open, true, 'cấu hình 31 vào tháng 2 → chỉ mở đúng ngày cuối tháng');
  assert.equal(win(31, '2026-02-27').open, false);
  // Năm nhuận: 2028 có 29/02
  assert.equal(win(31, '2028-02-29').open_day, 29);
});

test('Giá trị cấu hình lạ → về mức an toàn, không bao giờ ra ngày vô nghĩa', () => {
  assert.equal(win(0, '2026-03-10').open_day, 1, 'nhỏ hơn 1 → kẹp lên 1');
  assert.equal(win(-5, '2026-03-10').open_day, 1);
  assert.equal(win(99, '2026-03-10').open_day, 31, 'lớn hơn số ngày → kẹp về ngày cuối tháng');
  assert.equal(win(25.7, '2026-03-10').open_day, 25, 'số lẻ → cắt phần thập phân');
  assert.equal(closeWindow({}, at('2026-03-10')).open_day, 25, 'thiếu cấu hình → mặc định 25');
  assert.equal(closeWindow({ month_close_open_day: 'abc' }, at('2026-03-10')).open_day, 25);
  // Lưu ý: KHÔNG có object settings thì ra ngày 1 (khoảng ngày mở suốt tháng), chứ không về 25,
  // vì Number(null) = 0 rồi bị kẹp lên 1. Thực tế getAppSettings luôn trả object nên không gặp.
  assert.equal(closeWindow(null, at('2026-03-10')).open_day, 1);
});

test('Tháng 30 ngày và tháng 31 ngày đều ra đúng ngày cuối', () => {
  assert.equal(win(25, '2026-04-15').to, '2026-04-30');
  assert.equal(win(25, '2026-12-15').to, '2026-12-31');
  assert.equal(win(25, '2026-12-15').month, '2026-12-01', 'khóa đợt chốt là ngày 01 của tháng');
});

test('assertCloseWindow ném CloseWindowError 400 khi ngoài khoảng, im lặng khi trong khoảng', async () => {
  const conn = fakeConn(25);
  assert.equal((await isCloseWindowOpen(conn, at('2026-03-10'))).open, false);
  await assert.rejects(() => assertCloseWindow(conn, at('2026-03-10')), (e) => {
    assert.ok(e instanceof CloseWindowError);
    assert.equal(e.status, 400);
    // Câu báo phải nói rõ khoảng ngày và hôm nay, để người dùng biết phải làm gì
    assert.match(e.message, /từ ngày 25\/03\/2026 đến hết ngày 31\/03\/2026/);
    assert.match(e.message, /Hôm nay là 10\/03\/2026/);
    return true;
  });
  assert.equal((await isCloseWindowOpen(conn, at('2026-03-26'))).open, true);
  assert.equal((await assertCloseWindow(conn, at('2026-03-26'))).open, true, 'trong khoảng thì trả window, không ném');
});
