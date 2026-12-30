import { useState, useEffect, useRef, useCallback } from "react";
import { editLock } from "./mesApi.js";
import { toast } from "./ui.js";

/* Khóa sửa dùng chung: mỗi bản ghi chỉ một người sửa (docs/specs/khoa-sua-dung-chung.md).
   base = đường gốc của bản ghi trên máy chủ, vd "/sales-orders/<id>"; để trống khi tạo mới (không cần khóa). */
const PING_MS = 30000;
const ACTIVITY = ["keydown", "pointerdown", "wheel"];

/** Giữ khóa sửa trong lúc chạy fn (vd lưu phần con cho bản ghi vừa tạo), xong nhả ngay. */
export async function withEditLock(base, fn) {
  const { token } = await editLock.acquire(base);
  try { return await fn(); } finally { await editLock.release(base, token); }
}

/**
 *  held: đang giữ quyền sửa · other: { user_name, since, same_user, noun } người khác đang giữ · lost: câu báo vừa mất quyền sửa.
 *  acquire() → null (không vào được, đã báo) hoặc { changed }: bản ghi đã bị đổi kể từ lần giữ khóa trước.
 */
export function useEditLock(base) {
  const [held, setHeld] = useState(false);
  const [other, setOther] = useState(null);
  const [lost, setLost] = useState("");
  const token = useRef(null);
  const stamp = useRef(null);
  const active = useRef(false);
  const alive = useRef(true);
  const pending = useRef(null); // đang xin khóa: bấm nhanh 2 lần dùng chung một lần xin

  const refresh = useCallback(async () => {
    if (!base || token.current) return;
    try { const l = await editLock.status(base); if (!token.current && alive.current) setOther(l); } catch { /* mất mạng: lần sau hỏi lại */ }
  }, [base]);

  const acquire = useCallback(() => {
    pending.current ||= (async () => { try {
      const r = await editLock.acquire(base, stamp.current || undefined);
      if (!alive.current) { editLock.release(base, r.token); return null; } // đã rời màn trong lúc chờ
      token.current = r.token; stamp.current = r.stamp; active.current = false;
      setHeld(true); setOther(null); setLost("");
      return { changed: r.changed };
    } catch (e) { toast.error(e.message, { duration: 6000 }); refresh(); return null; }
    finally { pending.current = null; } })();
    return pending.current;
  }, [base, refresh]);

  const release = useCallback(() => {
    const t = token.current;
    token.current = null; stamp.current = null;
    setHeld(false); setLost("");
    return t ? editLock.release(base, t) : Promise.resolve();
  }, [base]);

  // Đang giữ khóa: báo tín hiệu đều đặn, kèm việc có thao tác hay không
  useEffect(() => {
    if (!held) return undefined;
    const mark = () => { active.current = true; };
    ACTIVITY.forEach((e) => document.addEventListener(e, mark, { capture: true, passive: true }));
    const ping = async () => {
      const t = token.current, was = active.current;
      if (!t) return;
      active.current = false;
      try { await editLock.ping(base, was); }
      catch (e) {
        if (e.status !== 409) { active.current = active.current || was; return; } // mất mạng: thử lại lần sau
        if (token.current !== t) return;
        token.current = null; setHeld(false); editLock.release(base, t);
        setLost(/^Bạn chưa vào/.test(e.message) ? "Bạn đã hết quyền sửa (lâu không thao tác, mất mạng hoặc Admin đã mở khóa)." : e.message);
      }
    };
    const timer = setInterval(ping, PING_MS);
    return () => { clearInterval(timer); ACTIVITY.forEach((e) => document.removeEventListener(e, mark, { capture: true })); };
  }, [held, base]);

  // Đang xem: cập nhật "ai đang sửa"
  useEffect(() => {
    if (!base || held) return undefined;
    refresh();
    const timer = setInterval(refresh, PING_MS);
    window.addEventListener("focus", refresh);
    return () => { clearInterval(timer); window.removeEventListener("focus", refresh); };
  }, [base, held, refresh]);

  // Rời màn / đóng trang → nhả khóa
  useEffect(() => {
    alive.current = true;
    const drop = () => { const t = token.current; if (t) { token.current = null; editLock.release(base, t); } };
    const onHide = () => { if (token.current) { drop(); setHeld(false); setLost("Trang vừa được mở lại nên quyền sửa đã được nhả."); } };
    window.addEventListener("pagehide", onHide);
    return () => { // đổi sang bản ghi khác hoặc rời màn: về trạng thái ban đầu
      window.removeEventListener("pagehide", onHide); alive.current = false; drop();
      stamp.current = null; setHeld(false); setOther(null); setLost("");
    };
  }, [base]);

  return { base, held, other, lost, acquire, release, refresh };
}

/**
 * Chế độ Xem / Sửa có khóa cho màn chi tiết. load(): tải lại bản ghi, trả false nếu lỗi.
 *  start() vào Sửa: giữ khóa → tải bản mới nhất → mới cho sửa · resume() "Sửa tiếp" sau khi mất quyền
 *  stop() thoát Sửa (Hủy / vừa lưu xong): nhả khóa, tải lại · canSave: còn quyền lưu · base trống = tạo mới, sửa ngay.
 */
export function useEditMode(base, load) {
  const lock = useEditLock(base);
  const [on, setOn] = useState(false);
  const [entering, setEntering] = useState(false);
  useEffect(() => () => setOn(false), [base]); // đổi sang bản ghi khác: về chế độ xem
  const start = async () => {
    setEntering(true);
    try {
      if (!(await lock.acquire())) return;
      if ((await load()) === false) lock.release(); else setOn(true);
    } finally { setEntering(false); }
  };
  const resume = async () => {
    const r = await lock.acquire();
    if (r?.changed) { await load(); toast("Dữ liệu đã được người khác sửa — đã tải bản mới, hãy sửa lại phần chưa lưu.", { icon: "⚠️", duration: 8000 }); }
  };
  const stop = () => { setOn(false); lock.release(); return load(); };
  return { editing: !base || on, entering, lock, start, resume, stop, canSave: !base || lock.held };
}
