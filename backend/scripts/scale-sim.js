// backend/scripts/scale-sim.js — CÂN GIẢ LẬP (cân cuộn Thổi, plan T13). CHỈ dùng trên máy dev / môi trường test.
// Gửi một gói giống bộ chuyển RS232→WiFi gửi khi công nhân bấm nút trên cân.
//
// Cách dùng (PowerShell):
//   $env:SCALE_KEY = "<khóa thiết bị của trạm, lấy ở màn Cân cuộn → Quản trị trạm>"
//   node scripts/scale-sim.js --code SCALE-01 --kg 34.5
//   node scripts/scale-sim.js --code SCALE-01 --kg 34.5 --format reversed      # đầu cân gửi ngược ký tự
//   node scripts/scale-sim.js --code SCALE-01 --raw "US,GS,+0034.50kg"         # gửi nguyên chuỗi tùy ý
//   node scripts/scale-sim.js --code SCALE-01 --kg 30 --count 5 --every 3      # 5 cuộn, mỗi 3 giây, kg dao động ±1
// Tùy chọn: --url (mặc định http://localhost:4000), --format standard|plain|reversed|grams.
// Khóa lấy từ biến môi trường SCALE_KEY (không gõ khóa vào dòng lệnh để khỏi lưu vào lịch sử lệnh).
const args = Object.fromEntries(process.argv.slice(2).reduce((acc, a, i, all) => {
  if (a.startsWith('--')) acc.push([a.slice(2), all[i + 1] && !all[i + 1].startsWith('--') ? all[i + 1] : true]);
  return acc;
}, []));

const url = String(args.url || process.env.SCALE_URL || 'http://localhost:4000').replace(/\/$/, '');
const key = process.env.SCALE_KEY;
if (!args.code || !key || (!args.kg && !args.raw)) {
  console.error('Thiếu tham số. Cần: $env:SCALE_KEY + --code <mã trạm> + (--kg <số> hoặc --raw "<chuỗi>"). Xem đầu file.');
  process.exit(1);
}
if (/onrender\.com|vercel\.app/i.test(url) && !args.force) {
  console.error(`DỪNG: ${url} trông như môi trường thật. Cân giả lập chỉ dùng cho dev/test (thêm --force nếu chắc chắn).`);
  process.exit(1);
}

function frame(kg, format) {
  const fixed = Math.abs(kg).toFixed(2).padStart(7, '0');      // 0034.50
  const sign = kg < 0 ? '-' : '+';
  switch (format) {
    case 'plain': return `wn${Math.abs(kg).toFixed(1).padStart(6, '0')}kg\r\n`;
    case 'reversed': return `=${fixed.split('').reverse().join('')}\r\n`;
    case 'grams': return `ST,GS,${sign}${String(Math.round(Math.abs(kg) * 1000)).padStart(6, '0')}g\r\n`;
    default: return `ST,GS,${sign}${fixed}kg\r\n`;
  }
}

async function sendOne(raw) {
  const res = await fetch(`${url}/api/scale-ingest/${encodeURIComponent(args.code)}`, {
    method: 'POST', headers: { 'Content-Type': 'text/plain', 'X-Scale-Key': key }, body: raw,
  });
  const body = await res.json().catch(() => ({}));
  console.log(`${new Date().toLocaleTimeString('vi-VN')}  gửi ${JSON.stringify(raw)}  →  ${res.status} ${body.result || ''} ${body.roll_code || ''} ${body.reason || body.message || ''}`);
}

(async () => {
  const count = Math.max(1, Number(args.count) || 1);
  const every = Math.max(0, Number(args.every) || 0);
  for (let i = 0; i < count; i++) {
    const kg = Number(args.kg) + (count > 1 ? Math.round((Math.random() * 2 - 1) * 100) / 100 : 0);
    await sendOne(args.raw ? String(args.raw) : frame(kg, args.format));
    if (i < count - 1 && every) await new Promise((r) => setTimeout(r, every * 1000));
  }
})().catch((e) => { console.error('Lỗi gửi:', e.message); process.exit(1); });
