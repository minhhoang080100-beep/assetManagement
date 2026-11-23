export function inventoryRevisionFilter(expectedRevision) {
  if (!Number.isInteger(expectedRevision) || expectedRevision < 0) {
    throw new Error('Phiên bản biên bản kiểm kê không hợp lệ.');
  }
  return expectedRevision === 0
    ? { $or: [{ revision: 0 }, { revision: { $exists: false } }] }
    : { revision: expectedRevision };
}

export function assertInventoryResultMatchesEquipment(item, equipment, actualStatus = item?.actualStatus) {
  if (!item || !equipment) {
    throw Object.assign(new Error('Tài sản không còn tồn tại trong danh mục hoạt động.'), { statusCode: 409 });
  }
  if (String(item.equipmentCode) !== String(equipment.code)
    || String(item.department || '') !== String(equipment.department || '')) {
    throw Object.assign(new Error(`Tài sản ${item.equipmentCode} đã thay đổi mã hoặc đơn vị; vui lòng tải lại.`), { statusCode: 409 });
  }
  if (equipment.archivedAt || equipment.status === 'Thanh lý') {
    throw Object.assign(new Error(`Tài sản ${item.equipmentCode} đã được lưu trữ hoặc thanh lý.`), { statusCode: 409 });
  }
  if (actualStatus === 'Thanh lý') {
    throw Object.assign(new Error('Kiểm kê chỉ được đề xuất thanh lý; trạng thái Thanh lý phải qua hồ sơ phê duyệt riêng.'), { statusCode: 400 });
  }
  if (actualStatus === 'Đang sửa chữa' && equipment.status !== 'Đang sửa chữa') {
    throw Object.assign(new Error(`Tài sản ${item.equipmentCode} chỉ được chuyển sang Đang sửa chữa qua phiếu sửa chữa.`), { statusCode: 400 });
  }
  if (equipment.status === 'Đang sửa chữa' && actualStatus !== 'Đang sửa chữa') {
    throw Object.assign(new Error(`Tài sản ${item.equipmentCode} còn trong quy trình sửa chữa; chưa được đổi trạng thái qua kiểm kê.`), { statusCode: 409 });
  }
}
