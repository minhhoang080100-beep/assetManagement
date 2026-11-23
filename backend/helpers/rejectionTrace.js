export function recordRejectionTrace(document, {
  reason,
  rejectedBy,
  rejectedDate = new Date(),
}) {
  const normalizedReason = String(reason || '').trim();
  const normalizedActor = String(rejectedBy || '').trim();
  const timestamp = new Date(rejectedDate);
  if (!document || !normalizedReason || !normalizedActor || Number.isNaN(timestamp.getTime())) {
    throw new Error('Dấu vết từ chối không hợp lệ.');
  }
  const trace = {
    reason: normalizedReason,
    rejectedBy: normalizedActor,
    rejectedDate: timestamp,
  };
  document.rejectionReason = trace.reason;
  document.rejectedBy = trace.rejectedBy;
  document.rejectedDate = trace.rejectedDate;
  document.rejectionHistory ||= [];
  document.rejectionHistory.push(trace);
  document.approvedBy = undefined;
  document.approvedDate = undefined;
  return trace;
}

export function clearCurrentRejection(document) {
  if (!document) return;
  document.rejectionReason = undefined;
  document.rejectedBy = undefined;
  document.rejectedDate = undefined;
}
