/**
 * Helper xử lý Phạm vi dữ liệu (Data Scope / Row-Level Security).
 * Trả về chuỗi điều kiện SQL WHERE dùng THAM SỐ ($n), an toàn theo luật 4.
 *
 * S1-20 (Q1 chốt 2026-12-05): trước đây hàm này tự nhân đôi dấu nháy rồi GHÉP giá trị vào chuỗi
 * SQL — tự viết lại việc của driver pg, và 9 câu truy vấn nhúng chuỗi từ MỘT hàm nên sai một lần
 * là sai cả 9 chỗ. Nay giá trị đi qua tham số.
 *
 * CÁCH GỌI: truyền mảng `params` của chính câu truy vấn; hàm tự push giá trị và trả $n đúng vị
 * trí. KHÔNG bắt chỗ gọi tự tính offset — tính offset bằng tay là đúng loại lỗi đã mắc ở D7 (lệch
 * một bậc, số đếm vẫn đúng nên trông như chạy được, nhưng mọi cột trả về null).
 *
 *   const params = [x, y];                       // câu truy vấn đã dùng $1, $2
 *   const cond = getDataScope(req, 'production', 'view', { factoryCol: 'po.assigned_team', params });
 *   // cond === 'po.assigned_team = $3', params === [x, y, 'Nhà máy A']
 *
 * Không truyền `params` thì hàm vẫn chạy ở các nhánh không cần giá trị (1=1 / 1=0); nhánh cần giá
 * trị sẽ NÉM LỖI ngay thay vì lặng lẽ sinh SQL sai.
 *
 * QUYẾT ĐỊNH Q1 (2026-12-05) — CHƯA CẤU HÌNH THÌ CHO QUA, KHÔNG CHẶN:
 *   • chọn FACTORY / WAREHOUSE mà bỏ trống giá trị → 1=1 (thấy hết)
 *   • CUSTOM (chưa làm) → 1=1 (thấy hết)
 *   Lộ trình S1-20 bản cũ ghi "mặc định chặn (1=0)" — chủ dự án chốt NGƯỢC LẠI. Đừng siết lại khi
 *   chưa hỏi. Chốt chặn còn lại là QUYỀN XEM: không có quyền thì vẫn 1=0.
 */

/**
 * Lấy điều kiện SQL chặn phạm vi dữ liệu.
 * @param {Object} req - Request object (phải có req.user.permissions)
 * @param {string} moduleKey - Tên module trong RBAC (vd: 'production', 'inv_inbound')
 * @param {string} action - Tên hành động (vd: 'view', 'create')
 * @param {Object} config - { factoryCol, warehouseCol, params }
 * @returns {string} - Điều kiện SQL: '1=1', '1=0', hoặc 'cột = $n'
 */
exports.getDataScope = (req, moduleKey, action = 'view', config = {}) => {
  const { factoryCol = 'assigned_team', warehouseCol = 'w.name', params } = config;

  /** Đưa giá trị vào tham số của câu truy vấn, trả về 'cột = $n'. */
  const bind = (col, val) => {
    if (!Array.isArray(params)) {
      throw new Error(`[dataScope] module "${moduleKey}" có phạm vi theo giá trị nên BẮT BUỘC truyền config.params (mảng tham số của câu truy vấn).`);
    }
    params.push(val);
    return `${col} = $${params.length}`;
  };

  /**
   * S1-21 (chủ dự án chốt 2026-12-05): phạm vi theo NHÀ MÁY còn cho qua cả bản ghi CHƯA GÁN nhà
   * máy — để lệnh mới tạo không "mất tích" khỏi mọi màn, xưởng vẫn thấy để làm.
   * NULLIF(col, '') vì dữ liệu cũ có thể lưu chuỗi RỖNG thay vì NULL — rỗng cũng là chưa gán.
   * Rủi ro chủ dự án đã biết: lệnh để trống nhà máy thành kẽ hở ai có phạm vi cũng xem được.
   * CHỈ áp cho nhà máy. Phạm vi theo KHO giữ nguyên `= $n` vì chưa được chốt (xem ghi chú dưới).
   */
  const bindOrUnset = (col, val) => `(${bind(col, val)} OR NULLIF(${col}, '') IS NULL)`;

  if (!req.user) return '1=0';
  if (req.user.is_admin) return '1=1';

  const modPerms = req.user.permissions?.[moduleKey];
  if (!modPerms) return '1=0';

  const pval = modPerms[action];
  if (!pval) return '1=0';

  // Tương thích ngược: dữ liệu boolean cũ -> toàn quyền
  if (pval === 'ALLOW' || pval === true) return '1=1';

  // Cấu trúc mới
  if (typeof pval === 'object' && pval.status === 'ALLOW') {
    const scope = pval.scope;

    if (!scope || scope === 'ALL') return '1=1';

    if (scope === 'FACTORY') {
      const val = pval.scopeValue;
      if (!val) return '1=1';           // Q1: chưa cấu hình thì CHO QUA
      return bindOrUnset(factoryCol, val);   // S1-21: lệnh CHƯA GÁN nhà máy cũng thấy
    }

    if (scope === 'WAREHOUSE') {
      const val = pval.scopeValue;
      if (!val) return '1=1';           // Q1: chưa cấu hình thì CHO QUA
      // ĐÃ CHỐT 2026-12-08 (D13): KHÔNG thêm nhánh "chưa gán" cho kho — khác với nhà máy (S1-21).
      // Dòng tồn chưa có vị trí (location_id NULL → w.name NULL) là DỮ LIỆU CŨ mà chủ dự án sẽ bỏ
      // đi, nên không cần xử lý: cứ để chúng bị ẩn khỏi người có phạm vi kho. Chốt chặn M14
      // (inventoryController) đã không cho tạo dòng mới nào thiếu vị trí nữa.
      // Đừng "làm cho nhất quán với nhà máy" — đã hỏi và chủ dự án quyết là không cần.
      return bind(warehouseCol, val);
    }

    // CUSTOM Rule Builder (chưa có DB struct). Q1: cho qua, không chặn.
    if (scope === 'CUSTOM') {
      console.warn(`[dataScope] CUSTOM scope chưa được implement cho module "${moduleKey}". Theo Q1: cho qua (1=1).`);
      return '1=1';
    }
  }

  return '1=0'; // scope lạ / trạng thái khác ALLOW → chặn
};
