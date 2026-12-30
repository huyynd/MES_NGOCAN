const express = require('express');
const router = express.Router();
const { requirePerm, requireAnyPerm } = require('../../core/requireAuth');
const user = require('./userController');
const { editLock } = require('../../core/lib/editLock');
const { uuidParam } = require('../../core/lib/validate');
// :id không phải UUID → 404 trước khi chạm CSDL
router.param('id', uuidParam('Không tìm thấy tài khoản'));

// Danh sách tài khoản: chỉ màn Tài khoản / Vai trò / Phân quyền dùng — trước đây ai cũng đọc được
const canReadUsers = requireAnyPerm(['sys_users', 'view'], ['md_roles', 'view'], ['sys_permissions', 'view']);

// Khóa sửa (docs/specs/khoa-sua-dung-chung.md): thông tin tài khoản và quyền bổ sung chung một khóa
const userLock = editLock({ entity: 'users', noun: 'tài khoản', table: 'users', ignore: ['token_version', 'last_login_at'] });

router.get('/users', canReadUsers, user.list);
router.post('/users', requirePerm('sys:users:edit'), user.create);
router.get('/users/:id', canReadUsers, user.getById);
router.put('/users/:id', requirePerm('sys:users:edit'), userLock.requireHeld, user.update);
router.delete('/users/:id', requirePerm('sys:users:edit'), userLock.requireFree, user.remove);
userLock.mount(router, '/users/:id', { view: canReadUsers, edit: requirePerm('sys:users:edit') });

module.exports = router;
