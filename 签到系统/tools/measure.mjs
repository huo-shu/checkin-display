import fs from 'node:fs';
import puppeteer from 'puppeteer-core';

const EDGE = [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
].find((p) => fs.existsSync(p));

const browser = await puppeteer.launch({ executablePath: EDGE, headless: 'new', args: ['--hide-scrollbars'] });
const page = await browser.newPage();
await page.setViewport({ width: 1920, height: 1080, deviceScaleFactor: 2 });
await page.goto('http://127.0.0.1:7801/display', { waitUntil: 'domcontentloaded' });
await new Promise((r) => setTimeout(r, 2500));

const metrics = await page.evaluate(() => {
  const ol = document.getElementById('people');
  const rows = [...document.querySelectorAll('.row')];
  return {
    olClient: ol.clientWidth,
    olScroll: ol.scrollWidth,
    rowW: rows[0]?.getBoundingClientRect().width,
    noRight: rows[0]?.querySelector('.no')?.getBoundingClientRect().right,
    panelRight: document.querySelector('.list-pane').getBoundingClientRect().right,
    overflow: rows.filter((r) => r.scrollWidth > r.clientWidth + 1).length,
    count: rows.length,
  };
});
console.log(JSON.stringify(metrics, null, 2));

const panel = await page.$('.list-pane');
await panel.screenshot({ path: 'data/panel.png' });
await browser.close();
