import React, { useState, useEffect, useCallback } from "react";
import { Modal } from "./components.jsx";
import EditLockBar from "./EditLockBar.jsx";
import { useEditLock } from "./useEditLock.js";
import { toast } from "./ui.js";

/* Hộp thoại nhỏ "mở ra là sửa": giữ khóa → tải bản MỚI NHẤT → mới mở form. Đóng hộp = nhả khóa.
   base trống = tạo mới, mở form ngay. fetchFresh() trả bản ghi mới nhất; children(record, bar): bar = dải báo mất quyền sửa. */
export default function LockedEdit({ base, title, fetchFresh, onClose, children }) {
  const lock = useEditLock(base);
  const { acquire, release } = lock;
  const [rec, setRec] = useState(null);
  const [ver, setVer] = useState(0); // tải lại bản mới → vẽ lại form từ đầu
  const [busy, setBusy] = useState(!!base);
  const [slow, setSlow] = useState(false); // chỉ hiện hộp chờ khi mạng chậm (tránh nháy màn hình)
  useEffect(() => { const t = setTimeout(() => setSlow(true), 500); return () => clearTimeout(t); }, []);

  const load = useCallback(async () => {
    try {
      const r = await fetchFresh();
      if (!r) throw new Error("Không tìm thấy dữ liệu, có thể đã bị xóa.");
      setRec(r); setVer((v) => v + 1);
      return true;
    } catch (e) { toast.error(e.message); return false; }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const enter = useCallback(async () => {
    setBusy(true);
    try { if ((await acquire()) && !(await load())) release(); } finally { setBusy(false); }
  }, [acquire, release, load]);
  useEffect(() => { if (base) enter(); }, [base, enter]);

  const resume = async () => {
    const r = await acquire();
    if (r?.changed && (await load())) toast("Dữ liệu đã được người khác sửa — đã tải bản mới, hãy sửa lại phần chưa lưu.", { icon: "⚠️", duration: 8000 });
  };

  if (!base) return children({}, null);
  if (rec) return <React.Fragment key={ver}>{children(rec, lock.lost || lock.other ? <EditLockBar lock={lock} onResume={resume} className="mb-4" /> : null)}</React.Fragment>;
  if (busy && !slow) return null;
  return (
    <Modal title={title} size="sm" onClose={onClose} dirty={false} z="z-[70]"
      footer={<>
        <button type="button" className="btn-ghost" onClick={onClose}>Đóng</button>
        <button type="button" className="btn-primary disabled:opacity-60" disabled={busy || !!lock.other} onClick={enter}>{busy ? "Đang mở…" : "Vào sửa"}</button>
      </>}>
      {busy ? <p className="text-sm text-slate-500">Đang mở…</p>
        : lock.other ? <EditLockBar lock={lock} />
          : <p className="text-sm text-slate-600">Mục này đang trống, bấm Vào sửa để tiếp tục.</p>}
    </Modal>
  );
}
