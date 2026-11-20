#!/usr/bin/env node
/**
 * 下载 Node.js LTS 免安装版到 签到系统/runtime/node。
 *
 *   node devtools/fetch-node.mjs            # 取当前最新 LTS
 *   node devtools/fetch-node.mjs --major=22 # 指定大版本
 *
 * 产物不进入 Git（见根目录 .gitignore），只用于打「完整包」。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP = path.resolve(HERE, '..', '签到系统');
const RUNTIME = path.join(APP, 'runtime');
const TARGET = path.join(RUNTIME, 'node');

const arg = process.argv.find((a) => a.startsWith('--major='));
const major = arg ? arg.split('=')[1] : '';

const INDEX = 'https://nodejs.org/dist/index.json';

function pick(list) {
  const lts = list.filter((x) => x.lts);
  const pool = major ? lts.filter((x) => x.version.startsWith(`v${major}.`)) : lts;
  if (!pool.length) throw new Error(`没有找到 v${major} 的 LTS 版本`);
  return pool[0];
}

async function download(url, dest) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`下载失败 ${res.status} ${url}`);
  const buf = Buffer.from(await res.arrayBuffer());
  fs.writeFileSync(dest, buf);
  return buf.length;
}

async function main() {
  console.log('[1/4] 读取版本清单…');
  const list = await (await fetch(INDEX)).json();
  const hit = pick(list);
  const zipName = `node-${hit.version}-win-x64.zip`;
  const url = `https://nodejs.org/dist/${hit.version}/${zipName}`;
  console.log(`      ${hit.version} (${hit.lts}) ${hit.date}`);

  const tmp = path.join(os.tmpdir(), zipName);
  console.log('[2/4] 下载…');
  const size = await download(url, tmp);
  console.log(`      ${(size / 1048576).toFixed(1)} MB → ${tmp}`);

  console.log('[3/4] 解压…');
  fs.mkdirSync(RUNTIME, { recursive: true });
  execFileSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', `Expand-Archive -LiteralPath '${tmp}' -DestinationPath '${RUNTIME}' -Force`],
    { stdio: 'inherit' }
  );

  const extracted = path.join(RUNTIME, `node-${hit.version}-win-x64`);
  if (!fs.existsSync(path.join(extracted, 'node.exe'))) throw new Error('解压后没有 node.exe');
  fs.rmSync(TARGET, { recursive: true, force: true });
  fs.renameSync(extracted, TARGET);
  fs.rmSync(tmp, { force: true });

  console.log('[4/4] 校验…');
  const ver = execFileSync(path.join(TARGET, 'node.exe'), ['-v'], { encoding: 'utf8' }).trim();
  console.log(`      完成：${TARGET} → ${ver}`);
}

main().catch((e) => {
  console.error('失败：', e.message);
  process.exit(1);
});
