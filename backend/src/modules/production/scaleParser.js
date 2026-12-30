// backend/src/modules/production/scaleParser.js — ĐỌC CHUỖI SỐ TỪ ĐẦU CÂN (cân cuộn Thổi, plan T4).
// Đầu cân DH-CAS / Yaohua xuất nhiều dạng chuỗi tùy cài đặt → cấu hình THEO TRẠM (scale_stations.parser_config),
// không sửa code khi đổi loại cân:
//   { mode: 'STANDARD' | 'REVERSED' | 'CUSTOM_REGEX', regex?, unit?: 'kg' | 'g', decimals? }
//   • STANDARD     : lấy số có dấu đầu tiên trong dòng; cờ ST/US → ổn định / chưa ổn định; đuôi g/kg → đơn vị.
//   • REVERSED     : đầu cân gửi ký tự đảo ngược (vd "=05.4300" là 0034.50) → đảo phần số rồi đọc.
//   • CUSTOM_REGEX : regex có 1 nhóm bắt số.
//   • decimals     : số không có dấu chấm → chia 10^decimals (vd "+003450", decimals 2 → 34.50).
// Không đọc được → { ok: false, error } — KHÔNG đoán số. Gói nhiều dòng → lấy dòng hợp lệ cuối.
const MAX_KG = 100000;

function parseLine(line, cfg) {
  const mode = cfg.mode || 'STANDARD';
  let numStr; let unit = cfg.unit || null; let stable = null;
  if (mode === 'CUSTOM_REGEX') {
    let re;
    try { re = new RegExp(cfg.regex || ''); } catch { return { ok: false, error: 'Regex cấu hình không hợp lệ' }; }
    const m = re.exec(line);
    if (!m || m[1] === undefined) return { ok: false, error: 'Không khớp regex cấu hình' };
    numStr = m[1];
  } else if (mode === 'REVERSED') {
    const digits = line.replace(/[^0-9.\-]/g, '');
    if (!digits) return { ok: false, error: 'Không có số' };
    numStr = digits.split('').reverse().join('');
  } else {
    if (/\bST\b/.test(line)) stable = true;
    else if (/\bUS\b/.test(line)) stable = false;
    const m = /([-+]?)\s*(\d+(?:\.\d+)?)\s*(kg|g)?/i.exec(line);
    if (!m) return { ok: false, error: 'Không có số' };
    numStr = `${m[1] === '-' ? '-' : ''}${m[2]}`;
    if (m[3]) unit = m[3].toLowerCase();
  }
  if (!/^[-+]?\d+(\.\d+)?$/.test(numStr)) return { ok: false, error: `Số không hợp lệ: ${numStr}` };
  let v = Number(numStr);
  if (!numStr.includes('.') && Number(cfg.decimals) > 0) v /= 10 ** Number(cfg.decimals);
  if (unit === 'g') v /= 1000;
  v = Math.round(v * 1000) / 1000;
  if (!Number.isFinite(v) || Math.abs(v) > MAX_KG) return { ok: false, error: `Số vô lý: ${v}` };
  return { ok: true, weight_kg: v, stable };
}

/** Đọc một gói từ cân. raw: chuỗi; config: parser_config của trạm. Trả { ok, weight_kg, stable } hoặc { ok:false, error }. */
function parseFrame(raw, config = {}) {
  if (typeof raw !== 'string') return { ok: false, error: 'Gói rỗng' };
  const lines = raw.replace(/[\x00-\x09\x0b\x0c\x0e-\x1f\x7f]/g, ' ').split(/\r?\n|\r/).map((l) => l.trim()).filter(Boolean);
  if (!lines.length) return { ok: false, error: 'Gói rỗng' };
  let last = { ok: false, error: 'Không đọc được số' };
  for (const l of lines) { const r = parseLine(l, config || {}); if (r.ok) last = r; else if (!last.ok) last = r; }
  return last;
}

module.exports = { parseFrame };
