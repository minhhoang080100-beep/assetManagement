import 'dotenv/config';
import express from 'express';
import mongoose from 'mongoose';
import cors from 'cors';
import { fileURLToPath } from 'url';

// Route imports
import authRoutes from './routes/authRoutes.js';
import uploadRoutes from './routes/uploadRoutes.js';
import equipmentRoutes from './routes/equipmentRoutes.js';
import equipmentSupplementRoutes from './routes/equipmentSupplementRoutes.js';
import assetMovementRoutes from './routes/assetMovementRoutes.js';
import assetTrackingRoutes from './routes/assetTrackingRoutes.js';
import inventoryCampaignRoutes from './routes/inventoryCampaignRoutes.js';
import inventoryConditionRoutes from './routes/inventoryConditionRoutes.js';
import campaignReconciliationRoutes from './routes/campaignReconciliationRoutes.js';
import disposalObservationRoutes from './routes/disposalObservationRoutes.js';
import repairRoutes from './routes/repairRoutes.js';
import procurementRoutes from './routes/procurementRoutes.js';
import procurementPlanRoutes from './routes/procurementPlanRoutes.js';
import procurementNoticeRoutes from './routes/procurementNoticeRoutes.js';
import maintenanceRoutes from './routes/maintenanceRoutes.js';
import auditRoutes from './routes/auditRoutes.js';
import inventoryRoutes from './routes/inventoryRoutes.js';
import userRoutes from './routes/userRoutes.js';
import attachmentRoutes from './routes/attachmentRoutes.js';
import errorHandler from './middleware/errorHandler.js';
import privateApiCache from './middleware/privateApiCache.js';
import { attachmentAuthMiddleware } from './middleware/auth.js';
import { isAllowedAttachmentPath } from './helpers/attachmentSession.js';
import { buildRuntimeConfig } from './helpers/runtimeConfig.js';
import { assertProductionTransactionSupport } from './helpers/transaction.js';
import {
  getAuditReliabilityStatus,
  initializeAuditReliability,
  stopAuditReliability,
} from './helpers/auditReliability.js';
import {
  assertTransactionalAuditOutboxCollection,
  drainTransactionalAuditOutbox,
  reconcileTransactionalAuditReadiness,
} from './helpers/transactionalAudit.js';

const runtimeConfig = buildRuntimeConfig(process.env);
const fullMaintenance = runtimeConfig.releaseMaintenanceMode && !runtimeConfig.releaseAdminPilot;
const maintenanceStatus = runtimeConfig.releaseAdminPilot
  ? { adminPilot: true }
  : (fullMaintenance ? { maintenance: true } : {});
let auditOutboxTimer;

const app = express();
app.locals.releaseAdminPilot = runtimeConfig.releaseAdminPilot;
app.disable('x-powered-by');
app.set('trust proxy', runtimeConfig.trustProxy);

// ==========================================
// Middleware
// ==========================================
app.use(cors({
  origin(origin, callback) {
    if (!origin || (!runtimeConfig.production && runtimeConfig.corsOrigins.length === 0)
      || runtimeConfig.corsOrigins.includes(origin)) {
      return callback(null, true);
    }
    const error = new Error('Nguồn truy cập không được CORS cho phép');
    error.statusCode = 403;
    error.expose = true;
    return callback(error);
  },
  credentials: true,
}));
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  if (runtimeConfig.production) {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  next();
});
if (fullMaintenance) {
  app.use((req, res, next) => {
    if ((req.method === 'GET' || req.method === 'HEAD') &&
        (req.path === '/health/live' || req.path === '/health/ready')) return next();
    return res.set('Cache-Control', 'no-store').status(503).json({
      code: 'RELEASE_MAINTENANCE',
      message: 'Hệ thống đang bảo trì. Vui lòng quay lại sau.',
    });
  });
}
app.use(express.json({ limit: '1mb' }));
app.use('/api', privateApiCache);
app.use(
  '/uploads',
  attachmentAuthMiddleware,
  (req, res, next) => (
    isAllowedAttachmentPath(req.path)
      ? next()
      : res.status(404).json({ message: 'Không tìm thấy tài liệu đính kèm.' })
  ),
  attachmentRoutes,
);

app.get('/health/live', (req, res) => {
  res.json({ status: 'ok' });
});

app.get('/health/ready', async (req, res) => {
  if (mongoose.connection.readyState !== 1 || !mongoose.connection.db) {
    return res.status(503).json({ status: 'not-ready', database: 'disconnected', ...maintenanceStatus });
  }
  try {
    await mongoose.connection.db.admin().command({ ping: 1 }, { maxTimeMS: 1500 });
    const auditState = await reconcileTransactionalAuditReadiness({
      nativeDb: mongoose.connection.db,
    });
    if (!auditState.ready) {
      return res.status(503).json({
        status: 'not-ready',
        database: 'connected',
        audit: auditState.audit.initialized ? 'degraded' : 'not-initialized',
        pendingAuditEvents: auditState.audit.pendingCount,
        pendingAuditOutbox: auditState.pendingOutbox,
        ...maintenanceStatus,
      });
    }
    return res.json({ status: 'ready', database: 'connected', audit: 'ready', ...maintenanceStatus });
  } catch {
    return res.status(503).json({ status: 'not-ready', database: 'unavailable', ...maintenanceStatus });
  }
});

