const express = require('express');
const router = express.Router();
const receipts = require('./paymentReceiptController');
const { receivablesPeriod } = require('./receivablePeriodController');
const { receiptLock, openingLock } = require('./salesLocks');
const { canViewAmounts, canEditAmounts } = require('../../core/lib/money');
const { uuidParam } = require('../../core/lib/validate');
// :id không phải UUID → 404 trước khi chạm CSDL
router.param('id', uuidParam('Không tìm thấy phiếu thanh toán'));
router.param('customerId', uuidParam('Không tìm thấy khách hàng'));

// Phiếu thanh toán + Báo cáo công nợ — quyền tiền (xem / ghi) kiểm trong controller (money.js)
// Kiểm quyền tiền trước khi kiểm khóa sửa (không để lộ ai đang sửa cho người không có quyền)
const viewMoney = (req, res, next) => (canViewAmounts(req) ? next() : res.status(403).json({ message: 'Bạn không có quyền xem số liệu tiền / công nợ.' }));
const editMoney = (req, res, next) => (canEditAmounts(req) ? next() : res.status(403).json({ message: 'Bạn không có quyền ghi nhận / hủy thanh toán.' }));

router.get('/payment-receipts', receipts.list);
router.post('/payment-receipts', receipts.create);
router.get('/payment-receipts/customer/:customerId', receipts.customerSummary);
router.get('/payment-receipts/:id', receipts.getById);
router.put('/payment-receipts/:id', editMoney, receiptLock.requireHeld, receipts.update);
router.post('/payment-receipts/:id/cancel', editMoney, receiptLock.requireFree, receipts.cancel);
receiptLock.mount(router, '/payment-receipts/:id', { view: viewMoney, edit: editMoney });
router.get('/receivables', receipts.receivables);
router.get('/receivables-period', receivablesPeriod); // công nợ theo kỳ (app)
router.get('/receivables/:customerId', receipts.receivableDetail);
router.put('/receivables/:customerId/opening', editMoney, openingLock.requireHeld, receipts.saveOpening);
router.delete('/receivables/:customerId/opening', editMoney, openingLock.requireFree, receipts.deleteOpening);
openingLock.mount(router, '/receivables/:customerId/opening', { view: viewMoney, edit: editMoney });

module.exports = router;
