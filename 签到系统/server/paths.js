import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

export const ROOT = path.resolve(here, '..');
export const WEB = path.join(ROOT, 'web');
export const DATA = path.join(ROOT, 'data');
export const LOGS = path.join(DATA, 'logs');
export const CALIB = path.join(DATA, 'calibration');
export const PROFILE = path.join(DATA, 'browser-profile');
export const CONFIG_FILE = path.join(ROOT, 'config.json');

export function ensureDirs() {
  for (const d of [DATA, LOGS, CALIB]) {
    fs.mkdirSync(d, { recursive: true });
  }
}
