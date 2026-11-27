import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './paths.js';

/**
 * 极简 .env 读取（不引入依赖，最小包也能用）。
 *
 * - 首次运行把 .env.example 复制成 .env，默认口令为 password
 * - 已经存在时只读取，不覆盖现场修改
 * - 环境里显式设置的变量优先，方便临时覆盖
 */
const FILE = path.join(ROOT, '.env');
const EXAMPLE = path.join(ROOT, '.env.example');

export function loadEnv() {
  if (!fs.existsSync(FILE) && fs.existsSync(EXAMPLE)) {
    try {
      fs.copyFileSync(EXAMPLE, FILE);
    } catch (e) {
      console.warn('[env] 无法创建 .env：', e.message);
    }
  }
  if (!fs.existsSync(FILE)) return;

  for (const raw of fs.readFileSync(FILE, 'utf8').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (!(key in process.env)) process.env[key] = value;
  }
}
