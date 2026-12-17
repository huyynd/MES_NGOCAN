const express = require('express');
const router = express.Router();
const requireAuth = require('./core/requireAuth');

// P2-08: nạp các extension đang bật (film-bag: ghi kho Thổi/Cắt) vào điểm mở rộng core/hooks.
// Phải nạp ở NƠI LẮP RÁP app — lõi (modules/, core/) không được require extensions/. Quên nạp thì
// core/hooks BÁO LỖI khi gọi, không lặng lẽ bỏ qua việc ghi kho.
const extensions = require('./extensions/registry');
extensions.load();

// ---- Public Routes ----
router.use('/auth', require('./modules/auth/auth.route'));

// ========================================================
// Toàn bộ route bên dưới yêu cầu xác thực hợp lệ
// ========================================================
router.use(requireAuth);

router.use('/', require('./modules/masterData/masterData.route'));
router.use('/', require('./modules/auth/role.route'));
router.use('/', require('./modules/auth/user.route'));
router.use('/', require('./modules/production/workSchedule.route'));
router.use('/', require('./modules/sales/salesOrder.route'));
router.use('/', require('./modules/sales/delivery.route'));
router.use('/', require('./modules/sales/payment.route'));
router.use('/', require('./modules/production/production.route'));
router.use('/', require('./modules/engineering/process.route'));
router.use('/', require('./modules/engineering/bom.route'));
router.use('/', require('./modules/production/planning.route'));
router.use('/', require('./modules/inventory/inventory.route'));
router.use('/', require('./modules/production/dashboard.route'));
router.use('/', require('./modules/production/report.route'));
// P2-09: route của extension (tái chế nhựa…) — gắn ĐÚNG chỗ cũ (sau requireAuth), qua cổng bật/tắt
// theo cấu hình: tắt thì 404 như route không tồn tại.
extensions.mountRoutes(router);
router.use('/', require('./modules/masterData/lookup.route'));

module.exports = router;

