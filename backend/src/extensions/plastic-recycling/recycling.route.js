const express = require('express');
const router = express.Router();
const { requirePerm } = require('../../core/requireAuth');
const recycling = require('./recyclingController');
const { editLock } = require('../../core/lib/editLock');
const { uuidParam } = require('../../core/lib/validate');
// :id không phải UUID → 404 trước khi chạm CSDL
router.param('id', uuidParam('Không tìm thấy phiếu tái chế'));

// Using production:edit permission for recycling operations
// Khóa sửa (docs/specs/khoa-sua-dung-chung.md): danh sách cuộn PE lưu đè cả bảng nên phải giữ khóa
const ticketLock = editLock({ entity: 'recycling', noun: 'phiếu tái chế', table: 'recycling_tickets', children: [['recycling_rolls', 'ticket_id']] });

router.get('/recycling', recycling.list);
router.get('/recycling/:id', recycling.getById);
router.post('/recycling', requirePerm('production:edit'), recycling.create);
router.put('/recycling/:id/weigh', requirePerm('production:edit'), ticketLock.requireFree, recycling.weigh);
router.put('/recycling/:id/receive', requirePerm('production:edit'), ticketLock.requireHeld, recycling.receiveRolls);
router.put('/recycling/:id/complete', requirePerm('production:edit'), ticketLock.requireFree, recycling.complete);
ticketLock.mount(router, '/recycling/:id', { view: requirePerm('production:view'), edit: requirePerm('production:edit') });

module.exports = router;
