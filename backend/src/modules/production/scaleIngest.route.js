// backend/src/modules/production/scaleIngest.route.js — cửa nhận gói từ bộ chuyển cân (TRƯỚC requireAuth).
// Không có người đăng nhập: xác thực bằng khóa thiết bị riêng từng trạm (header X-Scale-Key, lưu dạng băm).
const express = require('express');
const router = express.Router();
const scale = require('./scaleController');

router.post('/:code', ...scale.ingestBodyParsers, scale.ingest);

module.exports = router;
