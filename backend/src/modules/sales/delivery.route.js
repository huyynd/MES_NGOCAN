const express = require('express');
const router = express.Router();
const { requirePerm } = require('../../core/requireAuth');
const deliveries = require('./deliveryController');
const { deliveryLock } = require('./salesLocks');
const { uuidParam } = require('../../core/lib/validate');
// :id không phải UUID → 404 trước khi chạm CSDL
router.param('id', uuidParam('Không tìm thấy phiếu giao'));
router.param('orderId', uuidParam('Không tìm thấy đơn hàng'));

router.get('/deliveries', deliveries.list);
router.post('/deliveries', requirePerm('deliveries:create'), deliveries.create);
router.get('/deliveries/from-order/:orderId', deliveries.fromOrder);
router.get('/deliveries/deliverable', deliveries.deliverable); // dòng đơn giao được của 1 khách (nhiều đơn/phiếu)
// Thanh toán: ghi nhận qua Phiếu thanh toán (payment.route.js) — không thu lẻ trên từng phiếu giao nữa
router.get('/deliveries/:id', deliveries.getById);
router.put('/deliveries/:id', requirePerm('deliveries:edit'), deliveryLock.requireHeld, deliveries.update);
deliveryLock.mount(router, '/deliveries/:id', { view: requirePerm('deliveries:view'), edit: requirePerm('deliveries:edit') });
router.put('/deliveries/:id/item-notes', requirePerm('deliveries:edit'), deliveryLock.requireHeld, deliveries.updateItemNotes); // sửa riêng ghi chú dòng (kể cả sau giao)
router.post('/deliveries/:id/ship', requirePerm('deliveries:approve'), deliveryLock.requireFree, deliveries.ship);
// K-12: khách trả hàng — nhập lại kho đúng lô / thông số đã giao
router.get('/deliveries/:id/returns', deliveries.returnable);
router.post('/deliveries/:id/returns', requirePerm('deliveries:approve'), deliveryLock.requireFree, deliveries.createReturn);
router.delete('/deliveries/:id', requirePerm('deliveries:delete'), deliveryLock.requireFree, deliveries.remove);

module.exports = router;
