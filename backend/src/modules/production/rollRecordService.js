// backend/src/modules/production/rollRecordService.js — Ghi cuộn nhanh từ app mobile / tablet (record-rolls).
const db = require('../../core/db');
const { stockErrorResponse } = require('../../core/lib/stock');
const rollsLib = require('../../core/lib/rolls');
const { clientMessage } = require('../../core/lib/validate');
const { assertNotClosed, assertCanRecordOutput, gateErrorResponse } = require('./materialGate');
const { recomputeOrder } = require('./orderRecompute');
const { postTaskStock } = require('./stockPostingService');
const { lastTaskNo, saveLastTaskNo } = require('./rollTaskService');
const { assertTask, assertCanFinish } = require('../../core/lib/stageScope');
const { assertFree } = require('../../core/lib/orderLock');

const { allocRollCode, ROLL_NOTE_PREFIX } = rollsLib;

// POST /api/production-orders/:id/record-rolls — GHI CUỘN NHANH từ app mobile (chốt 2026-11-23).
// Body: { task_code: <dòng việc được giao>, weights: [kg, kg, ...] , finish?: bool }
// Mỗi số kg = 1 CUỘN = 1 dòng phân công MỚI (sao từ dòng việc: công đoạn, máy, ca, công nhân, SP đầu ra),
// được cấp mã cuộn, HOÀN THÀNH + NHẬP KHO ngay (cùng logic nút Hoàn thành trên web). Dòng việc gốc giữ nguyên để ghi tiếp.
// finish = true: kết thúc việc — xóa dòng việc gốc nếu nó chưa có SL thực (chỉ là dòng giao việc).
// Tất cả trong MỘT transaction: 1 cuộn lỗi → không cuộn nào được ghi.
exports.recordRolls = async (req, res) => {
  const client = await db.pool.connect();
  try {
    const poId = req.params.id;
    const tplCode = String(req.body?.task_code || '');
    const weights = (Array.isArray(req.body?.weights) ? req.body.weights : []).map(Number);
    const finish = req.body?.finish === true;
    if (!tplCode) return res.status(400).json({ message: 'Thiếu dòng việc.' });
    if (weights.length > 50) return res.status(400).json({ message: 'Mỗi lần ghi tối đa 50 cuộn.' });
    if (weights.some((w) => !Number.isFinite(w) || w <= 0 || w > 100000)) return res.status(400).json({ message: 'Số kg mỗi cuộn phải lớn hơn 0.' });
    if (!weights.length && !finish) return res.status(400).json({ message: 'Chưa nhập số kg của cuộn nào.' });

    await client.query('BEGIN');
    const bail = async (code, message) => { await client.query('ROLLBACK'); return res.status(code).json({ message }); };
    const po = (await client.query(
      `SELECT po.id, po.order_code, po.product_id, po.unit, po.specs, po.status, po.quantity, po.nvl_strict, po.close_reason, p.product_type, p.product_code
       FROM production_orders po JOIN products p ON p.id = po.product_id
       WHERE po.id = $1 AND po.is_deleted = FALSE FOR UPDATE OF po`, [poId])).rows[0];
    if (!po) return bail(404, 'Không tìm thấy lệnh sản xuất');
    if (po.status === 'Đã hủy') return bail(400, 'Lệnh đã Hủy — không ghi cuộn được.');
    assertNotClosed(po);
    if (weights.length) await assertCanRecordOutput(client, po); // QT3: lệnh mới chưa xuất NVL / đã trả hết NVL → chặn ghi cuộn
    const tpl = (await client.query(
      `SELECT * FROM production_tasks WHERE production_order_id = $1 AND task_code = $2 FOR UPDATE`, [poId, tplCode])).rows[0];
    if (!tpl) return bail(404, 'Không tìm thấy dòng việc — có thể vừa bị sửa trên web, hãy tải lại.');
    await assertTask(req, tpl);
    if (finish) { await assertCanFinish(req); await assertFree(client, req, poId); } // ghi cuộn không bị khóa sửa chặn
    if (!rollsLib.STAGE_NO[tpl.stage]) return bail(400, `Công đoạn "${tpl.stage}" không ghi theo cuộn.`);
    if (tpl.status === 'Hoàn thành' && weights.length) return bail(400, 'Dòng việc đã Hoàn thành — không ghi thêm cuộn.');
    const lacks = [];
    if (!tpl.machine_id) lacks.push('máy');
    if (!tpl.assigned_worker) lacks.push('công nhân');
    if (weights.length && lacks.length) return bail(400, `Dòng việc chưa có ${lacks.join(', ')} — nhờ quản lý phân công đủ trên web trước.`);

    // Ràng buộc 150% như lưu phân công: SL thực cộng dồn của công đoạn (kể cả cuộn mới) ≤ 150% SL cần SX
    const cap = Number(po.quantity) * 1.5;
    const { rows: [{ s: actSum }] } = await client.query(
      `SELECT COALESCE(SUM(actual_qty), 0)::numeric AS s FROM production_tasks WHERE production_order_id = $1 AND stage = $2`, [poId, tpl.stage]);
    const add = weights.reduce((a, b) => a + b, 0);
    if (Number(actSum) + add > cap + 1e-6) {
      return bail(400, `Tổng SL ${tpl.stage} sẽ là ${Math.round((Number(actSum) + add) * 100) / 100} — vượt 150% SL cần sản xuất (tối đa ${cap}).`);
    }

    const { rows: [mx] } = await client.query(
      'SELECT COALESCE(MAX(seq), 0)::int AS seq, array_agg(task_code) AS codes FROM production_tasks WHERE production_order_id = $1', [poId]);
    let seq = mx.seq; let suffix = await lastTaskNo(client, poId, mx.codes.map((task_code) => ({ task_code }))); // mã dòng chỉ tăng
    const created = [];
    for (const w of weights) {
      const code = `${po.order_code}-${++suffix}`;
      const rollCode = await allocRollCode(client, poId, tpl.stage);
      const { rows: [t] } = await client.query(`
        INSERT INTO production_tasks
          (production_order_id, task_code, stage, quantity, actual_qty, scrap_qty, machine_id, shift, planned_date, planned_end_date,
           assigned_team, assigned_worker, status, seq, note, assigned_worker_id, posted_qty, output_product_id, roll_code)
        VALUES ($1,$2,$3,$4,$4,0,$5,$6,COALESCE($7, CURRENT_DATE),COALESCE($8, $7, CURRENT_DATE),$9,$10,'Đang sản xuất',$11,$12,$13,0,$14,$15)
        RETURNING *`,
        [poId, code, tpl.stage, w, tpl.machine_id, tpl.shift, tpl.planned_date, tpl.planned_end_date,
          tpl.assigned_team, tpl.assigned_worker, ++seq, ROLL_NOTE_PREFIX + tpl.task_code, tpl.assigned_worker_id,
          tpl.output_product_id, rollCode]);
      const outQty = await postTaskStock(client, po, t, []);
      await client.query(`UPDATE production_tasks SET status = 'Hoàn thành', posted_qty = $2 WHERE id = $1`, [t.id, outQty]);
      created.push({ task_code: code, roll_code: rollCode, qty: w });
    }
    if (weights.length) await saveLastTaskNo(client, poId, suffix);
    let finished = false;
    if (finish && tpl.status !== 'Hoàn thành' && !(Number(tpl.actual_qty) > 0)) {
      await client.query('DELETE FROM production_tasks WHERE id = $1', [tpl.id]);
      finished = true;
    } else if (finish && tpl.status !== 'Hoàn thành') {
      // Dòng việc có SL ghi từ web: kết thúc = Hoàn thành dòng đó + nhập kho (như nút Hoàn thành trên web)
      if (lacks.length) return bail(400, `Dòng việc chưa có ${lacks.join(', ')} — nhờ quản lý phân công đủ trên web trước.`);
      await assertCanRecordOutput(client, po);
      const outQty = await postTaskStock(client, po, tpl, []);
      await client.query(`UPDATE production_tasks SET status = 'Hoàn thành', posted_qty = $2, updated_at = now() WHERE id = $1`, [tpl.id, outQty]);
      finished = true;
    } else if (tpl.status === 'Chờ' && weights.length) {
      await client.query(`UPDATE production_tasks SET status = 'Đang sản xuất', updated_at = now() WHERE id = $1`, [tpl.id]);
    }
    const result = await recomputeOrder(client, poId);
    await client.query('COMMIT');
    res.json({ message: weights.length ? `Đã ghi ${weights.length} cuộn` : 'Đã kết thúc việc', rolls: created, finished, ...result });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {}); console.error(err); if (stockErrorResponse(res, err)) return; if (gateErrorResponse(res, err)) return;
    res.status(400).json({ message: clientMessage(err, 'Lỗi khi ghi cuộn') });
  } finally { client.release(); }
};

// GET /api/production-orders/:id/record-rolls?task_code= — các cuộn đã ghi từ 1 dòng việc (mới nhất trước)
exports.listRecordedRolls = async (req, res) => {
  const { rows } = await db.query(
    `SELECT task_code, roll_code, actual_qty::numeric AS qty, status, updated_at, created_at
       FROM production_tasks
      WHERE production_order_id = $1 AND note = $2
      ORDER BY seq DESC`, [req.params.id, ROLL_NOTE_PREFIX + String(req.query.task_code || '')]);
  res.json({ data: rows });
};
