// Máy chung của tổ — gắn TRƯỚC requireAuth trong src/routes.js: dùng phiên riêng (stationAuth), không dùng phiên đăng nhập.
const express = require('express');
const rateLimit = require('express-rate-limit');
const requireAuth = require('../../core/requireAuth');
const { stationAuth } = require('./stationAuth');
const c = require('./stationController');

const perStation = (max) => rateLimit({
  windowMs: 60 * 1000, max, standardHeaders: true, legacyHeaders: false,
  keyGenerator: (req) => `station:${req.station.jti}`,
  message: { message: 'Thao tác quá nhanh, vui lòng thử lại sau ít giây.' },
});

/** Phần chấm công (router của tổ, kiểm PIN) do nơi lắp ráp app (src/routes.js) đưa vào — module sản xuất không gọi thẳng module nhân sự. */
module.exports = ({ team, verifyEmployeePin }) => {
  const router = express.Router();
  router.post('/station/open', requireAuth, team.requireTeamLeader, c.open);

  // Phiên máy: danh sách tên, chấm công, kiểm PIN
  router.post('/station/close', stationAuth('station'), c.close);
  router.post('/station/identify', stationAuth('station'), perStation(30), c.identify(verifyEmployeePin));
  router.use('/station/hr', stationAuth('station'), (req, res, next) => { req.url = `/hr${req.url}`; team(req, res, next); });

  // Phiên công nhân: chỉ việc của mình
  const worker = stationAuth('worker');
  router.get('/station/tasks', worker, c.tasks);
  router.put('/station/tasks/:taskId/status', worker, c.ownTask, c.setStatus);
  router.get('/station/tasks/:taskId/rolls', worker, c.ownTask, c.rolls);
  router.post('/station/tasks/:taskId/rolls', worker, c.ownTask, c.recordRolls);
  return router;
};
