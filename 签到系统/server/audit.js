import fs from 'node:fs';
import path from 'node:path';
import { LOGS } from './paths.js';

/**
 * 请求审计：每一次打到平台的读取都留痕。
 * 用户担心“会不会太频繁”，这里给出可举证的节奏记录——
 * 每个时间戳、每次耗时、成功与否都落盘，事后可直接统计峰值频率。
 */

const RING_MAX = 2000;
const ring = [];

function dayFile(d = new Date()) {
  const s = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  return path.join(LOGS, `requests-${s}.jsonl`);
}

export function logRequest(entry) {
  const rec = { ts: Date.now(), ...entry };
  ring.push(rec);
  if (ring.length > RING_MAX) ring.shift();
  try {
    fs.appendFileSync(dayFile(), JSON.stringify(rec) + '\n', 'utf8');
  } catch {
    /* 审计写失败不应中断主流程 */
  }
  return rec;
}

export function recentRequests(n = 60) {
  return ring.slice(-n).reverse();
}

/** 分页：最新在前，page 从 1 开始 */
export function requestPage(page = 1, size = 200) {
  const items = [...ring].reverse();
  const p = Math.max(1, Number(page) || 1);
  const s = Math.max(1, Math.min(500, Number(size) || 200));
  const total = items.length;
  return {
    items: items.slice((p - 1) * s, p * s),
    page: p,
    size: s,
    total,
    pages: Math.max(1, Math.ceil(total / s)),
  };
}

export function requestStats() {
  const since = Date.now() - 60 * 60 * 1000;
  const recent = ring.filter((r) => r.ts >= since);
  const lastMinute = ring.filter((r) => Date.now() - r.ts <= 60000);
  return {
    lastHour: recent.length,
    lastMinute: lastMinute.length,
    ok: ring.filter((r) => r.ok).length,
    failed: ring.filter((r) => !r.ok).length,
  };
}
