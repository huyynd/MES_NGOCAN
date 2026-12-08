// Reporter phụ của node:test — chỉ làm MỘT việc: khi một FILE test đỏ ở cấp file
// (chữ ký: 'test failed', không kèm thông báo nào, trong khi không test nào bên trong thất bại),
// ghi lại MÃ THOÁT của tiến trình con ra .test-reports/crash.log.
//
// Vì sao cần: tiến trình con chết ở tầng native nên không bẫy JS nào bên trong nó kịp chạy, và
// node:test chỉ in ra hai chữ 'test failed'. Reporter chạy ở TIẾN TRÌNH CHA nên luôn ghi được,
// kể cả khi tiến trình con chết kiểu không kịp dọn dẹp gì.
// Đã đo được (2026-12-03): mã thoát 3221226505 = 0xC0000409 — chính Node tự abort ở tầng native.
import fs from 'node:fs';
import path from 'node:path';

const DIR = process.env.MES_TEST_REPORT_DIR;

export default async function* reporter(source) {
  for await (const ev of source) {
    if (DIR && ev.type === 'test:fail') {
      const d = ev.data || {};
      const err = (d.details && d.details.error) || {};
      // nesting === 0 và tên trùng tên file ⇒ lỗi CẤP FILE, không phải một test cụ thể thất bại.
      const loiCapFile = d.nesting === 0 && err.exitCode !== undefined && err.exitCode !== 0;
      if (loiCapFile) {
        const dong = [
          `${new Date().toISOString()}  LỖI CẤP FILE (không test nào bên trong thất bại)`,
          `  file      = ${d.file}`,
          `  exitCode  = ${err.exitCode}`,
          `  signal    = ${err.signal}`,
          `  nguyennhan= ${err.cause}`,
          err.exitCode === 3221226505
            ? '  >> 0xC0000409: chính Node tự abort ở tầng native (xem file report.*.json cùng thư mục)'
            : '',
          '',
        ].filter(Boolean).join('\n');
        try {
          fs.mkdirSync(DIR, { recursive: true });
          fs.appendFileSync(path.join(DIR, 'crash.log'), dong + '\n');
        } catch { /* không để việc ghi log làm vỡ bộ test */ }
      }
    }
  }
  yield '';
}
