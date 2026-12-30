const express = require('express');
const router = express.Router();
const { requirePerm, requireAnyPerm } = require('../../core/requireAuth');
const { hideCustomerContact } = require('../../core/lib/visibility');
const salesOrders = require('./salesOrderController');
const { orderLock } = require('./salesLocks');
const { uuidParam } = require('../../core/lib/validate');
// :id không phải UUID → 404 trước khi chạm CSDL
router.param('id', uuidParam('Không tìm thấy bản ghi'));

const importCtrl = require('./importController');
const multer = require('multer');
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 50 * 1024 * 1024 } });

// Xem đơn hàng: người có quyền xem Đơn hàng / Giao hàng / Khách hàng (màn Giao hàng & chi tiết khách cũng đọc đơn).
// Thông tin liên hệ khách trong đơn bị ẩn với người không có quyền liên hệ (core/lib/visibility.js).
const canReadOrders = [requireAnyPerm(['orders', 'view'], ['deliveries', 'view'], ['md_customers', 'view']), hideCustomerContact];

router.get('/customers/:id/orders', ...canReadOrders, salesOrders.byCustomer);
router.get('/customers/:id/deliverable-orders', ...canReadOrders, salesOrders.deliverableOrders);
router.get('/sales-orders', ...canReadOrders, salesOrders.list);
router.post('/sales-orders', requirePerm('orders:create'), salesOrders.create);
router.get('/sales-orders/:id', ...canReadOrders, salesOrders.getById);
router.put('/sales-orders/:id', requirePerm('orders:edit'), orderLock.requireHeld, salesOrders.update);
router.delete('/sales-orders/:id', requirePerm('orders:delete'), orderLock.requireFree, salesOrders.remove);
orderLock.mount(router, '/sales-orders/:id', { view: canReadOrders, edit: requirePerm('orders:edit') });

// R6 — đóng đơn giao thiếu / "Hủy hoàn thành". Quyền kiểm TRONG controller (production.close_period,
// không phải quyền 'orders'), vì "Đóng" còn bị giới hạn khoảng ngày chốt cuối tháng còn "Hủy hoàn
// thành" thì không — hai thao tác khác điều kiện nên không gộp vào một middleware.
router.post('/sales-orders/:id/close', salesOrders.close);
router.post('/sales-orders/:id/reopen', salesOrders.reopen);
// Nhật ký đóng / "Hủy hoàn thành" của một đơn (D9) — chỉ đọc, quyền kiểm trong controller.
router.get('/sales-orders/:id/close-log', salesOrders.closeLog);

// Upload Excel
router.post('/import/orders/preview', requirePerm('orders:create'), importCtrl.previewOrders);
router.post('/import/orders/confirm', requirePerm('orders:create'), importCtrl.confirmOrders);

module.exports = router;
