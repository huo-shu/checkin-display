import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

/**
 * 开发用截图工具：node devtools/shot.mjs <url> <out.png> [宽] [高]
 */
const HERE = path.dirname(fileURLToPath(import.meta.url));
// devtools 不自带依赖，复用软件目录里的 node_modules
const requireFromApp = createRequire(path.resolve(HERE, '..', '签到系统', 'package.json'));
const puppeteer = requireFromApp('puppeteer-core');
const [url = 'http://127.0.0.1:7801/', out = path.resolve(HERE, '..', '签到系统', 'data', 'shot.png'), w = '1920', h = '1080'] = process.argv.slice(2);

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