const SAFE_HTTP_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
app.use(async (req, res, next) => {
  if (SAFE_HTTP_METHODS.has(req.method)) return next();
  try {
    if (mongoose.connection.readyState !== 1 || !mongoose.connection.db) {
      throw new Error('MongoDB is not connected.');
    }

    const auditState = await reconcileTransactionalAuditReadiness({
      nativeDb: mongoose.connection.db,
      allowUninitialized: !runtimeConfig.production,
    });
    if (auditState.ready) return next();
  } catch {
    // Fail closed below if the outbox state cannot be verified.
  }
  return res.status(503).json({
    code: 'AUDIT_SUBSYSTEM_NOT_READY',
    message: 'Hệ thống tạm khóa thao tác ghi để bảo toàn nhật ký kiểm soát. Vui lòng thử lại sau.',
  });
});

// ==========================================
// Routes
// ==========================================
app.use('/api/auth', authRoutes);
app.use('/api/upload', uploadRoutes);
app.use('/api/equipments', equipmentRoutes);
app.use('/api/equipment-supplements', equipmentSupplementRoutes);
app.use('/api/asset-movements', assetMovementRoutes);
app.use('/api/asset-tracking', assetTrackingRoutes);
app.use('/api/inventory/campaigns/:campaignId/reconciliation', campaignReconciliationRoutes);
app.use('/api/inventory/campaigns', inventoryCampaignRoutes);
app.use('/api/inventory/conditions', inventoryConditionRoutes);
app.use('/api/repairs', repairRoutes);
app.use('/api/procurements', procurementRoutes);
app.use('/api/procurement-plans', procurementPlanRoutes);
app.use('/api/procurement-notices', procurementNoticeRoutes);
app.use('/api/maintenance-plans', maintenanceRoutes);
app.use('/api/inventory', disposalObservationRoutes);
app.use('/api/inventory', inventoryRoutes);
app.use('/api/auditlogs', auditRoutes);
app.use('/api/users', userRoutes);

app.use((req, res) => {
  res.status(404).json({ message: 'Không tìm thấy API endpoint' });
});

// ==========================================
// Global Error Handler (phải đặt sau tất cả routes)
// ==========================================
app.use(errorHandler);

// ==========================================
// Database connection & Server start
// ==========================================
export const startServer = async ({ host = '0.0.0.0' } = {}) => {
  try {
    await mongoose.connect(runtimeConfig.mongodbUri, {
      autoIndex: runtimeConfig.autoIndex,
      autoCreate: runtimeConfig.autoCreate,
      maxPoolSize: runtimeConfig.mongoMaxPoolSize,
      serverSelectionTimeoutMS: 10000,
    });
    assertProductionTransactionSupport(runtimeConfig.production, mongoose.connection);
    await initializeAuditReliability({ storage: runtimeConfig.auditStorage, spoolDir: runtimeConfig.auditSpoolDir });
    try {
      await assertTransactionalAuditOutboxCollection(mongoose.connection.db);
    } catch (error) {
      if (runtimeConfig.production || error?.code !== 'AUDIT_OUTBOX_COLLECTION_MISSING') throw error;
      await mongoose.connection.db.createCollection('auditoutboxes');
    }
    await assertTransactionalAuditOutboxCollection(mongoose.connection.db);
    let outboxStatus;
    do {
      outboxStatus = await drainTransactionalAuditOutbox();
    } while (outboxStatus.remaining > 0);
    const auditStatus = getAuditReliabilityStatus();
    if (!auditStatus.ready) {
      throw new Error(`Audit spool còn ${auditStatus.pendingCount} bản ghi chưa đồng bộ; không mở server ghi.`);
    }
    auditOutboxTimer = setInterval(() => {
      void drainTransactionalAuditOutbox().catch((error) => {
        console.error('Không thể đồng bộ transactional audit outbox:', error?.message || error);
      });
    }, 5000);
    auditOutboxTimer.unref?.();
    console.log('✅ Connected to MongoDB');
    const server = await new Promise((resolve, reject) => {
      const candidate = app.listen(runtimeConfig.port, host);
      const onError = (error) => reject(error);
      candidate.once('error', onError);
      candidate.once('listening', () => {
        candidate.off('error', onError);
        console.log(`🚀 Server is running on port ${runtimeConfig.port}`);
        resolve(candidate);
      });
    });
    server.keepAliveTimeout = 65000;
    server.headersTimeout = 66000;
    server.once('close', () => {
      clearInterval(auditOutboxTimer);
      auditOutboxTimer = undefined;
    });
    return server;
  } catch (error) {
    console.error('❌ MongoDB connection error:', error.message);
    if (auditOutboxTimer) clearInterval(auditOutboxTimer);
    auditOutboxTimer = undefined;
    await stopAuditReliability({ replay: false }).catch(() => undefined);
    if (mongoose.connection.readyState !== 0) {
      await mongoose.disconnect().catch(() => undefined);
    }
    throw error;
  }
};

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  let server;
  let shuttingDown = false;
  const shutdown = async (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`Received ${signal}; shutting down safely.`);
    const forceExit = setTimeout(() => process.exit(1), 15000);
    forceExit.unref();
    try {
      if (server) {
        await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
      }
      if (auditOutboxTimer) clearInterval(auditOutboxTimer);
      auditOutboxTimer = undefined;
      await drainTransactionalAuditOutbox().catch((error) => {
        console.error('Shutdown giữ lại audit outbox trong database:', error?.message || error);
      });
      const auditStatus = await stopAuditReliability({ replay: true });
      if (!auditStatus.ready) {
        console.error(`Shutdown giữ lại ${auditStatus.pendingCount} audit event trong spool bền vững.`);
      }
      await mongoose.disconnect();
      clearTimeout(forceExit);
      process.exit(0);
    } catch (error) {
      console.error('Shutdown error:', error.message);
      process.exit(1);
    }
  };

  startServer()
    .then((startedServer) => {
      server = startedServer;
      process.once('SIGTERM', () => void shutdown('SIGTERM'));
      process.once('SIGINT', () => void shutdown('SIGINT'));
    })
    .catch(() => process.exit(1));
}

export default app;
