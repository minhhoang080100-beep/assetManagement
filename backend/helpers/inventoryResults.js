export function inventoryRevisionFilter(expectedRevision) {
  if (!Number.isInteger(expectedRevision) || expectedRevision < 0) {
    throw new Error('Phiên bản biên bản kiểm kê không hợp lệ.');
  }
  return expectedRevision === 0
    ? { $or: [{ revision: 0 }, { revision: { $exists: false } }] }
    : { revision: expectedRevision };
}

export function hasVerifiedObservation(item) {
  if (!item.checkedBy || !item.checkedAt) return false;
  if (item.presence === 'missing') return Boolean(item.note?.trim());
  return item.presence === 'found' && ['Tốt', 'Đang sửa chữa', 'Kém phẩm chất'].includes(item.actualStatus)
    && Number.isFinite(item.condition) && item.condition >= 0 && item.condition <= 100
    && ['Không', 'Sửa chữa', 'Thanh lý'].includes(item.recommendation);
}

// The person who entered a result can differ from the person who counted it.
// Use only the explicit inspector field, including for codes covered by a group receipt.
export function missingInventoryInspectors(report) {
  const gaps = [];
  const add = (kind, row, key, label, path) => {
    if (typeof row.inspectorName !== 'string' || !row.inspectorName.trim()) {
      gaps.push({ kind, key: String(key), label, path });
    }
  };
  const items = report.items || [];
  for (const [i, item] of items.entries()) {
    if (hasVerifiedObservation(item)) add('item', item, item.equipmentCode, `Mã ${item.equipmentCode} · ${item.equipmentName}`, `items.${i}.inspectorName`);
  }
  for (const [i, extra] of (report.extras || []).entries()) {
    add('extra', extra, extra._id, `Ngoài sổ · ${[extra.equipmentCode, extra.equipmentName].filter(Boolean).join(' · ')}`, `extras.${i}.inspectorName`);
  }
  if (report.productCounts?.length) {
    const names = new Map(items.map(item => [item.equipmentCode, item.equipmentName]));
    for (const [i, count] of report.productCounts.entries()) {
      const firstCode = count.equipmentCodes[0];
      add('group', count, count.key, `Nhóm ${names.get(firstCode) || firstCode} · ${firstCode}`, `productCounts.${i}.inspectorName`);
    }
  }
  for (const [i, line] of (report.quantityLines || []).entries()) {
    if (line.confirmed) add('ledger', line, line._id, `Dòng sổ ${line.reference} · ${line.name}`, `quantityLines.${i}.inspectorName`);
  }
  return gaps;
}

export function inventoryBookValues(asset) {
  return {
    equipmentId: asset._id,
    bookStatus: asset.status,
    ...(asset.condition != null && { bookCondition: asset.condition }),
    ...(asset.updatedAt && { bookUpdatedAt: asset.updatedAt }),
  };
}

// These discrepancies belong in the signed count; none authorizes a write to
// a different, retired, recently updated or workflow-reserved asset.
export function inventoryReconciliationNote(item, asset) {
  if (item.presence === 'missing') return 'Không tìm thấy khi kiểm đếm; cần đối chiếu.';
  if (!asset || !item.equipmentId || String(item.equipmentId) !== String(asset._id)
    || asset.code !== item.equipmentCode || asset.department !== item.department
    || asset.archivedAt || asset.status === 'Thanh lý') {
    return 'Tài sản trong danh mục đã thay đổi hoặc không xác định được; cần đối chiếu.';
  }
  if (asset.workflowReservation?.workflowId) {
    return 'Tài sản đang được giữ cho quy trình khác; giữ nguyên thông tin danh mục.';
  }
  if (asset.status !== item.bookStatus || (asset.condition ?? null) !== (item.bookCondition ?? null)
    || (item.bookUpdatedAt && new Date(asset.updatedAt).getTime() !== new Date(item.bookUpdatedAt).getTime())) {
    return 'Danh mục đã thay đổi sau khi lập biên bản; cần đối chiếu trước khi cập nhật.';
  }
  if ((item.actualStatus === 'Đang sửa chữa') !== (asset.status === 'Đang sửa chữa')) {
    return 'Chênh lệch trạng thái sửa chữa; đối chiếu phiếu sửa chữa trước khi cập nhật danh mục.';
  }
  return '';
}
