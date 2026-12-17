// P2-05 — LUẬT PHỤ THUỘC GIỮA CÁC TẦNG (docs/specs/00-target-architecture.md §2, "bắt buộc").
//
//   • extensions/ → được gọi modules/ và core/.
//   • modules/    → chỉ gọi core/, config/ và các điểm mở rộng. KHÔNG require từ extensions/,
//                   và KHÔNG gọi thẳng module khác.
//   • core/       → không gọi modules/ (và đương nhiên không gọi extensions/).
//
// Test chỉ ĐỌC mã nguồn (không cần DB). Quét require / import / import() có đường dẫn tương đối,
// ở cả backend (backend/src) lẫn web (src).
//
// NỢ ĐÃ BIẾT: code hiện tại vi phạm 5 chỗ (danh sách NO_DA_BIET bên dưới). Nghiệm thu P2-05 là
// "pass trên code hiện tại", nên các chỗ đó được ghi nhận kèm lý do thay vì sửa vội ở đây — nhất
// là core → auth nằm trong requireAuth.js, cửa xác thực của MỌI API, sửa phải có plan riêng.
// Test ĐỎ khi:
//   1. xuất hiện vi phạm MỚI không có trong danh sách nợ;
//   2. một mục nợ ĐÃ HẾT (đã sửa) mà chưa xóa khỏi danh sách — để danh sách luôn đúng sự thật.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const REPO = path.join(__dirname, '../..');
const GOC = { backend: path.join(REPO, 'backend/src'), web: path.join(REPO, 'src') };

