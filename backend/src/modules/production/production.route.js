const express = require('express');
const router = express.Router();
const { requirePerm } = require('../../core/requireAuth');
const production = require('./productionController');
const reassign = require('./taskReassignController');
const { requireAssign } = require('../../core/lib/stageScope');
const orderLock = require('../../core/lib/orderLock');

const { requireFree, requireHeld } = orderLock;
const { uuidParam } = require('../../core/lib/validate');

// Mọi route :id / :taskId của router này: không phải UUID → 404 trước khi chạm CSDL (cùng câu notUuid trong controller)
router.param('id', uuidParam('Không tìm thấy lệnh sản xuất'));
router.param('taskId', uuidParam('Không tìm thấy dòng phân công'));

router.get('/production-orders', production.list);
router.post('/production-orders', requirePerm('production:create'), production.create);
// Kiểm trần NVL trước khi lưu (chỉ đọc): lệnh mới cần quyền tạo, lệnh đang sửa cần quyền sửa — như route tạo / sửa lệnh
router.post('/production-orders/check-material-cap',
  (req, res, next) => requirePerm(req.body && req.body.id ? 'production:edit' : 'production:create')(req, res, next),
  production.checkMaterialCap);
router.get('/production-orders/:id', production.getById);
router.put('/production-orders/:id', requirePerm('production:edit'), requireHeld, production.update);
// Khóa sửa lệnh: mỗi lệnh chỉ một người ở chế độ Sửa
orderLock.mount(router, '/production-orders/:id', { view: requirePerm('production:view'), edit: requirePerm('production:edit') });
router.put('/production-orders/:id/schedule', requireAssign, requireFree, production.schedule);
router.put('/production-orders/:id/reschedule', requireAssign, requireFree, production.reschedule);
router.get('/production/gantt', production.gantt);
router.get('/production/machine-availability', production.machineAvailability);
router.get('/production/execution', production.executionTasks);
router.get('/production/task-by-code/:code', production.getTaskByCode);
router.put('/production/tasks/:taskId', requirePerm('production:edit'), production.updateTask);
router.post('/production/tasks/:taskId/reopen', production.reopenTask);
router.get('/production/tasks/:taskId/reassign', requireAssign, reassign.options); // giao lại việc cho người khác
router.post('/production/tasks/:taskId/reassign', requireAssign, reassign.reassign);
router.post('/production/tasks/:taskId/change-machine', requireAssign, reassign.changeMachine); // đổi máy khi đang làm
router.get('/production-orders/:id/tasks', production.getTasks);
router.get('/production-orders/:id/roll-availability', production.rollAvailability);
router.put('/production-orders/:id/tasks', requirePerm('production:edit'), production.saveTasks);
router.post('/production-orders/:id/complete-tasks', requirePerm('production:edit'), production.completeTasks);
router.post('/production-orders/:id/record-rolls', requirePerm('production:edit'), production.recordRolls); // ghi cuộn nhanh (mobile)
router.get('/production-orders/:id/record-rolls', production.listRecordedRolls);
router.get('/production-orders/:id/materials', production.getMaterials);
router.post('/production-orders/:id/materials', requirePerm('production:edit'), production.saveMaterials);
// NVL cần cung cấp (kế hoạch cấp NVL) + Yêu cầu NVL → xuất kho
router.get('/production-orders/:id/planned-materials', production.getPlannedMaterials);
router.post('/production-orders/:id/planned-materials', requirePerm('production:edit'), production.savePlannedMaterials);
router.get('/production-orders/:id/material-returns', production.materialReturns);
router.post('/production-orders/:id/material-returns', requirePerm('production:edit'), production.createMaterialReturn);
router.post('/production-orders/:id/finish', requirePerm('production:edit'), production.finish);

// ── Chốt & đóng lệnh cuối tháng (R3 + R4 + R5) — quyền close_period kiểm trong controller
// (close_period / approve_material_loss là quyền ĐỘNG ở roles.permissions, không dùng requirePerm chuỗi cố định).
// Khoảng ngày: chỉ chặn Đóng + danh sách / kết quả duyệt; "Hủy hoàn thành" và lịch sử không bị chặn ngày.
const closing = require('./closingController');
router.get('/production/closing/window', closing.window);
router.get('/production/closing/orders', closing.listOrders);
router.post('/production/closing/reviews', closing.saveReview);
router.get('/production/closing/periods', closing.listPeriods);
router.get('/production/closing/periods/:month', closing.getPeriod);
router.get('/production-orders/:id/close-preview', closing.closePreview);
router.post('/production-orders/:id/close', closing.close);
router.post('/production-orders/:id/reopen', closing.reopen);
// Q3 / S1-22 — nhật ký đóng / hủy đóng lệnh: CHỈ ĐỌC. Không có route sửa hay xoá (bảng chỉ-ghi-thêm).
router.get('/production-orders/:id/closing-log', closing.closingLog);
router.post('/production-orders/:id/request-materials', requirePerm('production:request'), production.requestMaterials);
router.delete('/production-orders/:id', requirePerm('production:delete'), requireFree, production.remove);

const scrap = require('./scrapController');

router.get('/scrap/workers', scrap.getWorkers);
router.get('/scrap/daily-wos', scrap.getDailyWos);
router.get('/scrap/records', scrap.getRecords);
router.get('/scrap/all-records', scrap.getAllRecords);
router.post('/scrap/records', requirePerm('production:edit'), scrap.saveRecords);
router.get('/scrap/statistics', scrap.getStats);
router.get('/scrap/summary', scrap.getSummary);
router.get('/scrap/daily-details', scrap.getDailyDetails);

module.exports = router;
