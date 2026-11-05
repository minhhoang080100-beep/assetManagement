import mongoose from 'mongoose';
import dotenv from 'dotenv';
import Equipment from './models/Equipment.js';
import RepairRequest from './models/RepairRequest.js';
import ProcurementRequest from './models/ProcurementRequest.js';
import MaintenancePlan from './models/MaintenancePlan.js';
import AuditLog from './models/AuditLog.js';
import Counter from './models/Counter.js';
import ProcurementPlan from './models/ProcurementPlan.js';
import InventoryAudit from './models/InventoryAudit.js';
import DisposalRequest from './models/DisposalRequest.js';
import { assertDestructiveDatabaseTarget } from './helpers/databaseSafety.js';

dotenv.config();

const collectionsToClear = [
    Equipment,
    RepairRequest,
    ProcurementRequest,
    ProcurementPlan,
    MaintenancePlan,
    AuditLog,
    InventoryAudit,
    DisposalRequest,
    Counter,
];

const clearDatabase = async () => {
    // Quan trọng: kiểm tra đích trước khi mở bất kỳ kết nối MongoDB nào.
    const target = assertDestructiveDatabaseTarget({
        uri: process.env.MONGODB_URI,
        operation: 'CLEAR',
        confirmation: process.env.CONFIRM_DATABASE_RESET,
        allowRemote: process.env.ALLOW_REMOTE_DATABASE_RESET,
        nodeEnv: process.env.NODE_ENV,
    });

    console.log(`Đã xác minh database dùng một lần: ${target.databaseName} (${target.isLocal ? 'local' : 'remote'}).`);
    console.log('Đang xóa dữ liệu cũ...');

    await mongoose.connect(process.env.MONGODB_URI);
    try {
        for (const Model of collectionsToClear) {
            const result = await Model.deleteMany({});
            console.log(`- Đã xóa ${Model.modelName}: ${result.deletedCount} bản ghi`);
        }
        console.log('✅ Đã xóa toàn bộ dữ liệu (ngoại trừ User) thành công!');
    } finally {
        await mongoose.disconnect();
    }
}

clearDatabase().catch((error) => {
    console.error(`❌ Không thể xóa dữ liệu: ${error.message}`);
    process.exitCode = 1;
});
