import fs from 'node:fs';
import path from 'node:path';
import { DATA } from './paths.js';

/**
 * 点名签到。
 *
 * data/roll.json: { rows:[{id,name,no,status}], updatedAt, source }
 * status: '' 未处理 / in 签到 / leave 请假 / absent 缺勤
 * 每次改动都立刻落盘（本地软件，不存在并发问题）。
 */

const FILE = path.join(DATA, 'roll.json');
const EXPORT_DIR = path.join(DATA, 'exports');
const LABEL = { in: '签到', leave: '请假', absent: '缺勤', '': '未处理' };

let cache = null;

function save() {
  fs.mkdirSync(DATA, { recursive: true });
  fs.writeFileSync(FILE, JSON.stringify(cache, null, 2), 'utf8');
}

export function loadRoll() {
  if (cache) return cache;
  try {
    const raw = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    cache = {
      rows: Array.isArray(raw.rows) ? raw.rows : [],
      source: raw.source || '',
      updatedAt: raw.updatedAt || 0,
    };
  } catch {
    cache = { rows: [], source: '', updatedAt: 0 };
  }
  return cache;
}

function newId(i) {
  return 'r' + i + '-' + Math.random().toString(36).slice(2, 6);
}

/** 从 Excel 直接读名单：优先找「姓名/学号」表头，找不到就按前两列 */
export async function importRoll(buffer, name) {
  const XLSX = await import('xlsx');
  const wb = XLSX.read(buffer, { type: 'buffer' });
  const sheet = wb.Sheets[wb.SheetNames[0]];
  if (!sheet) throw new Error('工作表是空的');

  const grid = XLSX.utils.sheet_to_json(sheet, { header: 1, blankrows: false, defval: '' });
  if (!grid.length) throw new Error('没有读到内容');

  const cell = (v) => String(v ?? '').trim();
  let headerIdx = -1;
  let nameCol = 0;
  let noCol = 1;

  for (let i = 0; i < Math.min(grid.length, 5); i++) {
    const row = grid[i].map(cell);
    const ni = row.findIndex((v) => v === '姓名' || v === '名字');
    if (ni >= 0) {
      headerIdx = i;
      nameCol = ni;
      const si = row.findIndex((v) => /学号|编号|工号/.test(v));
      noCol = si >= 0 ? si : ni + 1;
      break;
    }
  }

  const rows = [];
  for (let i = headerIdx >= 0 ? headerIdx + 1 : 0; i < grid.length; i++) {
    const r = grid[i];
    const nm = cell(r[nameCol]);
    if (!nm || /姓名|合计|总计/.test(nm)) continue;
    rows.push({ id: newId(rows.length), name: nm, no: cell(r[noCol]), status: '' });
  }
  if (!rows.length) throw new Error('没有识别到姓名列');

  cache = { rows, source: name || '', updatedAt: Date.now() };
  save();
  return loadRoll();
}

export function setStatus(id, status) {
  const db = loadRoll();
  const hit = db.rows.find((r) => r.id === id);
  if (!hit) throw new Error('找不到这名同学');
  hit.status = ['in', 'leave', 'absent', ''].includes(status) ? status : '';
  db.updatedAt = Date.now();
  save();
  return db;
}

export function resetRoll() {
  const db = loadRoll();
  for (const r of db.rows) r.status = '';
  db.updatedAt = Date.now();
  save();
  return db;
}

/** 导出为 xlsx，文件名由操作人指定 */
export async function exportRoll(rawName) {
  const db = loadRoll();
  if (!db.rows.length) throw new Error('还没有名单，先导入');

  const XLSX = await import('xlsx');
  const head = ['序号', '姓名', '学号', '状态'];
  const body = db.rows.map((r, i) => [i + 1, r.name, r.no, LABEL[r.status] || '未处理']);
  const aoa = [head, ...body];

  const ws = XLSX.utils.aoa_to_sheet(aoa);
  ws['!cols'] = [{ wch: 6 }, { wch: 14 }, { wch: 18 }, { wch: 10 }];
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, '点名签到');

  const safe = String(rawName || '点名签到')
    .replace(/[\\/:*?"<>|]/g, '_')
    .slice(0, 60);
  const file = `${safe}.xlsx`;
  fs.mkdirSync(EXPORT_DIR, { recursive: true });
  XLSX.writeFile(wb, path.join(EXPORT_DIR, file));

  const stat = { in: 0, leave: 0, absent: 0, '': 0 };
  for (const r of db.rows) stat[r.status || ''] += 1;
  return { file, url: `/exports/${encodeURIComponent(file)}`, stat, total: db.rows.length };
}

export function exportPath(name) {
  const safe = path.basename(String(name || ''));
  const full = path.join(EXPORT_DIR, safe);
  if (!full.startsWith(EXPORT_DIR)) return '';
  return fs.existsSync(full) ? full : '';
}
