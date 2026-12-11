import { appendPurchasedEquipment } from './helpers/appendPurchasedEquipment.js';
import { purchaseImport, runReceiver } from './run-catalog-2025-receiver.js';

// A separate start command on the maintenance instance. The normal app never mounts this route.
runReceiver(purchaseImport, appendPurchasedEquipment).catch(() => {
  console.error('PURCHASE_IMPORT_STARTUP_FAILED');
  process.exitCode = 1;
});
