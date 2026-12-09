import { readFile } from 'node:fs/promises';
import mongoose from 'mongoose';
import dotenv from 'dotenv';
import Equipment from './models/Equipment.js';
import { assertDestructiveDatabaseTarget } from './helpers/databaseSafety.js';
import { assertDevelopmentSharedPasswordSeed, seedDepartmentAccounts, seedSystemAdminAccount } from './helpers/departmentAccounts.js';
import { parseInventory2024, inventory2024File, inventory2024Batch } from './helpers/legacyInventory2024.js';
import { prepareEquipmentImport } from './helpers/equipmentImport.js';
import { withRequiredTransaction } from './helpers/transaction.js';
import { enqueueTransactionalAudit } from './helpers/transactionalAudit.js';

dotenv.config();

async function seedEquipment({ assets, receipt }) {
  const receipts = mongoose.connection.db.collection('inventoryworkbookimports');
  const sourceIds = assets.map(asset => asset.history[0].sourceId);
  return withRequiredTransaction(async session => {
    const previous = await receipts.findOne({ _id: inventory2024Batch }, { session, projection: { sha256: 1, assetCount: 1 } });
    if (previous) {
      if (previous.sha256 !== receipt.sha256 || previous.assetCount !== assets.length) {
        throw new Error('Đợt kiểm kê 2024 đã ghi nhận một bản nguồn khác. Cần đối chiếu trước khi nhập.');
      }
      const present = await Equipment.countDocuments({ 'history.sourceId': { $in: sourceIds } }).session(session);
      if (present !== assets.length) {
        throw new Error('Danh mục hiện có không khớp với đợt nhập đã ghi nhận. Cần đối chiếu các tài sản theo dòng nguồn.');
      }
      return false;
    }
    // Old seeds used department/type codes and had no source-row identity.
    // Keep potentially overlapping registrations for a human reconciliation.
    const collision = await Equipment.findOne({ $or: [
      { code: /^KK24-/i }, { importedCode: /^KK24-/i }, { 'history.sourceId': /^kiem-ke-2024\/CL\// },
      { code: /^(CL|BT|VPC|CNT)\.[^.]+-(MT|MI|DH|MP|NT|TB)\.24-\d+$/i },
      { importedCode: /^(CL|BT|VPC|CNT)\.[^.]+-(MT|MI|DH|MP|NT|TB)\.24-\d+$/i },
    ] }).select('code').session(session).lean();
    if (collision) {
      throw new Error(`Đã có mã ${collision.code} có thể thuộc sổ 2024. Cần đối chiếu để tránh tạo trùng tài sản.`);
    }
    await receipts.insertOne(receipt, { session });
    const records = await prepareEquipmentImport(assets, undefined, session);
    await Equipment.insertMany(records, { ordered: true, session });
    await enqueueTransactionalAudit(session, {
      action: 'NHẬP DỮ LIỆU', entity: 'Danh mục tài sản', entityId: inventory2024Batch, user: 'seed',
      details: `Nhập ${assets.length} tài sản thực kiểm từ ${inventory2024File}, trang CL (${receipt.rowCount} dòng nguồn).`,
    });
    return true;
  });
}

async function seedDatabase() {
  const target = assertDestructiveDatabaseTarget({
    uri: process.env.MONGODB_URI,
    operation: 'SEED',
    confirmation: process.env.CONFIRM_DATABASE_RESET,
    allowRemote: process.env.ALLOW_REMOTE_DATABASE_RESET,
    nodeEnv: process.env.NODE_ENV,
  });
  if (process.env.SEED_USER_PASSWORD) assertDevelopmentSharedPasswordSeed();
  const data = await parseInventory2024(await readFile(new URL(`../${inventory2024File}`, import.meta.url)));
  await mongoose.connect(process.env.MONGODB_URI);
  try {
    await Equipment.init();
    const inserted = await seedEquipment(data);
    console.log(inserted
      ? `Đã nhập ${data.assets.length} tài sản vào ${target.databaseName}.`
      : `Đợt nhập ${data.assets.length} tài sản đã có trong ${target.databaseName}.`);

    const password = process.env.SEED_SYSTEM_ADMIN_PASSWORD || process.env.SEED_USER_PASSWORD;
    if (password) {
      const admin = await seedSystemAdminAccount(password, {
        username: process.env.SEED_SYSTEM_ADMIN_USERNAME || undefined,
        fullName: process.env.SEED_SYSTEM_ADMIN_FULL_NAME || undefined,
      });
      console.log(`Đã chuẩn bị quản trị hệ thống: ${admin.username}.`);
    }
    if (process.env.SEED_USER_PASSWORD) {
      const { accountCount } = await seedDepartmentAccounts(process.env.SEED_USER_PASSWORD);
      console.log(`Đã chuẩn bị ${accountCount} tài khoản phòng ban.`);
    }
  } finally {
    await mongoose.disconnect();
  }
}

seedDatabase().catch(error => {
  console.error(`Lỗi khi nhập dữ liệu: ${error.message}`);
  process.exitCode = 1;
});
