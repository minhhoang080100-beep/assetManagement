import dotenv from 'dotenv';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { inspectMongoTarget, mongoTargetFingerprint } from './helpers/databaseSafety.js';
import {
  buildReleasePreflightReport,
  formatReleasePreflightReport,
  sanitizeReleaseCliError,
} from './helpers/releasePreflight.js';

dotenv.config({ quiet: true });

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const args = new Set(process.argv.slice(2));
if ([...args].some((argument) => argument !== '--json')) {
  console.error('Tham số không hợp lệ. Chỉ hỗ trợ --json.');
  process.exit(1);
}

const auditUri = String(process.env.AUDIT_MONGODB_URI || '').trim();
if (!auditUri) {
  console.error('Release preflight chỉ đọc bắt buộc AUDIT_MONGODB_URI; không fallback sang URI ghi.');
  process.exit(1);
}

let target;
try {
  target = inspectMongoTarget(auditUri);
  if (target.databaseName !== 'asset-management') {
    throw new Error('Release preflight chỉ áp dụng cho database asset-management.');
  }
} catch (error) {
  console.error(sanitizeReleaseCliError(error?.message));
  process.exit(1);
}

function runJsonCli(label, scriptName, cliArgs) {
  const result = spawnSync(process.execPath, [path.join(__dirname, scriptName), ...cliArgs], {
    cwd: __dirname,
    env: { ...process.env, DOTENV_CONFIG_QUIET: 'true' },
    encoding: 'utf8',
    windowsHide: true,
    timeout: 120_000,
    maxBuffer: 8 * 1024 * 1024,
  });
  if (result.error) {
    throw new Error(`${label} không khởi chạy được: ${sanitizeReleaseCliError(result.error.message)}`);
  }
  if (result.status !== 0) {
    const detail = sanitizeReleaseCliError(result.stderr || `${label} exit ${result.status}`);
    throw new Error(`${label} thất bại: ${detail}`);
  }
  try {
    return JSON.parse(String(result.stdout || '').trim());
  } catch {
    throw new Error(`${label} không trả về JSON hợp lệ; chi tiết đã ẩn.`);
  }
}

try {
  const auditReport = runJsonCli('Data audit', 'audit-data.js', ['--json']);
  const accountReport = runJsonCli(
    'Account migration dry-run',
    'migrate-release-accounts.js',
    ['--dry-run', '--json'],
  );
  const indexReport = runJsonCli(
    'Index migration dry-run',
    'migrate-release-indexes.js',
    ['--dry-run', '--json'],
  );
  const report = buildReleasePreflightReport({
    auditReport,
    accountReport,
    indexReport,
    expectedTargetFingerprint: mongoTargetFingerprint(target),
  });
  process.stdout.write(`${args.has('--json')
    ? JSON.stringify(report, null, 2)
    : formatReleasePreflightReport(report)}\n`);
  if (!report.ready) process.exitCode = 2;
} catch (error) {
  console.error(`Release preflight thất bại an toàn: ${sanitizeReleaseCliError(error?.message)}`);
  process.exitCode = 1;
}
