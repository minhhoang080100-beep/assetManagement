// Both the browser and the server compare against the same opening directory.
// A free-text room name cannot stand in for a registered physical location ID.
export function missingCampaignAreas(departments, locations, rooms) {
  const selectedUnits = new Set(rooms.map(room => room.department));
  const selectedSites = new Set(rooms.map(room => room.locationId).filter(Boolean));
  return [
    ...departments.filter(name => !selectedUnits.has(name)).map(name => ({ kind: 'department', key: name, label: name })),
    ...locations.filter(site => !selectedSites.has(site.id)).map(site => ({ kind: 'location', key: site.id, label: site.label })),
  ];
}

export function assertCompanyCoverage(coverage, rooms) {
  const fail = message => { throw Object.assign(new Error(message), { statusCode: 409 }); };
  if (!coverage?.departments?.length || !Array.isArray(coverage.locations) || !Array.isArray(coverage.exclusions)) {
    fail('Thiếu danh mục phạm vi tại thời điểm mở kỳ toàn Công ty.');
  }
  if (!coverage.locations.length && !coverage.roomListReference?.trim()) {
    fail('Chưa có địa điểm vật lý trong danh mục. HCTH cần ghi căn cứ danh sách phòng, kho dùng để lập phạm vi toàn Công ty.');
  }
  const missing = missingCampaignAreas(coverage.departments, coverage.locations, rooms);
  const outstanding = new Map(missing.map(area => [area.kind + '/' + area.key, area.label]));
  for (const exclusion of coverage.exclusions) {
    if (!exclusion.reason?.trim() || !outstanding.delete(exclusion.kind + '/' + exclusion.key)) {
      fail('Chỉ được ghi một lý do cho từng đơn vị hoặc địa điểm trong danh mục chưa được chọn.');
    }
  }
  if (outstanding.size) {
    const labels = [...outstanding.values()];
    fail('Còn ' + labels.length + ' mục chưa được đưa vào kỳ hoặc ghi lý do loại trừ: ' + labels.slice(0, 3).join(', ') + (labels.length > 3 ? '…' : '.'));
  }
}
