// backend/src/extensions/plastic-recycling/index.js — extension TÁI CHẾ NHỰA (phiếu tái chế, cân, nhận cuộn).
// P2-09 (2026-12-08): dời nguyên thư mục từ modules/recycling (git mv). Bật/tắt bằng khóa cấu hình
// `ext_plastic_recycling` (core/lib/settings.js, mặc định BẬT) — registry gắn route qua cổng đọc khóa đó.

module.exports = {
  routes: require('./recycling.route'),   // router express, đường dẫn bắt đầu bằng /recycling
  pathPrefix: '/recycling',
  register() {},                          // chưa dùng điểm mở rộng nào của lõi
};
