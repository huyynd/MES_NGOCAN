// backend/src/core/requestContext.js — ngữ cảnh của request đang chạy (ai đang thao tác).
// requireAuth gắn user vào đây; các hàm lõi (vd applyStock ghi sổ cái) đọc ra mà không phải truyền tham số
// qua mọi tầng controller. Ngoài request (script, migrate) → null.
const { AsyncLocalStorage } = require('async_hooks');

const als = new AsyncLocalStorage();

const runWithUser = (user, fn) => als.run({ user }, fn);

/**
 * Tên người thao tác để ghi sổ (closed_by_name, decided_by_name, created_by_name…).
 * MỘT định nghĩa duy nhất — đừng viết lại `user.full_name || user.username` ở controller.
 * Nhận cả user của requireAuth (có full_name/username) và user của ngữ cảnh này (đã có name).
 */
const userName = (user) => user?.name || user?.full_name || user?.username || null;
const currentUser = () => als.getStore()?.user || null;

module.exports = { runWithUser, currentUser, userName };
