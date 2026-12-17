const express = require('express');
const router = express.Router();
const { requirePerm } = require('../../core/requireAuth');
const lookups = require('./lookupController');
const settings = require('./settingsController');
const { SPEC_DEFS, SPEC_NAMES } = require('../../core/lib/specs');

// Cài đặt hệ thống: CHỈ Admin (đọc đầy đủ + ghi). Giá trị dùng chung cho các màn đã có trong /lookups (settings).
const adminOnly = (req, res, next) => (req.user?.is_admin ? next() : res.status(403).json({ message: 'Chỉ Admin được sửa cài đặt hệ thống' }));

router.get('/lookups', lookups.all);
// P2-06: định nghĩa thông số kỹ thuật cho form web — mọi người đã đăng nhập đọc được (không nhạy cảm).
router.get('/specs/definitions', (req, res) => res.json({ defs: SPEC_DEFS, keyOrder: SPEC_NAMES }));
router.get('/next-code/:entity', lookups.nextCode);
router.get('/app-settings/log', adminOnly, settings.log);   // đặt trước '/app-settings' cho rõ, path khác nhau nên thứ tự không bắt buộc
router.get('/app-settings', adminOnly, settings.list);
router.put('/app-settings', adminOnly, settings.save);

module.exports = router;
