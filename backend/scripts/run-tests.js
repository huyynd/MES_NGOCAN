// scripts/run-tests.js — chạy bộ test backend.
//
// Vì sao cần runner riêng thay cho `node --test tests/*.test.js`:
// Nhóm test HR (chấm công / kiosk) đòi `src/modules/hr/` và `src/core/lib/` của nhánh `mobile-hr`.
// Trên `main` những module đó CHƯA CÓ, nên các file này lỗi ngay khi nạp — 40+ lỗi che mất lỗi thật.
// Runner tự bỏ qua chúng KHI VÀ CHỈ KHI code HR không có. Gộp nhánh `mobile-hr` xong là chúng
// tự chạy lại, không phải sửa gì ở đây. KHÔNG sửa nội dung file test HR (để gộp nhánh không xung đột).
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { pathToFileURL } = require('url');

const TESTS_DIR = path.join(__dirname, '../tests');
const HR_MODULE_DIR = path.join(__dirname, '../src/modules/hr');
const HR_TEST = /^(hr\.|employees\.pin-hidden\.)/; // nhóm test cần code HR

// Bộ test hiện CHỈ GIỮ Ở MÁY (`.gitignore` bỏ qua `*.test.js`), nên bản clone mới không có thư mục này.
if (!fs.existsSync(TESTS_DIR)) {
  console.error('Không có thư mục backend/tests — bộ test chỉ giữ ở máy, không nằm trong git.\n'
    + 'Xin bản test từ chủ dự án, hoặc xem docs/specs/01-execution-roadmap.md (task S1-01).');
  process.exit(1);
}

const hrAvailable = fs.existsSync(HR_MODULE_DIR);
const all = fs.readdirSync(TESTS_DIR).filter((f) => f.endsWith('.test.js')).sort();
if (!all.length) {
  console.error(`Không tìm thấy file *.test.js nào trong ${TESTS_DIR}.`);
  process.exit(1);
}
const skipped = hrAvailable ? [] : all.filter((f) => HR_TEST.test(f));
const files = all.filter((f) => !skipped.includes(f));

if (skipped.length) {
  console.log(`Bỏ qua ${skipped.length} file test HR: chưa có src/modules/hr trên nhánh này `
    + '(code ở nhánh mobile-hr). Gộp nhánh xong chúng tự chạy lại.');
}
console.log(`Chạy ${files.length} file test.\n`);

// ── Tự chụp lỗi test chập chờn ────────────────────────────────────────────────
// ĐÃ GẶP NHIỀU LẦN: một file test bất kỳ đỏ với đúng hai chữ 'test failed', KHÔNG kèm thông báo,
// trong khi không test nào trong file đó thất bại — chúng chưa kịp chạy.
// Đo được (2026-12-03): tiến trình con thoát mã 3221226505 = 0xC0000409, tức CHÍNH NODE TỰ ABORT
// ở tầng native, chết trong lúc còn đang nạp module (~260ms). Không bẫy JS nào bên trong kịp chạy
// nên không in ra gì. Tần suất ~1/11 lượt chạy cả bộ → ngồi dò rất tốn thời gian.
//
// → Bật sẵn HAI lưới an toàn, lần xảy ra tiếp theo tự được chụp, không cần ai ngồi chờ:
//   1. --report-on-fatalerror của Node: ghi file JSON có stack gốc tầng native + lý do abort.
//      PHẢI truyền qua NODE_OPTIONS, không phải dòng lệnh: node:test chạy mỗi file test trong một
//      TIẾN TRÌNH CON, và cờ dòng lệnh KHÔNG lan xuống đó (đã thử: không ghi được gì).
//      Lưới này phụ thuộc vào việc Node kịp chạy trình xử lý lỗi của nó.
//   2. Reporter phụ (scripts/test-crash-reporter.mjs): chạy ở tiến trình CHA nên LUÔN ghi được
//      mã thoát, kể cả khi tiến trình con chết kiểu không kịp dọn dẹp gì.
// Cả hai đều không ảnh hưởng tới lúc test chạy bình thường.
const REPORT_DIR = path.join(__dirname, '../.test-reports');
fs.rmSync(REPORT_DIR, { recursive: true, force: true }); // dọn lượt trước → thứ tìm thấy sau là của lượt này
fs.mkdirSync(REPORT_DIR, { recursive: true });

// Lọc đối số người dùng truyền thêm (vd --test-name-pattern=...), bỏ đối số rỗng.
const extra = process.argv.slice(2).filter(Boolean);

// Chỉ gắn reporter phụ khi người dùng KHÔNG tự truyền --test-reporter (tránh xung đột đối số).
const nguoiDungTuChonReporter = extra.some((a) => a.startsWith('--test-reporter'));
const reporterArgs = nguoiDungTuChonReporter ? [] : [
  '--test-reporter=spec', '--test-reporter-destination=stdout',
  `--test-reporter=${pathToFileURL(path.join(__dirname, 'test-crash-reporter.mjs')).href}`,
  '--test-reporter-destination=stderr',
];

const args = ['--test', '--test-concurrency=1', ...reporterArgs, ...extra,
  ...files.map((f) => path.join('tests', f))];
const r = spawnSync(process.execPath, args, {
  stdio: 'inherit',
  cwd: path.join(__dirname, '..'),
  env: {
    ...process.env,
    MES_TEST_REPORT_DIR: REPORT_DIR,
    NODE_OPTIONS: [process.env.NODE_OPTIONS || '',
      '--report-on-fatalerror', `--report-directory=${REPORT_DIR}`].join(' ').trim(),
  },
});

const chup = fs.existsSync(REPORT_DIR) ? fs.readdirSync(REPORT_DIR) : [];
if (chup.length) {
  console.error('\n' + '='.repeat(78));
  console.error('ĐÃ CHỤP ĐƯỢC LỖI TEST CHẬP CHỜN — tiến trình test chết ở tầng native.');
  console.error('Đây là bằng chứng cần để truy nguyên nhân. ĐỪNG XOÁ, hãy gửi cho người sửa:');
  for (const f of chup) console.error('  ' + path.join(REPORT_DIR, f));
  console.error('');
  console.error('crash.log cho biết file nào + mã thoát.');
  console.error('report.*.json: đọc header.event, javascriptStack, nativeStack — đó là lý do abort.');
  console.error('='.repeat(78) + '\n');
} else {
  fs.rmSync(REPORT_DIR, { recursive: true, force: true }); // không có gì thì không để lại thư mục rác
}

process.exit(r.status === null ? 1 : r.status);
