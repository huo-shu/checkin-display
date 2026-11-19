import fs from 'node:fs';
import path from 'node:path';
import { DATA, ROOT } from './paths.js';

/**
 * 大屏内容（流程说明 / 座位表 / 补签单）。
 *
 * 存在 data/views.json，图片放在 data/uploads/。
 * 流程说明是纯文本，确认后前端切阅读器样式（字号/字体/颜色存浏览器本地）。
 */

const FILE = path.join(DATA, 'views.json');
const UPLOAD = path.join(DATA, 'uploads');

const EMPTY = {
  view: 'dekt',
  flow: { text: '', updatedAt: 0 },
  seat: { file: '', updatedAt: 0 },
  late: { files: [], updatedAt: 0 },
};

let cache = null;

function save() {
  try {
    fs.mkdirSync(DATA, { recursive: true });
    fs.writeFileSync(FILE, JSON.stringify(cache, null, 2), 'utf8');
  } catch (e) {
    console.error('[views] 写入失败：', e.message);
  }
}

export function loadViews() {
  if (cache) return cache;
  try {
    const raw = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    cache = {
      view: raw.view || 'dekt',
      flow: { ...EMPTY.flow, ...(raw.flow || {}) },
      seat: { ...EMPTY.seat, ...(raw.seat || {}) },
      late: { ...EMPTY.late, ...(raw.late || {}) },
    };
  } catch {
    cache = JSON.parse(JSON.stringify(EMPTY));
  }
  return cache;
}

export function setFlow(text) {
  const v = loadViews();
  v.flow = { text: String(text ?? ''), updatedAt: Date.now() };
  save();
  return v.flow;
}

/** 记住上次停留的视图，重开浏览器仍停在同一页 */
export function setLastView(view) {
  const v = loadViews();
  const allowed = ['flow', 'seat', 'dekt', 'zyh', 'late'];
  v.view = allowed.includes(view) ? view : 'dekt';
  save();
  return v.view;
}

export function setSeat(file) {
  const v = loadViews();
  v.seat = { file: String(file || ''), updatedAt: Date.now() };
  save();
  return v.seat;
}

/** 补签单：最多 5 张 */
export function setLate(files) {
  const v = loadViews();
  v.late = { files: (files || []).slice(0, 5), updatedAt: Date.now() };
  save();
  return v.late;
}

const EXT = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' };

/** 存 base64 图片，返回可访问的相对路径 */
export function saveImage(kind, dataUrl, name) {
  fs.mkdirSync(UPLOAD, { recursive: true });
  const m = /^data:([^;]+);base64,(.+)$/s.exec(String(dataUrl || ''));
  if (!m) throw new Error('图片格式无法识别');
  const ext = EXT[m[1]] || 'png';
  const base = `${kind}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}.${ext}`;
  fs.writeFileSync(path.join(UPLOAD, base), Buffer.from(m[2], 'base64'));

  const v = loadViews();
  if (kind === 'seat') setSeat(base);
  else if (kind === 'late') setLate([...(v.late.files || []), base]);
  return { file: base, url: `/uploads/${base}`, name: name || '' };
}

export function removeLate(file) {
  const v = loadViews();
  const files = (v.late.files || []).filter((f) => f !== file);
  setLate(files);
  try {
    fs.unlinkSync(path.join(UPLOAD, file));
  } catch {
    /* 文件可能已被删 */
  }
  return files;
}

export function uploadPath(file) {
  const safe = path.basename(String(file || ''));
  if (!safe) return '';
  const full = path.join(UPLOAD, safe);
  if (!full.startsWith(UPLOAD)) return '';
  return fs.existsSync(full) ? full : '';
}

/* ---------------- Excel → PNG ---------------- */

function trimGrid(rows) {
  const cell = (v) => (v === null || v === undefined ? '' : String(v).trim());
  const nonEmpty = (r) => r.some((v) => cell(v) !== '');
  const grid = rows.map((r) => r.map(cell)).filter(nonEmpty);
  if (!grid.length) return [];

  let minCol = Infinity;
  let maxCol = -1;
  for (const r of grid) {
    r.forEach((v, i) => {
      if (v !== '') {
        minCol = Math.min(minCol, i);
        maxCol = Math.max(maxCol, i);
      }
    });
  }
  if (maxCol < 0) return [];
  return grid.map((r) => r.slice(minCol, maxCol + 1));
}

/**
 * 表格转图片：用已经装好的 puppeteer 把 HTML 表格渲染成 PNG，
 * 不引入 canvas 之类需要本地编译的依赖。
 */
export async function excelToPng(buffer, name) {
  const XLSX = await import('xlsx');
  const wb = XLSX.read(buffer, { type: 'buffer' });
  const sheet = wb.Sheets[wb.SheetNames[0]];
  if (!sheet) throw new Error('工作簿里没有工作表');

  const rows = XLSX.utils.sheet_to_json(sheet, { header: 1, blankrows: false, defval: '' });
  const grid = trimGrid(rows);
  if (!grid.length) throw new Error('这张表没有可提取的内容');

  const html = `<!doctype html><html><head><meta charset="utf-8"><style>
    body{margin:0;padding:28px;background:#fff;font-family:"Microsoft YaHei",system-ui,sans-serif;color:#111}
    h1{font-size:20px;margin:0 0 14px;font-weight:700}
    table{border-collapse:collapse;font-size:15px}
    td{border:1px solid #cbd5e1;padding:7px 12px;white-space:nowrap;min-width:60px}
    tr:first-child td{background:#f1f5f9;font-weight:700}
  </style></head><body>
    <h1></h1>
    <table><tbody>${grid
      .map((r) => `<tr>${r.map((c) => `<td>${c.replace(/[&<>]/g, (x) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[x]))}</td>`).join('')}</tr>`)
      .join('')}</tbody></table>
  </body></html>`;

  const puppeteer = (await import('puppeteer-core')).default;
  const { PROFILE } = await import('./paths.js');
  const edge = ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe'].find(
    (p) => fs.existsSync(p)
  );
  if (!edge) throw new Error('未找到 Edge，无法渲染表格图片');

  const browser = await puppeteer.launch({
    executablePath: edge,
    headless: 'new',
    userDataDir: path.join(DATA, '.tmp-render-' + Date.now()),
  });
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1600, height: 900, deviceScaleFactor: 2 });
    await page.setContent(html, { waitUntil: 'load' });
    await page.evaluate((t) => {
      document.querySelector('h1').textContent = t;
    }, String(name || '').replace(/\.[^.]+$/, ''));
    const box = await page.evaluate(() => {
      const el = document.querySelector('table');
      const r = el.getBoundingClientRect();
      return { w: Math.ceil(r.width + 56), h: Math.ceil(r.height + 110) };
    });
    await page.setViewport({ width: Math.max(320, box.w), height: Math.max(200, box.h), deviceScaleFactor: 2 });
    const shot = await page.screenshot({ fullPage: true, type: 'png' });
    const out = path.join(DATA, 'calibration');
    fs.mkdirSync(out, { recursive: true });
    const file = `seat-${Date.now()}.png`;
    fs.writeFileSync(path.join(out, '..', 'uploads', file), shot);
    return file;
  } finally {
    await browser.close().catch(() => {});
  }
}

export const UPLOAD_DIR = UPLOAD;
export const VIEWS_FILE = path.join(ROOT, 'data', 'views.json');
