/**
 * 探测志愿汇「签到管理 → 签到活动」列表的真实接口。
 * 只做登录 + 打开菜单 + 旁听页面自己发出的请求，不点任何提交按钮。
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
  userDataDir: path.join(os.tmpdir(), 'zyhsign-' + Date.now()),
  args: ['--no-first-run', '--no-default-browser-check'],
});
const page = await browser.newPage();
await page.setViewport({ width: 1600, height: 950 });
page.on('dialog', async (d) => {
  console.log('dialog:', d.message());
  await d.dismiss().catch(() => {});
});

const hits = [];
page.on('response', async (res) => {
  const u = res.url();
  if (!/\.do(\?|$)/.test(u) || /\.(js|css|png|jpg|gif)/.test(u)) return;
  let len = 0;
  let head = '';
  try {
    const t = await res.text();
    len = t.length;
    head = t.slice(0, 160).replace(/\s+/g, ' ');
  } catch {
    /* 二进制或已释放 */
  }
  hits.push({ url: u.replace(BASE, ''), status: res.status(), len, head });
});

await page.goto(BASE + '/', { waitUntil: 'domcontentloaded', timeout: 45000 }).catch(() => {});
await page.waitForSelector('#loginName', { timeout: 15000 }).catch(() => {});
if (await page.$('#loginName')) {
  await page.type('#loginName', cred.user, { delay: 15 });
  await page.type('#loginPWD', cred.pass, { delay: 15 });
  await page.evaluate(() => {
    const cb = document.getElementById('xuzhi');
    if (cb) cb.checked = true;
  });
  const btn = await page.$('input[onclick*="doSubmit"]');
  await btn.click().catch(() => {});
  const t0 = Date.now();
  while (Date.now() - t0 < 25000 && /\/login\//.test(page.url()) === false === false) {
    if (!/\/login\//.test(page.url())) break;
    await new Promise((r) => setTimeout(r, 500));
  }
  await new Promise((r) => setTimeout(r, 3000));
}
console.log('after login url:', page.url());

// 找菜单里和签到相关的入口
const menus = await page.evaluate(() => {
  const out = [];
  for (const a of document.querySelectorAll('a, li, span')) {
    const t = (a.innerText || '').trim();
    if (!t || t.length > 12) continue;
    if (!/签到/.test(t)) continue;
    out.push({ tag: a.tagName, text: t, href: a.getAttribute('href') || '', onclick: (a.getAttribute('onclick') || '').slice(0, 80), cls: (a.className || '').toString().slice(0, 40) });
  }
  return out;
});
console.log('签到菜单:', JSON.stringify(menus.slice(0, 10), null, 1));

await page.screenshot({ path: 'data/zyh-main.png' });
console.log('--- 本轮已捕获的 .do 请求 ---');
for (const h of hits.slice(-25)) console.log(h.status, h.len, h.url, '|', h.head.slice(0, 90));

fs.writeFileSync('data/zyh-probe.json', JSON.stringify({ url: page.url(), menus, hits }, null, 2), 'utf8');
await browser.close();
