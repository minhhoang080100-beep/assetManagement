export const DEPARTMENTS = [
  {
    "group": "Cửa Lò",
    "items": [
      "Bộ phận kinh doanh",
      "Phòng An toàn",
      "Phòng Giám đốc",
      "Phòng Giám đốc khai thác",
      "Phòng Giám đốc kỹ thuật",
      "Phòng Giám đốc thương vụ",
      "Phòng Kế toán tổng hợp",
      "Phòng Kỹ thuật",
      "Phòng Quỹ",
      "Phòng Y tế",
      "Phòng giao ban, Hội trường",
      "Phòng Điều độ hiện trường",
      "Trung tâm khai thác"
    ]
  },
  {
    "group": "Bến Thủy",
    "items": [
      "Hội trường",
      "Ngoài văn phòng",
      "Phòng Giám đốc",
      "Phòng Kế toán nghiệp vụ",
      "Phòng Kỹ thuật",
      "Phòng Phó Giám đốc",
      "Phòng Điều độ"
    ]
  },
  {
    "group": "Văn phòng Cảng",
    "items": [
      "Hội trường tầng 5",
      "Phòng Bảo vệ",
      "Phòng Chủ tịch Hội đồng quản trị",
      "Phòng Công đoàn",
      "Phòng Giám đốc nội chính",
      "Phòng Hành chính tổng hợp",
      "Phòng Kế hoạch Kinh doanh",
      "Phòng Kỹ thuật",
      "Phòng Lái xe",
      "Phòng Phó Tổng Giám đốc Kinh doanh",
      "Phòng Quản trị",
      "Phòng Quỹ",
      "Phòng Tài chính kế toán",
      "Phòng Tạp vụ",
      "Phòng Tổ chức Cán bộ - Lao động",
      "Phòng Tổng Giám đốc",
      "Phòng Vệ sinh",
      "Phòng Y tế",
      "Phòng họp giao ban",
      "Phòng truyền thống",
      "Trạm biến áp"
    ]
  }
];

export const FLAT_DEPARTMENTS = DEPARTMENTS.flatMap(d => d.items.map(item => `${d.group} - ${item}`));

export const UNIT_CODE_MAP: Record<string, string> = {
  "Cửa Lò": "CL",
  "Bến Thủy": "BT",
  "Văn phòng Cảng": "VPC",
  "A7": "A7"
};

export const DEPT_CODE_MAP: Record<string, string> = {
  "Bộ phận kinh doanh": "KD",
  "Phòng An toàn": "AT",
  "Phòng Giám đốc": "GD",
  "Phòng Giám đốc khai thác": "GDKH",
  "Phòng Giám đốc kỹ thuật": "GDKT",
  "Phòng Giám đốc thương vụ": "GDTV",
  "Phòng Kế toán tổng hợp": "KT",
  "Phòng Kỹ thuật": "KTH",
  "Phòng Quỹ": "Q",
  "Phòng Y tế": "YT",
  "Phòng giao ban, Hội trường": "HT",
  "Phòng Điều độ hiện trường": "DĐHT",
  "Trung tâm khai thác": "TTKT",
  "Hội trường": "HT",
  "Ngoài văn phòng": "NVP",
  "Phòng Kế toán nghiệp vụ": "KTNV",
  "Phòng Phó Giám đốc": "PGD",
  "Phòng Điều độ": "DĐ",
  "Hội trường tầng 5": "HT5",
  "Phòng Bảo vệ": "BV",
  "Phòng Chủ tịch Hội đồng quản trị": "HDQT",
  "Phòng Công đoàn": "CD",
  "Phòng Giám đốc nội chính": "GDNC",
  "Phòng Hành chính tổng hợp": "HC",
  "Phòng Kế hoạch Kinh doanh": "KHKD",
  "Phòng Lái xe": "LX",
  "Phòng Phó Tổng Giám đốc Kinh doanh": "PTGDKD",
  "Phòng Quản trị": "QT",
  "Phòng Tài chính kế toán": "TCKT",
  "Phòng Tạp vụ": "TV",
  "Phòng Tổ chức Cán bộ - Lao động": "TCCB",
  "Phòng Tổng Giám đốc": "TGD",
  "Phòng Vệ sinh": "VS",
  "Phòng họp giao ban": "PHGB",
  "Phòng truyền thống": "PTT",
  "Trạm biến áp": "TBA"
};

export const EQUIPMENT_TYPE_MAP: Record<string, string> = {
  "MT": "Máy tính",
  "MI": "Máy in",
  "DH": "Điều hòa",
  "MP": "Máy photocopy",
  "NT": "Nội thất",
  "MF": "Máy fax",
  "MS": "Máy scan",
  "MC": "Máy chiếu",
  "ĐT": "Điện thoại",
  "CM": "Camera",
  "MĐ": "Máy đo/Máy đếm",
  "OT": "Ô tô / Xe",
  "PCCC": "Bình chữa cháy",
  "LAN": "Thiết bị mạng",
  "UPS": "Bộ lưu điện",
  "TV": "Tivi, màn hình trình chiếu",
  "TB": "Thiết bị khác",
};
