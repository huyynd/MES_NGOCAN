const express = require('express');
const router = express.Router();
const auth = require('./authController');
const requireAuth = require('../../core/requireAuth');

router.post('/login', auth.login);
router.get('/me', auth.me);
router.post('/logout', auth.logout);
// Tự đổi mật khẩu của chính mình: cần ĐĂNG NHẬP nhưng KHÔNG cần quyền nào —
// đây là cửa duy nhất để tài khoản đang bị bắt đổi mật khẩu (S1-26) thoát ra.
router.post('/change-password', requireAuth, auth.changePassword);

module.exports = router;
