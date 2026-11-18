/**
 * 第二课堂接口诊断（只读）。
 *
 * 不直接用 puppeteer.launch，因为 profile 里残留 lockfile 时它会拒绝启动；
 * 改为直接拉起 Edge 并开调试端口，再 connect 上去。这样也能顺手验证“已有浏览器实例”的场景。
 *
 *   node tools/diag-dekt.mjs [activityId]
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import puppeteer from 'puppeteer-core';
import { DATA } from '../server/paths.js';

const EDGE = [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
].find((p) => fs.existsSync(p));

const ORIGIN = 'http://dekt.ncist.edu.cn';
const ACTIVITY_ID = process.argv[2] || '71121247D66A454FA09C7BE621CAF264';
const PORT = Number(process.env.DIAG_PORT) || 9333;
const PROFILE = process.env.DIAG_PROFILE || `${DATA}/browser-profile`;

const child = spawn(
  EDGE,
  [
    `--user-data-dir=${PROFILE}`,
    `--remote-debugging-port=${PORT}`,
    '--headless=new',
    '--no-first-run',
    '--no-default-browser-check',
    `--unsafely-treat-insecure-origin-as-secure=${ORIGIN}`,
    '--disable-features=BlockInsecurePrivateNetworkRequests',
    'about:blank',
  ],
  { stdio: 'ignore' }
);

async function waitPort(ms = 20000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    try {
      const r = await fetch(`http://127.0.0.1:${PORT}/json/version`);
      if (r.ok) return true;
    } catch {
      /* 还没起来 */
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  return false;
}

if (!(await waitPort())) {
  console.log('浏览器没起来');
  child.kill();
  process.exit(1);
}

const browser = await puppeteer.connect({ browserURL: `http://127.0.0.1:${PORT}`, defaultViewport: null });
const page = await browser.newPage();
await page.goto(`${ORIGIN}/sys/stu/activity`, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch((e) => console.log('goto:', e.message));
console.log('落地页:', page.url());

if (/authserver|\/login|\/cas/i.test(page.url())) {
  console.log('\n!! 未登录（会话已过期）');
  await browser.close();
  child.kill();
  process.exit(0);
}

const call = (path, params) =>
  page.evaluate(
    async (u, body) => {
      const r = await fetch(u, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8', 'X-Requested-With': 'XMLHttpRequest' },
        body,
        credentials: 'include',
      });
      const t = await r.text();
      return { status: r.status, ct: r.headers.get('content-type'), len: t.length, text: t };
    },
    ORIGIN + path,
    new URLSearchParams(params).toString()
  );

const list = await call('/sys/activity/list', { page: '1', pagesize: '20' });
console.log('\n=== /sys/activity/list ===', list.status, list.ct, list.len);
try {
  const json = JSON.parse(list.text);
  const arr = json.rows || json.data?.rows || json.data?.list || json.list || (Array.isArray(json) ? json : []);
  console.log('顶层键:', Object.keys(json).join(', '));
  console.log('记录数:', arr.length);
  console.log('首条记录:', JSON.stringify(arr[0], null, 1)?.slice(0, 1200));
} catch {
  console.log(list.text.slice(0, 400));
}

const signup = await call('/sys/activitysignup/list', {
  activity_id: ACTIVITY_ID,
  sortname: 'student_code',
  sortorder: 'asc',
  page: '1',
  pagesize: '500',
});
console.log('\n=== /sys/activitysignup/list ===', signup.status, signup.ct, signup.len);
try {
  const json = JSON.parse(signup.text);
  const arr = json.rows || json.data?.rows || json.data?.list || json.list || (Array.isArray(json) ? json : []);
  console.log('顶层键:', Object.keys(json).join(', '), '| total=', json.total);
  console.log('记录数:', arr.length);
  console.log('首条记录:', JSON.stringify(arr[0], null, 1)?.slice(0, 1200));
} catch {
  console.log(signup.text.slice(0, 400));
}

const img = await page.evaluate(async (u) => {
  const r = await fetch(u, { credentials: 'include' });
  const ct = r.headers.get('content-type') || '';
  const b = await r.blob();
  return { status: r.status, ct, size: b.size };
}, `${ORIGIN}/sys/activity/erCodeImg?id=${ACTIVITY_ID}&v=${Date.now()}`);
console.log('\n=== /sys/activity/erCodeImg ===', img.status, img.ct, img.size + ' bytes');

await browser.close();
child.kill();
