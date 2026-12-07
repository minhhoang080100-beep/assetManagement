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
// Only the observation used for the quantity needs a signatory. A new product
// count supersedes individual results for those codes without rewriting them.
export function missingInventoryInspectors(report) {
  const gaps = [];
  const add = (kind, row, key, label, path) => {
    if (typeof row.inspectorName !== 'string' || !row.inspectorName.trim()) {
      gaps.push({ kind, key: String(key), label, path });
    }
  };
  const items = report.items || [];
  const recounted = new Set((report.productCounts || []).flatMap(count => count.equipmentCodes));
  for (const [i, item] of items.entries()) {
    if (!recounted.has(item.equipmentCode) && hasVerifiedObservation(item)) add('item', item, item.equipmentCode, `Mã ${item.equipmentCode} · ${item.equipmentName}`, `items.${i}.inspectorName`);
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
