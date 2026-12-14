import { conditionImport, runReceiver } from './run-catalog-2025-receiver.js';
import { importConditionDrafts } from './helpers/importConditionDrafts.js';

runReceiver(conditionImport, importConditionDrafts).catch(() => {
  console.error('CONDITION_IMPORT_STARTUP_FAILED');
  process.exitCode = 1;
});
