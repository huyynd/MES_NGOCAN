/**
 * Danh sách EXTENSION — docs/specs/00-target-architecture.md §2. P2-08 / P2-09 (2026-12-08).
 *
 * Mỗi extension:
 *   name        — thư mục trong extensions/
 *   settingKey  — khóa bật/tắt trong app_settings (core/lib/settings.js). KHÔNG có = LUÔN BẬT.
 *
 * film-bag LUÔN BẬT (không có công tắc): tắt nó thì công đoạn Thổi / Cắt KHÔNG GHI KHO NỮA (D20).
 * Muốn cho bật/tắt film-bag là quyết định riêng — phải hỏi chủ dự án.
 *
 * Nạp MỘT LẦN lúc dựng app (src/routes.js): load() đăng ký hook, mountRoutes(router) gắn route.
 */
const express = require('express');
const db = require('../core/db');
const hooks = require('../core/hooks');
const { getAppSettings } = require('../core/lib/settings');

const EXTENSIONS = [
  { name: 'film-bag' },                                                  // in bao bì màng: Thổi nhập cuộn BTP, Cắt trừ cuộn nhập TP
  { name: 'plastic-recycling', settingKey: 'ext_plastic_recycling' },   // tái chế nhựa — bật/tắt ở "Cài đặt hệ thống"
];

const mod = (name) => require(`./${name}`);

let done = false;
function load() {
  if (done) return;
  // Hook đăng ký cho MỌI extension (kể cả có công tắc): hook nào cần tôn trọng công tắc thì tự kiểm.
  // Hiện chỉ film-bag có hook, và film-bag luôn bật.
  for (const e of EXTENSIONS) mod(e.name).register(hooks);
  hooks.markLoaded();
  done = true;
}

/** Extension có công tắc đang bật không? Đọc MỖI LẦN gọi → đổi cấu hình có hiệu lực ngay. */
async function isEnabled(e) {
  if (!e.settingKey) return true;
  const s = await getAppSettings(db);
  return Number(s[e.settingKey]) !== 0;
}

/**
 * Gắn route của các extension vào router (gọi SAU requireAuth — route extension vẫn phải đăng nhập).
 * Mỗi extension có route nằm sau một CỔNG:
 *   • đường dẫn không thuộc extension → bỏ qua ngay, KHÔNG truy vấn DB (không làm chậm route khác);
 *   • thuộc extension mà đang TẮT → bỏ qua cả router của nó → rơi xuống 404 như route không tồn tại.
 */
function mountRoutes(router) {
  for (const e of EXTENSIONS) {
    const m = mod(e.name);
    if (!m.routes) continue;
    const sub = express.Router();
    sub.use(async (req, res, next) => {
      if (!req.path.startsWith(m.pathPrefix)) return next('router');
      try {
        if (!(await isEnabled(e))) return next('router');
        return next();
      } catch (err) { return next(err); }
    });
    sub.use(m.routes);
    router.use('/', sub);
  }
}

module.exports = { EXTENSIONS, load, mountRoutes, isEnabled };
