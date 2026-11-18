/**
 * 打开「签到管理 → 签到活动管理」，抓列表接口与参数。
 */
import puppeteer from 'puppeteer-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const BASE = 'https://vms.zyh365.com';
const cred = (() => {
  const f = 'C:/Users/QtNamo/Documents/Projects/验证系统/.local/志愿汇账号密码.txt';
  const l = fs.readFileSync(f, 'utf8').split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  return { user: l[0], pass: l[1] };
})();

const browser = await puppeteer.launch({
  executablePath: EDGE,
  headless: 'new',
  userDataDir: path.join(os.tmpdir(), 'zyh2-' + Date.now()),
  args: ['--no-first-run', '--no-default-browser-check'],
});
const page = await browser.newPage();
await page.setViewport({ width: 1600, height: 950 });
page.on('dialog', async (d) => d.dismiss().catch(() => {}));

const hits = [];
page.on('request', (req) => {
  if (!/\.do(\?|$)/.test(req.url())) return;
  hits.push({ phase: 'req', method: req.method(), url: req.url().replace(BASE, ''), body: (req.postData() || '').slice(0, 300) });
});
page.on('response', async (res) => {
  if (!/\.do(\?|$)/.test(res.url())) return;
  const t = await res.text().catch(() => '');
  hits.push({ phase: 'res', url: res.url().replace(BASE, ''), status: res.status(), len: t.length, head: t.slice(0, 300).replace(/\s+/g, ' ') });
});

await page.goto(BASE + '/', { waitUntil: 'domcontentloaded', timeout: 45000 }).catch(() => {});
await page.waitForSelector('#loginName', { timeout: 15000 }).catch(() => {});
await page.type('#loginName', cred.user, { delay: 15 });
await page.type('#loginPWD', cred.pass, { delay: 15 });
await page.evaluate(() => {
  const cb = document.getElementById('xuzhi');
  if (cb) cb.checked = true;
});
await (await page.$('input[onclick*="doSubmit"]')).click().catch(() => {});
for (let i = 0; i < 30; i++) {
  await new Promise((r) => setTimeout(r, 800));
  if (!/\/login\//.test(page.url())) break;
}
await new Promise((r) => setTimeout(r, 2500));
console.log('login url:', page.url());
hits.length = 0;

// 点开菜单：签到管理 → 签到活动管理
const clicked = await page.evaluate(() => {
  const items = [...document.querySelectorAll('li.ivu-menu-item, li, span, a')];
  const target = items.find((e) => (e.innerText || '').trim() === '签到活动管理');
  if (!target) return false;
  target.click();
  return true;
});
console.log('clicked menu:', clicked);
await new Promise((r) => setTimeout(r, 5000));

console.log('--- 菜单点击后的 .do 请求 ---');
for (const h of hits) {
  if (h.phase === 'req') console.log('REQ ', h.method, h.url, h.body ? '\n      body: ' + h.body : '');
  else console.log('RES ', h.status, h.len, h.url, '|', (h.head || '').slice(0, 150));
}

await page.screenshot({ path: 'data/zyh-signlist.png' });
fs.writeFileSync('data/zyh-signlist.json', JSON.stringify({ url: page.url(), hits }, null, 2), 'utf8');
await browser.close();
