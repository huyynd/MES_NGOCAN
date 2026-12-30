const express = require('express');
const router = express.Router();
const { requireAnyPerm } = require('../../core/requireAuth');
const reportController = require('./reportController');
const { productionPeriod } = require('./productionPeriodController');

// Q8 / S1-25 (chốt 2026-12-05 — xem D11): ba báo cáo "của cả xưởng" cần quyền "Báo cáo KPI"
// (reports) hoặc "Báo cáo giám đốc" (rep_director). Trước đây AI ĐĂNG NHẬP CŨNG GỌI ĐƯỢC.
// Nhân viên xưởng (tài khoản gắn linked_worker) KHÔNG vào được: số của cả xưởng không phải
// "số của mình" — chỉ hai báo cáo nhân viên dưới đây mới có nhánh "tự xem mình".
const canReports = requireAnyPerm(['reports', 'view'], ['rep_director', 'view']);
router.get('/reports/kpi', canReports, reportController.kpi);
router.get('/reports/detailed', canReports, reportController.detailed);
router.get('/reports/machines', canReports, reportController.machines);
// Tab Sản xuất của app theo kỳ: số của cả xưởng, cùng quyền với ba báo cáo trên
router.get('/reports/production-period', canReports, productionPeriod);
// Báo cáo giám đốc: chỉ ai được cấp menu "Báo cáo giám đốc" (rep_director) — trước đây ai cũng gọi được
router.get('/reports/director', requireAnyPerm(['rep_director', 'view']), reportController.director);
// Báo cáo sản lượng: kế hoạch chuyển kỳ (chốt 2026-11-13)
router.get('/reports/output', requireAnyPerm(['prod_output', 'view'], ['production', 'view']), reportController.output);
router.get('/reports/employees', reportController.employees);
router.get('/reports/employees/:worker/tasks', reportController.employeeTasks);


module.exports = router;
