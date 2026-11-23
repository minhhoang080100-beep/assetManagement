import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_UPLOAD_DIR = path.resolve(__dirname, '..', 'uploads');

export function resolveUploadDirectory(env = process.env) {
  const configured = String(env.UPLOAD_DIR || '').trim();
  return configured ? path.resolve(configured) : DEFAULT_UPLOAD_DIR;
}

export { DEFAULT_UPLOAD_DIR };
