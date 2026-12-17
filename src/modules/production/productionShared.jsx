// P2-13: tách từ Production.jsx (chuyển nguyên khối, không đổi logic).
import { inputCls } from "../../ui.js";
import { Lock } from "lucide-react";

// Mã cuộn = {mã LSX}_{công đoạn}_{số thứ tự} → ô hẹp chỉ hiện đuôi phân biệt "…_1_001" (mã lạ thì giữ nguyên)
export const rollTail = (code) => { const m = /_\d+_\d+$/.exec(code || ""); return m && m.index > 0 ? "…" + m[0] : code; };

export const STATUSES = ["Chờ duyệt", "Đã lên kế hoạch", "Chờ nguyên vật liệu", "Đang sản xuất", "Hoàn thành", "Đã hủy"];

// Ô CHỈ HIỂN THỊ (khóa) — thông tin LSX kế thừa từ đơn hàng, không sửa ở LSX
export const ReadOnly = ({ children }) => (
  <div className={inputCls + " bg-slate-50 text-slate-700 flex items-center gap-2 cursor-default"}>
    <Lock size={13} className="text-slate-400 shrink-0" />
    <span className="truncate">{children}</span>
  </div>
);

export const Field = ({ label, required, children }) => (
  <div>
    <label className="block text-sm font-medium text-slate-600 mb-1.5">
      {label} {required && <span className="text-rose-500">*</span>}
    </label>
    {children}
  </div>
);
