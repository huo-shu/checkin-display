#!/usr/bin/env node
/**
 * 打两个发布包（同一份软件，只是内容不同）：
 *
 *   dist/签到大屏-最小包-vX.zip   源码 + 配置 + 启动脚本，目标机需装 Node 18+
 *   dist/签到大屏-完整包-vX.zip   额外带 node_modules 与 runtime/node，解压即用
 *
 * 用法：node devtools/pack.mjs
 * 前置：完整包需要先执行 node devtools/fetch-node.mjs 下载便携 Node。
 *
 * 实现说明：直接用 bsdtar 从软件目录取文件，不先复制到临时目录。
 * 一是快，二是避免在项目里产生上万文件的中间目录（批量删除会被安全策略拦下）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WORKSPACE = path.resolve(HERE, '..');
const APP = path.join(WORKSPACE, '签到系统');
const DIST = path.join(WORKSPACE, 'dist');
const TMP = path.join(DIST, '.config');

const pkg = JSON.parse(fs.readFileSync(path.join(APP, 'package.json'), 'utf8'));
const version = pkg.version || '0.0.0';

const BASE = ['server', 'web', 'config.json', 'package.json', 'package-lock.json', 'README.md', 'start.bat'];
const FULL_ONLY = ['node_modules', 'runtime/node'];

// Git Bash 里的 GNU tar 不支持 zip；这里固定用 Windows 自带的 bsdtar
const TAR = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');

function mb(n) {
  return (n / 1048576).toFixed(1) + ' MB';
}

/**
 * 发布包里不带上开发机绑定的活动：换一台电脑应显示「未绑定」，
 * 由现场登录后重新选择，避免拿到上一场的活动 ID 去读数据。
 */
function writeSanitizedConfig() {
  const cfg = JSON.parse(fs.readFileSync(path.join(APP, 'config.json'), 'utf8'));
  if (cfg.activity) {
    cfg.activity.name = '';
    cfg.activity.date = '';
    cfg.activity.venue = '';
  }
  for (const s of cfg.stages || []) {
    if (!s.config) continue;
    for (const k of ['activityId', 'activityTitle', 'activityName', 'activityCode', 'manualCode']) {
      if (k in s.config) s.config[k] = '';
    }
  }
  fs.mkdirSync(TMP, { recursive: true });
  fs.writeFileSync(path.join(TMP, 'config.json'), JSON.stringify(cfg, null, 2) + '\n', 'utf8');
}

function build(kind, items) {
  const name = `签到大屏-${kind === 'min' ? '最小包' : '完整包'}-v${version}.zip`;
  const out = path.join(DIST, name);
  fs.rmSync(out, { force: true });

  // 前两组 -C 分别指向软件目录与已清洗的配置目录
  const args = ['-a', '-c', '-f', out, '-C', APP, ...items, '-C', TMP, 'config.json'];
  execFileSync(TAR, args, { stdio: 'inherit' });

  if (!fs.existsSync(out) || fs.statSync(out).size < 1024) throw new Error('压缩包没有生成');

  // 校验：能完整列出条目，且关键文件都在（防止中途被杀留下半截包）
  const raw = execFileSync(TAR, ['-tf', out], { encoding: 'utf8', maxBuffer: 128 * 1024 * 1024 });
  const entries = raw.replace(/\r/g, '').split('\n').filter(Boolean);
  const must = ['server/index.js', 'web/app.html', 'start.bat', 'config.json'];
  if (kind === 'full') must.push('node_modules/puppeteer-core/package.json', 'runtime/node/node.exe');
  const missing = must.filter((m) => !entries.includes(m));
  if (missing.length) throw new Error('压缩包缺少：' + missing.join(', '));

  console.log(`  ${name}  ${mb(fs.statSync(out).size)}  ${entries.length} 项`);
}

function main() {
  if (!fs.existsSync(path.join(APP, 'node_modules', 'puppeteer-core'))) {
    throw new Error('node_modules 不完整，请先在 签到系统 目录执行 npm install');
  }
  if (!fs.existsSync(path.join(APP, 'runtime', 'node', 'node.exe'))) {
    throw new Error('缺少 runtime/node，请先执行 node devtools/fetch-node.mjs');
  }
  if (!fs.existsSync(TAR)) throw new Error('系统缺少 tar.exe，无法打包（需要 Windows 10 1803 以上）');

  fs.mkdirSync(DIST, { recursive: true });
  writeSanitizedConfig();
  console.log(`打包 v${version}`);

  build('min', BASE);
  build('full', [...BASE, ...FULL_ONLY]);

  fs.rmSync(TMP, { recursive: true, force: true });
  console.log('完成，输出目录：' + DIST);
}

try {
  main();
} catch (e) {
  console.error('打包失败：' + e.message);
  process.exit(1);
}
