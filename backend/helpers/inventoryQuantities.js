import { hasVerifiedObservation } from './inventoryResults.js';
import { checkGroupedLedgerLinks } from './inventoryProductGroups.js';

export function quantityError(statusCode, message) {
  return Object.assign(new Error(message), { statusCode });
}

// Both the read response and the close/confirmation checks use the report snapshot.
// The catalog can change independently after a report has been opened.
export function quantityEvidence(report) {
  return {
    items: new Map((report.items || []).map(item => [item.equipmentCode, item])),
    extras: new Map((report.extras || []).map(extra => [String(extra._id), extra])),
    groupedCodes: new Map((report.productCounts || []).flatMap(count => count.equipmentCodes.map(code => [code, count]))),
  };
}

export function quantityProgress(line, evidence) {
  if (line.mode === 'bulk') {
    const counted = Number.isSafeInteger(line.countedQuantity) && line.countedQuantity >= 0;
    return { actualQuantity: counted ? line.countedQuantity : null, ready: counted };
  }
  let verified = 0, found = 0;
  const units = new Set();
  function recordUnit(unit) {
    if (unit?.trim()) units.add(unit.normalize('NFC').trim().replace(/\s+/gu, ' ').toLocaleLowerCase('vi'));
  }
  recordUnit(line.unit);
  const groups = new Set();
  const codes = new Set(line.equipmentCodes);
  for (const code of line.equipmentCodes) {
    const group = evidence.groupedCodes.get(code);
    if (group) {
      if (!groups.has(group.key)) {
        groups.add(group.key);
        if (group.equipmentCodes.every(member => codes.has(member))) {
          verified += group.equipmentCodes.length;
          found += group.actualQuantity;
          recordUnit(group.unit);
        }
      }
      continue;
    }
    const item = evidence.items.get(code);
    if (!item || !hasVerifiedObservation(item)) continue;
    verified++;
    if (item.presence === 'found') found++;
  }
  for (const id of line.extraIds) {
    const extra = evidence.extras.get(String(id));
    if (!extra?.checkedAt || !extra.checkedBy) continue;
    verified++;
    found += extra.actualQuantity ?? 1;
    recordUnit(extra.unit);
  }
  if (units.size > 1) return { actualQuantity: null, ready: false, unitConflict: true };
  if (!Number.isSafeInteger(found)) return { actualQuantity: null, ready: false };
  return {
    actualQuantity: verified > 0 ? found : null,
    ready: verified > 0 && verified === line.equipmentCodes.length + line.extraIds.length,
  };
}

export function quantityLineViews(report) {
  if (!report.quantityLines?.length) return [];
  const evidence = quantityEvidence(report);
  return report.quantityLines.map(line => {
    const { actualQuantity, ready, unitConflict } = quantityProgress(line, evidence);
    const confirmed = line.confirmed === true && ready;
    const difference = confirmed && line.bookQuantity != null ? actualQuantity - line.bookQuantity : null;
    return { ...line, bookQuantity: line.bookQuantity ?? null, actualQuantity, countReady: ready, confirmed,
      ...(unitConflict && { unitConflict: true }),
      surplus: difference === null ? null : Math.max(0, difference),
      shortage: difference === null ? null : Math.max(0, -difference) };
  });
}

export function quantityCountReceipt(line) {
  const details = [line.confirmed ? 'đã xác nhận' : 'chưa xác nhận'];
  if (line.inspectorName) details.push('người kiểm kê: ' + line.inspectorName);
  if (line.checkedBy) {
    details.push('người ghi: ' + [line.checkedByName, line.checkedBy, line.checkedById].filter(Boolean).join(' / '));
  }
  if (line.checkedAt) details.push(new Date(line.checkedAt).toISOString());
  if (line.note) details.push('ghi chú: ' + line.note);
  return details.join(', ');
}

export function validateLedger(report, changed) {
  const evidence = quantityEvidence(report);
  const changedIds = new Set(changed.map(line => String(line._id)));
  const references = new Set(), codes = new Set(), extraIds = new Set();
  for (const line of report.quantityLines) {
    const reference = line.reference.normalize('NFC').toLocaleLowerCase('vi');
    if (references.has(reference)) throw quantityError(409, `Trùng tham chiếu dòng sổ: ${line.reference}.`);
    references.add(reference);
    const linked = line.equipmentCodes.length + line.extraIds.length;
    if (line.mode === 'bulk' && linked) throw quantityError(400, 'Dòng đếm theo lô không được liên kết thêm mã tài sản.');
    if (report.creationScope === 'selection' && (line.mode !== 'coded' || (!linked && changedIds.has(String(line._id))))) {
      throw quantityError(400, 'Biên bản chọn tài sản chỉ đối chiếu theo các mã thuộc phạm vi đã chọn.');
    }
    for (const code of line.equipmentCodes) {
      if (!evidence.items.has(code)) throw quantityError(400, `Mã ${code} không thuộc biên bản này.`);
      if (codes.has(code)) throw quantityError(409, `Mã ${code} đã được liên kết với dòng sổ.`);
      codes.add(code);
    }
    for (const rawId of line.extraIds) {
      const id = String(rawId);
      if (!evidence.extras.has(id)) throw quantityError(400, 'Tài sản ngoài sổ không thuộc biên bản này.');
      if (extraIds.has(id)) throw quantityError(409, 'Một tài sản ngoài sổ chỉ được liên kết một lần.');
      extraIds.add(id);
    }
  }
  checkGroupedLedgerLinks(report);
}

// Update the linked line in the same CAS and transaction as the changed observation.
export function reopenLinkedQuantity(update, lines, link, key, remove = false) {
  const index = (lines || []).findIndex(line => line[link].some(value => String(value) === key));
  if (index < 0) return '';
  const line = lines[index];
  const path = `quantityLines.${index}`;
  (update.$set ??= {})[path + '.confirmed'] = false;
  if (remove) (update.$pull ??= {})[path + '.' + link] = key;
  // The next computed quantity reflects a different observation. Its prior
  // signatory and remarks belong to the recorded audit event.
  for (const field of ['checkedAt', 'checkedBy', 'checkedById', 'checkedByName', 'inspectorName', 'note']) {
    if (line[field] != null) (update.$unset ??= {})[path + '.' + field] = 1;
  }
  return ` Cập nhật căn cứ dòng ${line.reference} (${line._id}); trạng thái trước khi sửa: ${quantityCountReceipt(line)}.`;
}
