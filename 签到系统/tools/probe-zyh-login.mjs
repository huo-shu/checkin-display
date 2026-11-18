import puppeteer from 'puppeteer-core';
import os from 'node:os';
import path from 'node:path';

const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const dir = path.join(os.tmpdir(), 'zyh-probe-' + Date.now());

const browser = await puppeteer.launch({
  executablePath: EDGE,
  headless: 'new',
  userDataDir: dir,
  args: ['--no-first-run', '--no-default-browser-check'],
});
const page = await browser.newPage();
await page.goto('https://vms.zyh365.com/login/login.do', { waitUntil: 'domcontentloaded', timeout: 45000 }).catch((e) => console.log('goto:', e.message));
await new Promise((r) => setTimeout(r, 2500));
console.log('url:', page.url());
console.log('title:', await page.title());

const info = await page.evaluate(() => {
  const out = { inputs: [], buttons: [], forms: [] };
  for (const el of document.querySelectorAll('input')) {
    out.inputs.push({
      tag: 'input',
      id: el.id,
      name: el.name,
      type: el.type,
      placeholder: el.placeholder,
      cls: el.className,
      visible: !!(el.offsetWidth || el.offsetHeight),
    });
  }
  for (const el of document.querySelectorAll('button, a, input[type=submit], input[type=button]')) {
    const t = (el.innerText || el.value || '').trim().slice(0, 20);
    if (!t) continue;
    out.buttons.push({ tag: el.tagName, id: el.id, cls: el.className, text: t, onclick: (el.getAttribute('onclick') || '').slice(0, 60) });
  }
  for (const f of document.querySelectorAll('form')) out.forms.push({ id: f.id, name: f.name, action: f.action });
  return out;
});
console.log(JSON.stringify(info, null, 1));

// 顺便看看页面上是否有明文函数名
const fns = await page.evaluate(() =>
  Object.keys(window).filter((k) => /login|submit|check/i.test(k)).slice(0, 20)
);
console.log('window fns:', fns.join(', '));

await browser.close();
