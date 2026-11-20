import fs from 'node:fs';
import puppeteer from 'puppeteer-core';

/**
 * 开发用截图工具：node tools/shot.mjs http://127.0.0.1:7801/display out.png 1920 1080
 */
const [url = 'http://127.0.0.1:7801/display', out = 'data/shot.png', w = '1920', h = '1080'] = process.argv.slice(2);

const EDGE = [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
].find((p) => fs.existsSync(p));

const browser = await puppeteer.launch({
  executablePath: EDGE,
  headless: 'new',
  args: ['--hide-scrollbars', '--force-device-scale-factor=1'],
});

const page = await browser.newPage();
await page.setViewport({ width: Number(w), height: Number(h), deviceScaleFactor: 1 });
await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
await new Promise((r) => setTimeout(r, 2600));
await page.screenshot({ path: out });
console.log('saved', out);
await browser.close();