/** Mọi đường dẫn tương đối mà một file import / require (static + dynamic, kể cả import nhiều dòng). */
function duongDanImport(src) {
  const out = [];
  const re = /require\(\s*['"]([^'"]+)['"]\s*\)|import\s[\s\S]*?\sfrom\s*['"]([^'"]+)['"]|import\s*['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)/g;
  let m;
  while ((m = re.exec(src))) {
    const p = m[1] || m[2] || m[3] || m[4];
    if (p && p.startsWith('.')) out.push(p);
  }
  return out;
}

const duyet = (d) => (fs.existsSync(d) ? fs.readdirSync(d, { withFileTypes: true }).flatMap((e) =>
  (e.isDirectory() ? (e.name === 'node_modules' ? [] : duyet(path.join(d, e.name))) : [path.join(d, e.name)])) : []);

/** Tầng của một file: 'core', 'config', 'modules/<tên>', 'extensions/<tên>', hoặc 'goc' (file ở gốc). */
function tang(goc, file) {
  const p = path.relative(goc, file).split(path.sep);
  if (p.length === 1) return 'goc';
  if (p[0] === 'modules' || p[0] === 'extensions') return `${p[0]}/${p[1]}`;
  return p[0];
}

/** Tất cả cạnh phụ thuộc VƯỢT TẦNG: { phia, tu (file), den (file), a (tầng), b (tầng) }. */
function canhVuotTang() {
  const ket = [];
  for (const [phia, goc] of Object.entries(GOC)) {
    for (const f of duyet(goc).filter((x) => /\.(js|jsx|mjs|cjs)$/.test(x))) {
      for (const rel of duongDanImport(fs.readFileSync(f, 'utf8'))) {
        const dich = path.resolve(path.dirname(f), rel);
        if (!dich.startsWith(goc + path.sep)) continue;   // ra ngoài gốc (vd backend/scripts) — không xét
        const a = tang(goc, f); const b = tang(goc, dich);
        if (a !== b) ket.push({ phia, tu: path.relative(REPO, f).split(path.sep).join('/'), den: path.relative(REPO, dich).split(path.sep).join('/'), a, b });
      }
    }
  }
  return ket;
}

/** Cạnh này có vi phạm luật §2 không? Trả câu giải thích, hoặc null nếu hợp lệ. */
function viPham({ a, b }) {
  const laModule = (t) => t.startsWith('modules/');
  const laExt = (t) => t.startsWith('extensions/');
  if (a === 'core' && (laModule(b) || laExt(b))) return 'core/ không được gọi lên modules/ hay extensions/';
  if (laModule(a) && laExt(b)) return 'modules/ không được require từ extensions/ (phải đi qua điểm mở rộng)';
  if (laModule(a) && laModule(b)) return 'modules/ không được gọi thẳng module khác (chỉ core/, config/, điểm mở rộng)';
  return null;
}

// Mỗi mục: 'file-gọi -> file-bị-gọi', đích BỎ ĐUÔI (.js/.jsx…) — vì require hay viết không đuôi.
const NO_DA_BIET = {
  // core → modules/auth: cửa xác thực của MỌI API cần giải mã token, kiểm phiên, tính quyền — mà các
  // hàm đó đang nằm trong controller của auth. Sửa: dời decodeToken / isSessionActive /
  // calculateEffectivePermissions xuống core/ — CHẠM BẢO MẬT, cần plan riêng.
  'backend/src/core/requireAuth.js -> backend/src/modules/auth/authController':
    'cửa xác thực dùng decodeToken / isSessionActive của auth',
  'backend/src/core/requireAuth.js -> backend/src/modules/auth/roleController':
    'cửa xác thực dùng calculateEffectivePermissions của auth',
  // module → module
  'backend/src/modules/inventory/inventoryController.js -> backend/src/modules/production/materialGate':
    'kho cần biết luồng NVL mới / câu chặn đảo phiếu — nên dời materialGate xuống core/lib',
  'backend/src/modules/masterData/masterData.route.js -> backend/src/modules/production/productionController':
    'route danh mục gọi controller sản xuất — xem lại khi tách productionController (P2-07)',
  'src/modules/sales/Orders.jsx -> src/modules/production/closing':
    'closing.jsx là phần DÙNG CHUNG cho Sản xuất và Kinh doanh (ghi ngay đầu file) — nên dời ra chỗ dùng chung',
};
const khoa = (c) => `${c.tu} -> ${c.den.replace(/\.(js|jsx|mjs|cjs)$/, '')}`;

// ── 0. Chính bộ quét phải bắt được — tránh "lưới rỗng" ───────────────────────
test('Bộ quét đọc đủ mọi kiểu import / require', () => {
  const mau = `
    const a = require('../core/db');
    const { b } = require( "./lib/money" );
    import c from '../core/x.js';
    import { d,
             e } from "../modules/sales/y.jsx";
    import './side-effect.css';
    const f = await import('../extensions/film-bag/index.js');
    const g = require('express');            // gói ngoài → bỏ qua
  `;
  assert.deepEqual(duongDanImport(mau),
    ['../core/db', './lib/money', '../core/x.js', '../modules/sales/y.jsx', './side-effect.css', '../extensions/film-bag/index.js']);
});

test('Bộ quét thật sự thấy các cạnh vượt tầng trong code (không phải lưới rỗng)', () => {
  const canh = canhVuotTang();
  // Code hiện có hàng trăm cạnh modules → core. Không thấy cạnh nào nghĩa là bộ quét hỏng.
  assert.ok(canh.filter((c) => c.phia === 'backend' && c.a.startsWith('modules/') && c.b === 'core').length > 50,
    'bộ quét không thấy cạnh modules → core nào — bộ quét hỏng chứ không phải code sạch');
  assert.ok(canh.some((c) => c.phia === 'web'), 'bộ quét không thấy cạnh nào ở phía web');
});

test('Phân loại vi phạm đúng luật §2', () => {
  assert.match(viPham({ a: 'core', b: 'modules/auth' }), /core/);
  assert.match(viPham({ a: 'core', b: 'extensions/film-bag' }), /core/);
  assert.match(viPham({ a: 'modules/sales', b: 'extensions/film-bag' }), /extensions/);
  assert.match(viPham({ a: 'modules/sales', b: 'modules/production' }), /module khác/);
  // Hợp lệ:
  assert.equal(viPham({ a: 'modules/sales', b: 'core' }), null);
  assert.equal(viPham({ a: 'modules/sales', b: 'config' }), null);
  assert.equal(viPham({ a: 'extensions/film-bag', b: 'modules/production' }), null);
  assert.equal(viPham({ a: 'extensions/film-bag', b: 'core' }), null);
  assert.equal(viPham({ a: 'goc', b: 'modules/sales' }), null, 'file gốc (routes.js, MesApp) là nơi lắp ráp, được gọi module');
});

// ── 1. Luật §2 ───────────────────────────────────────────────────────────────
test('Không có vi phạm luật phụ thuộc MỚI (ngoài danh sách nợ đã biết)', () => {
  const moi = canhVuotTang().filter((c) => viPham(c) && !(khoa(c) in NO_DA_BIET));
  assert.deepEqual(moi.map((c) => `${khoa(c)}   ← ${viPham(c)}`), [],
    'Có phụ thuộc vượt tầng MỚI. Sửa cho đúng luật §2 (docs/specs/00-target-architecture.md), ĐỪNG thêm vào NO_DA_BIET trừ khi đã hỏi chủ dự án.');
});

test('Danh sách nợ đã biết vẫn đúng sự thật (mục nào đã sửa thì phải xóa khỏi danh sách)', () => {
  const conLai = new Set(canhVuotTang().filter(viPham).map(khoa));
  const daHet = Object.keys(NO_DA_BIET).filter((k) => !conLai.has(k));
  assert.deepEqual(daHet, [], 'Các mục nợ này ĐÃ ĐƯỢC SỬA — tốt! Xóa chúng khỏi NO_DA_BIET trong test này.');
});
