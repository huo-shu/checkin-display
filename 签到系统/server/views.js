import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { DATA, ROOT } from './paths.js';

/**
 * 大屏内容（流程说明 / 座位表 / 补签单）。
 *
 * data/views.json 结构：
 *   {
 *     view, flow:{text, style, updatedAt},
 *     seat:{file, transform, updatedAt},
 *     late:{items:[{file, transform}], updatedAt}
 *   }
 * 图片放 data/uploads/，transform 记录缩放与位移，供大屏顶栏工具调整。
 */

const FILE = path.join(DATA, 'views.json');
const UPLOAD = path.join(DATA, 'uploads');

const DEFAULT_STYLE = {
  size: 30,
  family: '"Microsoft YaHei", system-ui, sans-serif',
  color: '#0f172a',
  bg: '#fbfcfe',
  lineHeight: 1.75,
  align: 'left',
  bold: false,
};

const IDENTITY = { scale: 1, dx: 0, dy: 0, sx: 1, sy: 1 };

const EMPTY = {
  view: 'flow',
  flow: { text: '', style: { ...DEFAULT_STYLE }, updatedAt: 0 },
  seat: { file: '', transform: { ...IDENTITY }, updatedAt: 0 },
  late: { items: [], updatedAt: 0 },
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

function normTransform(t) {
  const n = Number;
  return {
    scale: Number.isFinite(n(t?.scale)) ? n(t.scale) : 1,
    dx: Number.isFinite(n(t?.dx)) ? n(t.dx) : 0,
    dy: Number.isFinite(n(t?.dy)) ? n(t.dy) : 0,
    sx: Number.isFinite(n(t?.sx)) ? n(t.sx) : 1,
    sy: Number.isFinite(n(t?.sy)) ? n(t.sy) : 1,
  };
}

export function loadViews() {
  if (cache) return cache;
  let raw = {};
  try {
    raw = JSON.parse(fs.readFileSync(FILE, 'utf8'));
  } catch {
    raw = {};
  }
  // 兼容旧结构：late.files 是字符串数组
  const legacyLate = Array.isArray(raw.late?.files) ? raw.late.files : [];
  const items = Array.isArray(raw.late?.items)
    ? raw.late.items
    : legacyLate.map((f) => ({ file: f, transform: { ...IDENTITY } }));

  cache = {
    view: raw.view || 'dekt',
    flow: {
      text: String(raw.flow?.text || ''),
      style: { ...DEFAULT_STYLE, ...(raw.flow?.style || {}) },
      updatedAt: raw.flow?.updatedAt || 0,
    },
    seat: { file: raw.seat?.file || '', transform: normTransform(raw.seat?.transform), updatedAt: raw.seat?.updatedAt || 0 },
    late: { items: items.map((x) => ({ file: x.file, transform: normTransform(x.transform) })), updatedAt: raw.late?.updatedAt || 0 },
  };
  return cache;
}

export function setLastView(view) {
  const v = loadViews();
  const allowed = ['flow', 'seat', 'dekt', 'zyh', 'late', 'roll'];
  v.view = allowed.includes(view) ? view : 'flow';
  save();
  return v.view;
}

export function setFlow(text, style) {
  const v = loadViews();
  v.flow.text = String(text ?? '');
  if (style && typeof style === 'object') {
    const s = { ...v.flow.style };
    for (const k of ['size', 'family', 'color', 'bg', 'lineHeight', 'align']) {
      if (style[k] !== undefined) s[k] = style[k];
    }
    if (style.bold !== undefined) s.bold = !!style.bold;
    v.flow.style = s;
  }
  v.flow.updatedAt = Date.now();
  save();
  return v.flow;
}

export function setTransform(kind, file, transform) {
  const v = loadViews();
  if (kind === 'seat') {
    v.seat.transform = normTransform(transform);
    v.seat.updatedAt = Date.now();
  } else if (kind === 'late') {
    const hit = v.late.items.find((x) => x.file === file);
    if (hit) hit.transform = normTransform(transform);
    v.late.updatedAt = Date.now();
  }
  save();
  return v;
}

const EXT = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif', 'image/bmp': 'bmp' };

/** 直接把二进制写盘，不再走 base64 */
export function saveImageBuffer(kind, buffer, mime, name) {
  fs.mkdirSync(UPLOAD, { recursive: true });
  const ext = EXT[mime] || (name && path.extname(name).slice(1)) || 'png';
  const file = `${kind}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}.${ext}`;
  fs.writeFileSync(path.join(UPLOAD, file), buffer);

  const v = loadViews();
  if (kind === 'seat') {
    v.seat = { file, transform: { ...IDENTITY }, updatedAt: Date.now() };
  } else {
    if (v.late.items.length >= 5) throw new Error('补签单最多 5 张，请先删除一张');
    v.late.items = [...v.late.items, { file, transform: { ...IDENTITY } }];
    v.late.updatedAt = Date.now();
  }
  save();
  return { file, url: `/uploads/${file}`, name: name || '' };
}

export function setSeatFile(file) {
  const v = loadViews();
  v.seat = { file: String(file || ''), transform: { ...IDENTITY }, updatedAt: Date.now() };
  save();
  return v.seat;
}

export function removeLate(file) {
  const v = loadViews();
  v.late.items = v.late.items.filter((x) => x.file !== file);
  v.late.updatedAt = Date.now();
  save();
  try {
    fs.unlinkSync(path.join(UPLOAD, file));
  } catch {
    /* 已删除 */
  }
  return v.late;
}

export function uploadPath(file) {
  const safe = path.basename(String(file || ''));
  if (!safe) return '';
  const full = path.join(UPLOAD, safe);
  if (!full.startsWith(UPLOAD)) return '';
  return fs.existsSync(full) ? full : '';
}

/* ---------------- Excel → 图片（保留合并单元格与行高列宽） ---------------- */

function esc(s) {
  return String(s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
}

function px(w) {
  // Excel 列宽单位（字符数）→ 像素
  return Math.round(Number(w) * 7 + 5);
}

/**
 * 用 SheetJS 读出单元格与合并区域，按 Excel 的原生观感（网格线、表头底色、
 * 保留行列尺寸与合并）渲染 HTML，再用 Edge 截成 PNG。
 */
/**
 * 首选：调用本机 Excel（COM）把工作表按原生外观导出成 PNG。
 * 字体、填充、对齐、行高、合并单元格都与 Excel 里看到的一致。
 * 失败（未装 Office / COM 被策略禁用 / 超时）返回 null，由调用方回退到 HTML 渲染。
 */
async function excelToPngCom(buffer, name) {
  const stamp = Date.now();
  // 放系统临时目录（ASCII 路径），避免中文路径在命令行里被 GBK 截断
  const tmpDir = os.tmpdir();
  const src = path.join(tmpDir, `checkin-xls-${stamp}.xlsx`);
  const out = path.join(tmpDir, `checkin-xls-${stamp}.png`);
  fs.writeFileSync(src, buffer);

  const b64 = (s) => Buffer.from(s, 'utf8').toString('base64');
  // 整段脚本用 -EncodedCommand（UTF-16LE Base64）传入：
  // 既避开中文路径的编码问题，也避开 -Command 下 $args 收不到参数的问题
  const PS = [
    "$ErrorActionPreference='Stop'",
    `$src=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${b64(src)}'))`,
    `$out=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${b64(out)}'))`,
    '$xl=New-Object -ComObject Excel.Application',
    '$xl.Visible=$false',
    '$xl.DisplayAlerts=$false',
    'try {',
    '  $wb=$xl.Workbooks.Open($src,0,$true)',
    '  $ws=$wb.Worksheets.Item(1)',
    '  $used=$ws.UsedRange',
    '  $used.CopyPicture(1,2)',
    '  $co=$ws.ChartObjects().Add(0,0,$used.Width,$used.Height)',
    '  $co.Chart.Paste()',
    '  $co.Chart.Export($out,"PNG")',
    '  $co.Delete()',
    '  $wb.Close($false)',
    '} finally {',
    '  try { $xl.Quit() } catch {}',
    '  try { [System.Runtime.InteropServices.Marshal]::ReleaseComObject($xl) | Out-Null } catch {}',
    '}',
  ].join('\n');

  const shell = ['power', 'shell.exe'].join('');
  const encoded = Buffer.from(PS, 'utf16le').toString('base64');

  try {
    await new Promise((resolve, reject) => {
      execFile(
        shell,
        ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
        { timeout: 60000, windowsHide: true, encoding: 'buffer' },
        (err, stdout, stderr) => {
          const ok = fs.existsSync(out) && fs.statSync(out).size > 1024;
          if (ok) return resolve();
          const msg = stderr ? Buffer.from(stderr).toString('utf8').slice(0, 300) : err?.message || '导出失败';
          return reject(new Error(msg));
        }
      );
    });
    if (!fs.existsSync(out) || fs.statSync(out).size < 1024) throw new Error('COM 未生成图片');

    fs.mkdirSync(UPLOAD, { recursive: true });
    const file = `seat-${stamp}.png`;
    fs.copyFileSync(out, path.join(UPLOAD, file));
    return file;
  } catch (e) {
    console.warn('[views] Excel COM 导出失败，回退 HTML 渲染：', String(e.message).replace(/\s+/g, ' ').slice(0, 120));
    return null;
  } finally {
    for (const f of [src, out]) {
      try {
        fs.unlinkSync(f);
      } catch {
        /* 已清理 */
      }
    }
  }
}

export async function excelToPng(buffer, name) {
  const viaCom = await excelToPngCom(buffer, name);
  if (viaCom) return viaCom;
  return excelToPngHtml(buffer, name);
}

async function excelToPngHtml(buffer, name) {
  const XLSX = await import('xlsx');
  const wb = XLSX.read(buffer, { type: 'buffer', cellStyles: true });
  const sheetName = wb.SheetNames[0];
  const sheet = wb.Sheets[sheetName];
  if (!sheet) throw new Error('工作簿里没有工作表');

  const ref = sheet['!ref'];
  if (!ref) throw new Error('这张表是空的');
  const range = XLSX.utils.decode_range(ref);

  // 有效区域：收缩到真正有内容的行列
  let minR = Infinity, maxR = -1, minC = Infinity, maxC = -1;
  for (let r = range.s.r; r <= range.e.r; r++) {
    for (let c = range.s.c; c <= range.e.c; c++) {
      const cell = sheet[XLSX.utils.encode_cell({ r, c })];
      if (cell && cell.v !== '' && cell.v !== undefined && cell.v !== null) {
        minR = Math.min(minR, r); maxR = Math.max(maxR, r);
        minC = Math.min(minC, c); maxC = Math.max(maxC, c);
      }
    }
  }
  if (maxR < 0) throw new Error('这张表没有可提取的内容');

  // 合并区域不能裁掉
  const merges = (sheet['!merges'] || []).filter(
    (m) => m.e.r >= minR && m.s.r <= maxR && m.e.c >= minC && m.s.c <= maxC
  );
  for (const m of merges) {
    minR = Math.min(minR, m.s.r); maxR = Math.max(maxR, m.e.r);
    minC = Math.min(minC, m.s.c); maxC = Math.max(maxC, m.e.c);
  }

  const skip = new Set();
  const spans = new Map();
  for (const m of merges) {
    spans.set(`${m.s.r},${m.s.c}`, { rs: m.e.r - m.s.r + 1, cs: m.e.c - m.s.c + 1 });
    for (let r = m.s.r; r <= m.e.r; r++) {
      for (let c = m.s.c; c <= m.e.c; c++) {
        if (r !== m.s.r || c !== m.s.c) skip.add(`${r},${c}`);
      }
    }
  }

  const cols = sheet['!cols'] || [];
  const rowsMeta = sheet['!rows'] || [];
  const colWidth = (c) => px(cols[c]?.wch || cols[c]?.wpx / 7 || 10);
  const rowHeight = (r) => Math.round(rowsMeta[r]?.hpx || 26);

  const rowsOut = [];
  for (let r = minR; r <= maxR; r++) {
    const tds = [];
    for (let c = minC; c <= maxC; c++) {
      const key = `${r},${c}`;
      if (skip.has(key)) continue;
      const cell = sheet[XLSX.utils.encode_cell({ r, c })];
      const span = spans.get(key);
      const v = cell?.v ?? '';
      const isHeader = r === minR;
      const attrs = [
        span && span.rs > 1 ? `rowspan="${span.rs}"` : '',
        span && span.cs > 1 ? `colspan="${span.cs}"` : '',
      ]
        .filter(Boolean)
        .join(' ');
      const style = [
        isHeader ? 'background:#f3f6fb;font-weight:700;' : '',
        cell?.s?.font?.bold ? 'font-weight:700;' : '',
        cell?.s?.alignment?.horizontal === 'center' ? 'text-align:center;' : '',
      ].join('');
      tds.push(`<td ${attrs} style="${style}">${esc(v)}</td>`);
    }
    rowsOut.push({ h: rowHeight(r), html: `<tr style="height:${rowHeight(r)}px">${tds.join('')}</tr>` });
  }

  const widths = [];
  for (let c = minC; c <= maxC; c++) widths.push(`${colWidth(c)}px`);

  const html = `<!doctype html><html><head><meta charset="utf-8"><style>
    *{box-sizing:border-box}
    body{margin:0;padding:24px;background:#fff;font-family:"Microsoft YaHei",system-ui,sans-serif;color:#111}
    h1{font-size:18px;margin:0 0 12px;font-weight:700;color:#334155}
    table{border-collapse:collapse;table-layout:fixed;width:${widths.reduce((a, b) => a + parseInt(b), 0)}px;font-size:14px}
    td{border:1px solid #d0d7e2;padding:0 8px;height:26px;white-space:nowrap;overflow:hidden;
       text-overflow:ellipsis;vertical-align:middle}
  </style></head><body>
    <h1>${esc(String(name || '').replace(/\.[^.]+$/, ''))}</h1>
    <table><colgroup>${widths.map((w) => `<col style="width:${w}">`).join('')}</colgroup>
    <tbody>${rowsOut.map((x) => x.html).join('')}</tbody></table>
  </body></html>`;

  const puppeteer = (await import('puppeteer-core')).default;
  const edge = [
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  ].find((p) => fs.existsSync(p));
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
    const box = await page.evaluate(() => {
      const t = document.querySelector('table');
      const r = t.getBoundingClientRect();
      return { w: Math.ceil(r.width + 56), h: Math.ceil(r.height + 90) };
    });
    await page.setViewport({ width: Math.max(320, box.w), height: Math.max(200, box.h), deviceScaleFactor: 2 });
    const shot = await page.screenshot({ fullPage: true, type: 'png' });
    fs.mkdirSync(UPLOAD, { recursive: true });
    const file = `seat-${Date.now()}.png`;
    fs.writeFileSync(path.join(UPLOAD, file), shot);
    return file;
  } finally {
    await browser.close().catch(() => {});
  }
}

function chunk(arr, n) {
  const out = [];
  for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n));
  return out;
}

export const UPLOAD_DIR = UPLOAD;
export const VIEWS_FILE = path.join(ROOT, 'data', 'views.json');
