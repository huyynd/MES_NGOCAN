const express = require('express');
const router = express.Router();
const { requirePerm, requireAnyPerm } = require('../../core/requireAuth');
const { uuidParam } = require('../../core/lib/validate');
const planning = require('./planningController');
const schedule = require('./scheduleController');
const { requireAssign } = require('../../core/lib/stageScope');

router.param('taskId', uuidParam('Không tìm thấy việc'));

router.get('/planning/from-orders', planning.fromOrders);
router.post('/planning/generate', requirePerm('planning:create'), planning.generate);
router.get('/planning/groups', planning.groups);
router.get('/planning/material-requirements', planning.materialRequirements);
// Lịch sản xuất theo máy (Gantt)
router.get('/planning/schedule', requireAnyPerm(['planning', 'view']), schedule.list);
router.get('/planning/schedule/:taskId/machines', requireAssign, schedule.machines);
router.put('/planning/schedule/:taskId', requireAssign, schedule.save);

module.exports = router;
