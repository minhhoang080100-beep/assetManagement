import mongoose from 'mongoose';
import dotenv from 'dotenv';
import {
    assertDevelopmentSharedPasswordSeed,
    seedDepartmentAccounts,
    seedSystemAdminAccount,
} from './helpers/departmentAccounts.js';
import { inspectMongoTarget, REMOTE_RESET_CONFIRMATION } from './helpers/databaseSafety.js';

dotenv.config();

const seedUsers = async () => {
    assertDevelopmentSharedPasswordSeed();
    const target = inspectMongoTarget(process.env.MONGODB_URI);
    if (!target.isDisposable) {
        throw new Error('add-users.js chỉ được dùng với database development/test dùng một lần.');
    }
    if (!target.isLocal && process.env.ALLOW_REMOTE_DATABASE_RESET !== REMOTE_RESET_CONFIRMATION) {
        throw new Error(`Database dùng một lần ở xa cần ALLOW_REMOTE_DATABASE_RESET=${REMOTE_RESET_CONFIRMATION}.`);
    }
    const samplePassword = process.env.SEED_USER_PASSWORD;
    const systemAdminPassword = process.env.SEED_SYSTEM_ADMIN_PASSWORD;
    if (!samplePassword || samplePassword.length < 12) {
        throw new Error('Vui lòng đặt SEED_USER_PASSWORD tối thiểu 12 ký tự trước khi tạo tài khoản mẫu.');
    }
    if (!systemAdminPassword || systemAdminPassword.length < 12) {
        throw new Error('Vui lòng đặt SEED_SYSTEM_ADMIN_PASSWORD riêng, tối thiểu 12 ký tự.');
    }
    if (systemAdminPassword === samplePassword) {
        throw new Error('SEED_SYSTEM_ADMIN_PASSWORD phải khác SEED_USER_PASSWORD.');
    }

    try {
        await mongoose.connect(process.env.MONGODB_URI);
        console.log('✅ Connected to MongoDB');
        const systemAdmin = await seedSystemAdminAccount(
            systemAdminPassword,
            {
                username: process.env.SEED_SYSTEM_ADMIN_USERNAME || undefined,
                fullName: process.env.SEED_SYSTEM_ADMIN_FULL_NAME || undefined,
            },
        );
        console.log(`✅ Đã tạo/cập nhật tài khoản quản trị hệ thống riêng: ${systemAdmin.username}.`);
        const result = await seedDepartmentAccounts(samplePassword);
        console.log(`✅ Đã tạo/cập nhật ${result.accountCount} tài khoản (${result.departmentAccountCount} tài khoản phòng ban, ${result.approverAccountCount} tài khoản phê duyệt).`);
        if (result.removedDeprecated > 0) {
            console.log(`ℹ️ Đã xóa ${result.removedDeprecated} tài khoản mẫu cũ không còn đúng mô hình dùng chung.`);
        }
    } finally {
        await mongoose.disconnect();
    }
}

seedUsers().catch((error) => {
    console.error('❌ Lỗi:', error.message);
    process.exitCode = 1;
});
