// backend/src/modules/production/productionController.js — MẶT TIỀN của module sản xuất.
// P2-07 (2026-12-08): file này từng dài 1.762 dòng; code đã DỜI NGUYÊN VĂN sang các file *Service.js
// cùng thư mục (mỗi file ≤ 350 dòng). Ở đây chỉ xuất lại ĐÚNG các tên cũ để mọi nơi đang gọi
// (production.route, closingController, reportController, masterData.route, test) không phải sửa gì.
// Thêm hàm mới thì viết vào file *Service.js phù hợp rồi xuất lại ở đây.
const orderReadService = require('./orderReadService');
const orderService = require('./orderService');
const orderRecompute = require('./orderRecompute');
const scheduleService = require('./scheduleService');
const taskService = require('./taskService');
const taskCompletionService = require('./taskCompletionService');
const rollRecordService = require('./rollRecordService');
const stockPostingService = require('./stockPostingService');
const materialPlanService = require('./materialPlanService');
const materialIssueService = require('./materialIssueService');

exports.machineAvailability = scheduleService.machineAvailability;
exports.byMachine = scheduleService.byMachine;
exports.list = orderReadService.list;
exports.getById = orderReadService.getById;
exports.create = orderService.create;
exports.update = orderService.update;
exports.schedule = scheduleService.schedule;
exports.reschedule = scheduleService.reschedule;
exports.remove = orderService.remove;
exports.gantt = scheduleService.gantt;
exports.getTasks = taskService.getTasks;
exports.executionTasks = taskService.executionTasks;
exports.getTaskByCode = taskService.getTaskByCode;
exports.getMaterials = materialPlanService.getMaterials;
exports.saveMaterials = materialPlanService.saveMaterials;
exports.getPlannedMaterials = materialPlanService.getPlannedMaterials;
exports.checkMaterialCap = materialPlanService.checkMaterialCap;
exports.savePlannedMaterials = materialPlanService.savePlannedMaterials;
exports.requestMaterials = materialIssueService.requestMaterials;
exports.materialReturns = materialIssueService.materialReturns;
exports.createMaterialReturn = materialIssueService.createMaterialReturn;
exports.finish = taskCompletionService.finish;
exports.updateTask = taskService.updateTask;
exports.saveTasks = taskService.saveTasks;
exports.rollAvailability = stockPostingService.rollAvailability;
exports.completeTasks = taskCompletionService.completeTasks;
exports.recordRolls = rollRecordService.recordRolls;
exports.listRecordedRolls = rollRecordService.listRecordedRolls;
exports.reopenTask = taskCompletionService.reopenTask;
exports.SELECT_JOIN = orderReadService.SELECT_JOIN;
exports._postTaskStock = stockPostingService.postTaskStock;
exports._recomputeOrder = orderRecompute.recomputeOrder;
