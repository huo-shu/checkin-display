import puppeteer from 'puppeteer-core';
import os from 'node:os';
import path from 'node:path';

const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const URL = 'https://auth.ncist.edu.cn/authserver/login?service=http://dekt.ncist.edu.cn/cas';

const browser = await puppeteer.launch({
  executablePath: EDGE,
  headless: 'new',
  userDataDir: path.join(os.tmpdir(), 'cas-' + Date.now()),
  args: ['--no-first-run', '--no-default-browser-check', '--window-size=1440,900'],
});
const page = await browser.newPage();
await page.setViewport({ width: 1440, height: 900 });
await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 45000 }).catch((e) => console.log('goto:', e.message));
await new Promise((r) => setTimeout(r, 3000));
console.log('url:', page.url());
console.log('title:', await page.title());

const info = await page.evaluate(() => {
  const desc = (el) => ({
    tag: el.tagName,
    id: el.id,
    name: el.name,
    type: el.type,
    cls: (el.className || '').toString().slice(0, 60),
    ph: el.placeholder || '',
    visible: !!(el.offsetWidth || el.offsetHeight),
    value: (el.value || '').slice(0, 3) + ((el.value || '').length > 3 ? '…' : ''),
  });
  const inputs = [...document.querySelectorAll('input')].map(desc);
  const iframes = [...document.querySelectorAll('iframe')].map((f) => ({ id: f.id, name: f.name, src: (f.src || '').slice(0, 80) }));
  const forms = [...document.querySelectorAll('form')].map((f) => ({ id: f.id, name: f.name, action: (f.action || '').slice(0, 80) }));
  const tabs = [...document.querySelectorAll('[class*=tab], [class*=switch]')]
    .map((e) => (e.innerText || '').trim())
    .filter((t) => t && t.length < 20)
    .slice(0, 10);
  return { inputs, iframes, forms, tabs, bodyText: (document.body.innerText || '').replace(/\s+/g, ' ').slice(0, 400) };
});
console.log(JSON.stringify(info, null, 1));

await page.screenshot({ path: 'data/cas-login.png' });
await browser.close();

// ---- 追加：测试两种填充方式是否真的写进去 ----
const page2 = await (await puppeteer.launch({
  executablePath: EDGE,
  headless: 'new',
  userDataDir: path.join(os.tmpdir(), 'cas2-' + Date.now()),
})).newPage();
await page2.setViewport({ width: 1440, height: 900 });
await page2.goto(URL, { waitUntil: 'domcontentloaded', timeout: 45000 }).catch(() => {});
await new Promise((r) => setTimeout(r, 2500));

const viaValue = await page2.evaluate(() => {
  const u = document.querySelector('#username');
  const pw = document.querySelector('#password');
  u.value = 'testuser';
  pw.value = 'testpass';
  return { u: u.value, p: pw.value };
});
await new Promise((r) => setTimeout(r, 800));
const afterValue = await page2.evaluate(() => ({
  u: document.querySelector('#username').value,
  p: document.querySelector('#password').value,
}));
console.log('evaluate 赋值:', JSON.stringify(viaValue), '→ 800ms 后:', JSON.stringify(afterValue));

await page2.type('#username', 'typeduser', { delay: 20 }).catch((e) => console.log('type u err', e.message));
await page2.type('#password', 'typedpass', { delay: 20 }).catch((e) => console.log('type p err', e.message));
const afterType = await page2.evaluate(() => ({
  u: document.querySelector('#username').value,
  p: document.querySelector('#password').value,
}));
console.log('真实键盘输入后:', JSON.stringify(afterType));
await page2.screenshot({ path: 'data/cas-filled.png' });
await page2.browser().close();
