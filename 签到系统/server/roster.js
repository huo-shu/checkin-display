import fs from 'node:fs';
import path from 'node:path';
import { CONFIG_FILE } from './paths.js';

/**
 * 应到名单（roster）解析。
 *
 * 为什么需要本地名单：两个平台的“未签到”都不是现成字段——平台只告诉你“谁签到了”，
 * 不告诉你“谁本该到”。所以 未签到 = 应到名单 − 已签到集合，应到名单必须来自
 * 排班表/报名表（CSV）。
 */

const NAME_KEYS = ['姓名', '名字', 'name', '学生姓名', '姓名（必填）'];
const NO_KEYS = ['学号', '编号', '工号', 'no', 'studentno', 'studentid', 'id'];

function decodeBuffer(buf) {
  // 先按 UTF-8 解，出现替换字符再退回 GBK（Excel 另存的 CSV 多为 GBK）
  const utf8 = new TextDecoder('utf-8', { fatal: false }).decode(buf);
  if (!utf8.includes('\uFFFD')) return utf8;
  try {
    return new TextDecoder('gbk').decode(buf);
  } catch {
    return utf8;
  }
}

function splitLine(line) {
  // 支持逗号 / 制表符 / 分号，简单 CSV（不含转义引号场景）
  if (line.includes('\t')) return line.split('\t').map((s) => s.trim().replace(/^"|"$/g, ''));
  return line.split(/[,;]/).map((s) => s.trim().replace(/^"|"$/g, ''));
}

function pickIndex(headers, keys) {
  const lower = headers.map((h) => h.toLowerCase().replace(/\s/g, ''));
  for (const k of keys) {
    const i = lower.indexOf(k.toLowerCase());
    if (i >= 0) return i;
  }
  return -1;
}

export function parseRosterText(text) {
  const lines = text.split(/\r?\n/).filter((l) => l.trim() && !l.startsWith('#'));
  if (!lines.length) return [];

  const first = splitLine(lines[0]);
  const hasHeader = first.some((c) => NAME_KEYS.some((k) => c.toLowerCase().includes(k.toLowerCase())));

  let nameIdx = 0;
  let noIdx = 1;
  let start = 0;
  if (hasHeader) {
    nameIdx = pickIndex(first, NAME_KEYS);
    noIdx = pickIndex(first, NO_KEYS);
    if (nameIdx < 0) nameIdx = 0;
    if (noIdx < 0) noIdx = first.length > 1 ? 1 : -1;
    start = 1;
  }

  const out = [];
  const seen = new Set();
  for (let i = start; i < lines.length; i++) {
    const cols = splitLine(lines[i]);
    const name = (cols[nameIdx] || '').trim();
    if (!name) continue;
    const no = noIdx >= 0 ? (cols[noIdx] || '').trim() : '';
    const key = no || name;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ id: key, name, no });
  }
  return out;
}

export function loadRosterFile(relOrAbs) {
  if (!relOrAbs) return null;
  const p = path.isAbsolute(relOrAbs) ? relOrAbs : path.resolve(path.dirname(CONFIG_FILE), relOrAbs);
  if (!fs.existsSync(p)) return { path: p, missing: true, people: [] };
  const buf = fs.readFileSync(p);
  const people = parseRosterText(decodeBuffer(buf));
  return { path: p, missing: false, people };
}
