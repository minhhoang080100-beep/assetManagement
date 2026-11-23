import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const frontendRoot = path.resolve(scriptDirectory, '..');
const outputDirectory = path.resolve(frontendRoot, 'dist');

// Fail closed before the only recursive delete performed by the build. This
// guarantees the target is exactly <frontend>/dist, never a workspace root or
// a path supplied through an environment variable.
if (path.dirname(outputDirectory) !== frontendRoot || path.basename(outputDirectory) !== 'dist') {
  throw new Error(`Refusing to clean unexpected build directory: ${outputDirectory}`);
}

await fs.rm(outputDirectory, { recursive: true, force: true });
