// backend/src/modules/production/scale.route.js — cân cuộn Thổi (sau requireAuth).
const express = require('express');
const router = express.Router();
const { requirePerm } = require('../../core/requireAuth');
const scale = require('./scaleController');

// Quản trị trạm cân (mã, kiểu đọc chuỗi, khóa thiết bị): CHỈ Admin.
const adminOnly = (req, res, next) => (req.user?.is_admin ? next() : res.status(403).json({ message: 'Chỉ Admin được quản trị trạm cân' }));

router.get('/scales', requirePerm('production:view'), scale.list);
router.get('/scales/:stationId/live', requirePerm('production:view'), scale.live);
router.post('/scales/:stationId/bind', requirePerm('production:edit'), scale.bind);
router.post('/scales/:stationId/release', requirePerm('production:edit'), scale.release);

router.get('/scale-readings/pending', requirePerm('production:view'), scale.pending);
router.post('/scale-readings/:id/assign', requirePerm('production:edit'), scale.assignReading);
router.post('/scale-readings/:id/dismiss', requirePerm('production:edit'), scale.dismissReading);

router.get('/scale-stations', adminOnly, scale.adminList);
router.post('/scale-stations', adminOnly, scale.create);
router.put('/scale-stations/:stationId', adminOnly, scale.update);
router.post('/scale-stations/:stationId/rotate-key', adminOnly, scale.rotateKey);
router.get('/scale-stations/:stationId/raw', adminOnly, scale.rawDebug);

module.exports = router;
