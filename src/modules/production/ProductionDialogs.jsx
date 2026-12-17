// P2-13: tách từ Production.jsx (chuyển nguyên khối, không đổi logic).
import { useState, useEffect } from "react";
import { createPortal } from "react-dom";
import { production } from "../../mesApi.js";
import { inputCls, fmt, toast } from "../../ui.js";
import { DialogBehavior, confirmClose } from "../../components.jsx";
import { RotateCcw } from "lucide-react";

// Trả NVL thừa về kho: liệt kê từng phần đã xuất (NVL · lô · vị trí), không trả vượt phần còn lại
// progress: materials_progress của lệnh mới (spec 10.13: tổng trả mỗi NVL ≤ Còn lại); lệnh cũ = null.
export function MaterialReturnDialog({ orderId, progress, onClose, onSaved }) {
  const [data, setData] = useState(null);
  const [qty, setQty] = useState({});
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => { production.materialReturns(orderId).then(setData).catch((e) => { toast.error(e.message); onClose(); }); }, [orderId]); // eslint-disable-line react-hooks/exhaustive-deps
  const left = (l) => Number(l.issued_qty) - Number(l.returned_qty);
  const lines = (data?.lines || []).filter((l) => left(l) > 1e-6);
  const dirty = Object.values(qty).some(Boolean);
  const canOf = (pid) => { const p = Array.isArray(progress) ? progress.find((x) => x.product_id === pid) : null; return p && p.remaining != null ? Number(p.remaining) : null; };
  const submit = async () => {
    const items = lines.filter((l) => Number(qty[l.trx_id]) > 0).map((l) => ({ trx_id: l.trx_id, quantity: Number(qty[l.trx_id]) }));
    if (!items.length) return toast.error("Nhập số lượng trả cho ít nhất 1 dòng.");
    setBusy(true);
    try { const r = await production.createMaterialReturn(orderId, { note, items }); toast.success(r.message); onSaved(); }
    catch (e) { toast.error(e.message); }
    finally { setBusy(false); }
  };
  // Portal: màn chi tiết bọc form bằng <fieldset disabled> khi đang xem — hộp thoại phải nằm ngoài vùng đó
  return createPortal(
    <div className="fixed inset-0 bg-slate-900/50 flex items-center justify-center p-4 z-50">
      <div className="bg-white rounded-xl shadow-xl w-full max-w-3xl max-h-[90vh] flex flex-col">
        <DialogBehavior onClose={onClose} dirty={dirty} locked={busy} />
        <div className="px-5 py-4 border-b border-slate-100"><h3 className="font-semibold text-slate-800">Trả NVL về kho</h3></div>
        <div className="p-5 overflow-auto space-y-4">
          {!data ? <p className="text-sm text-slate-400">Đang tải…</p> : lines.length === 0 ? <p className="text-sm text-slate-400">Không còn NVL đã xuất để trả.</p> : (
            <table className="w-full text-sm">
              <thead><tr className="text-left text-xs text-slate-500 border-b border-slate-200">
                <th className="py-2 pr-3">NVL</th><th className="py-2 pr-3">Phiếu · Lô</th><th className="py-2 pr-3">Vị trí</th><th className="py-2 pr-3 text-right">Còn trả được</th><th className="py-2 w-28">SL trả</th>
              </tr></thead>
              <tbody>{lines.map((l) => (
                <tr key={l.trx_id} className="border-b border-slate-100 last:border-0">
                  <td className="py-2 pr-3">{l.product_name}</td>
                  <td className="py-2 pr-3 text-slate-500">{l.slip_code}{l.lot_code ? ` · ${l.lot_code}` : ""}</td>
                  <td className="py-2 pr-3 text-slate-500">{l.location_name || "—"}</td>
                  <td className="py-2 pr-3 text-right">{fmt(left(l))} {l.unit || ""}{canOf(l.product_id) != null && <div className="text-xs text-amber-600">Còn lại theo tiêu hao: {fmt(canOf(l.product_id))}</div>}</td>
                  <td className="py-2"><input type="number" min="0" max={canOf(l.product_id) != null ? Math.min(left(l), canOf(l.product_id)) : left(l)} step="any" aria-label={`Số lượng trả ${l.product_name}`} className={inputCls} value={qty[l.trx_id] ?? ""} onChange={(e) => setQty((q) => ({ ...q, [l.trx_id]: e.target.value }))} /></td>
                </tr>))}</tbody>
            </table>)}
          {lines.length > 0 && <input className={inputCls} placeholder="Ghi chú" aria-label="Ghi chú" value={note} onChange={(e) => setNote(e.target.value)} />}
          {data?.returns?.length > 0 && <p className="text-xs text-slate-500">Đã trả: {data.returns.map((r) => `${r.return_code} (${fmt(r.total_qty)})`).join(", ")}</p>}
        </div>
        <div className="px-5 py-4 border-t border-slate-100 flex justify-end gap-2">
          <button type="button" onClick={(e) => confirmClose(e, onClose)} disabled={busy} className="btn-ghost">Đóng</button>
          {lines.length > 0 && <button type="button" onClick={submit} disabled={busy} className="btn-primary disabled:opacity-60"><RotateCcw size={16} /> {busy ? "Đang lưu…" : "Trả về kho"}</button>}
        </div>
      </div>
    </div>,
    document.body
  );
}

// Hộp thoại danh sách NVL dùng chung: thiếu tồn khi Yêu cầu NVL, NVL còn lại khi Kết thúc lệnh.
// cols: [{ label, render(row), num }]; rows rỗng → không vẽ bảng. children: nút ở chân hộp thoại.
export function MaterialListDialog({ title, message, note, cols, rows, onClose, locked, children }) {
  return createPortal(
    <div className="fixed inset-0 bg-slate-900/50 flex items-center justify-center p-4 z-50">
      <div className="bg-white rounded-xl shadow-xl w-full max-w-2xl max-h-[90vh] flex flex-col">
        <DialogBehavior onClose={onClose} locked={locked} />
        <div className="px-5 py-4 border-b border-slate-100"><h3 className="font-semibold text-slate-800">{title}</h3></div>
        <div className="p-5 overflow-auto space-y-3 text-sm text-slate-700">
          {message && <p className="whitespace-pre-line">{message}</p>}
          {rows?.length > 0 && (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead><tr className="text-left text-xs text-slate-500 border-b border-slate-200">
                  {cols.map((c) => <th key={c.label} className={`py-2 pr-3${c.num ? " text-right" : ""}`}>{c.label}</th>)}
                </tr></thead>
                <tbody>{rows.map((r, i) => (
                  <tr key={i} className="border-b border-slate-100 last:border-0">
                    {cols.map((c) => <td key={c.label} className={`py-2 pr-3${c.num ? " text-right tabular-nums" : ""}`}>{c.render(r)}</td>)}
                  </tr>))}</tbody>
              </table>
            </div>)}
          {note && <p className="text-slate-500">{note}</p>}
        </div>
        <div className="px-5 py-4 border-t border-slate-100 flex justify-end gap-2 flex-wrap">{children}</div>
      </div>
    </div>,
    document.body
  );
}
