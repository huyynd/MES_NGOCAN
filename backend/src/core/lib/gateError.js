// Lỗi chặn nghiệp vụ dùng chung (cổng NVL, chốt theo công đoạn, khóa sửa lệnh): ném trong transaction, controller trả đúng mã + câu báo.
class GateError extends Error {
  constructor(message) { super(message); this.name = 'GateError'; this.status = 400; }
}

/** Gọi trong catch của controller (sau ROLLBACK): GateError → trả mã + câu báo, trả true. */
function gateErrorResponse(res, err) {
  if (!(err instanceof GateError)) return false;
  res.status(err.status).json({ message: err.message });
  return true;
}

module.exports = { GateError, gateErrorResponse };
