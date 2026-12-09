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
  if (item.presence === 'found' && item.observedLocation?.trim()
    && ['tag', 'evidence', 'reconciled'].includes(item.identificationMethod) && item.identityEvidence?.trim()) return true;
  return item.presence === 'found' && ['Tốt', 'Đang sửa chữa', 'Kém phẩm chất'].includes(item.actualStatus)
    && Number.isFinite(item.condition) && item.condition >= 0 && item.condition <= 100
    && ['Không', 'Sửa chữa', 'Thanh lý'].includes(item.recommendation);
}

// Product-level counts can be signed off without a physical inspector's name.
// They also supersede any individual observations for the covered codes.
export function missingInventoryInspectors(report, { includeProductCounts = false } = {}) {
  const gaps = [];
  const add = (kind, row, key, label, path) => {
    if (typeof row.inspectorName !== 'string' || !row.inspectorName.trim()) {
      gaps.push({ kind, key: String(key), label, path });
    }
  };
  const items = report.items || [];
  const recounted = new Set((report.productCounts || []).flatMap(count => count.equipmentCodes));
  for (const [i, item] of items.entries()) {
    if (!item.identificationMethod && !recounted.has(item.equipmentCode) && hasVerifiedObservation(item)) add('item', item, item.equipmentCode, `Mã ${item.equipmentCode} · ${item.equipmentName}`, `items.${i}.inspectorName`);
  }
  for (const [i, extra] of (report.extras || []).entries()) {
    if (!report.fieldObservations?.some(entry => entry.status === 'extra' && String(entry.extraId) === String(extra._id))) {
      add('extra', extra, extra._id, `Ngoài sổ · ${[extra.equipmentCode, extra.equipmentName].filter(Boolean).join(' · ')}`, `extras.${i}.inspectorName`);
    }
  }
  if (includeProductCounts && report.productCounts?.length) {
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

export const inventorySnapshotFields = 'code legacyCode importedCode name specs department status condition updatedAt assetProfile.typeCode assetProfile.values.serial';

export function inventorySnapshotItem(asset) {
  const type = asset.assetProfile?.typeCode || (asset.legacyCode || asset.code).match(/-([^-\.]+)\.\d{2,4}-/u)?.[1];
  const computer = type === 'MT' || ((!type || type === 'TB')
    && /^(?:máy (?:vi )?tính|laptop|desktop|pc)(?:\s|$)/iu.test(asset.name.normalize('NFC').trim()));
  return {
    equipmentCode: asset.code, ...(asset.importedCode && { importedCode: asset.importedCode }), ...(asset.legacyCode && { legacyCode: asset.legacyCode }),
    equipmentName: asset.name, department: asset.department, ...inventoryBookValues(asset),
    ...(asset.specs && { specs: asset.specs }), ...(asset.assetProfile?.values?.serial && { serial: asset.assetProfile.values.serial }),
    countPolicy: computer ? 'individual' : 'group', presence: 'unchecked',
  };
}
