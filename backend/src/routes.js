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
router.use('/', require('./modules/hr/kiosk.route')); // [HR-G2] kiosk + ảnh ký có hạn (public) — 2026-10-23, CHƯA PHÁT HÀNH

router.use('/', require('./modules/production/station.route')({
  team: require('./modules/hr/team.route'), verifyEmployeePin: require('./modules/hr/kioskController').verifyEmployeePin,
})); // máy chung của tổ: phiên riêng, bấm tên + PIN
// Cân cuộn Thổi: bộ chuyển cân gửi gói vào đây — xác thực bằng khóa thiết bị (X-Scale-Key), không phải tài khoản.
router.use('/scale-ingest', require('./modules/production/scaleIngest.route'));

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
router.use('/', require('./modules/production/scale.route'));
// P2-09: route của extension (tái chế nhựa…) — gắn ĐÚNG chỗ cũ (sau requireAuth), qua cổng bật/tắt
// theo cấu hình: tắt thì 404 như route không tồn tại.
extensions.mountRoutes(router);
router.use('/', require('./modules/masterData/lookup.route'));
router.use('/', require('./modules/hr/hrConfig.route')); // [HR-G1] Chấm công — 2026-10-22, CHƯA PHÁT HÀNH
router.use('/', require('./modules/hr/hrAttendance.route')); // [HR-G2] tablet, lần chấm, ảnh — 2026-10-23, CHƯA PHÁT HÀNH
router.use('/', require('./modules/hr/team.route')); // [HR-TEAM] tablet tổ trưởng: công nhân chọn tên + PIN + ảnh + GPS
router.use('/', require('./modules/hr/hrLeave.route')); // [HR-G4] đơn nghỉ, số dư, thông báo — 2026-10-26, CHƯA PHÁT HÀNH
router.use('/', require('./modules/hr/hrWorkday.route')); // [HR-G3] phân ca, duyệt, sửa công, ngày công — 2026-10-23, CHƯA PHÁT HÀNH
router.use('/', require('./modules/hr/hrReport.route')); // [HR-G5] bảng công, bất thường, Excel, chốt công — 2026-10-26, CHƯA PHÁT HÀNH

module.exports = router;

