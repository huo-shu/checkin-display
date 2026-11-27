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

const BASE = ['server', 'web', 'config.json', 'package.json', 'package-lock.json', 'README.md', 'start.bat', '.env.example'];
const FULL_ONLY = ['node_modules', 'runtime/node'];

const TEXT_EXT = new Set(['.js', '.mjs', '.cjs', '.json', '.md', '.html', '.css', '.bat', '.cmd', '.txt', '.yml', '.yaml']);

// Git Bash 里的 GNU tar 不支持 zip；这里固定用 Windows 自带的 bsdtar
const TAR = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');

function mb(n) {
  return (n / 1048576).toFixed(1) + ' MB';
}

/**
 * 发布包里不带上开发机绑定的活动：换一台电脑应显示「未绑定」，
 * 由现场登录后重新选择，避免拿到上一场的活动 ID 去读数据。
 * 同时递归删掉任何像凭据的键，防止以后加字段时把账号带出去。
 */
const SECRET_KEY = /^(user|username|pass|password|pwd|account|credential|token|cookie)$/i;

function scrub(value) {
  if (Array.isArray(value)) return value.map(scrub);
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (SECRET_KEY.test(k)) continue;
      out[k] = scrub(v);
    }
    return out;
  }
  return value;
}

function writeSanitizedConfig() {
  const raw = JSON.parse(fs.readFileSync(path.join(APP, 'config.json'), 'utf8'));
  const cfg = scrub(raw);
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

/* ---------------- 打包前的账号泄漏检查 ---------------- */

function walkFiles(target) {
  const out = [];
  const st = fs.statSync(target);
  if (!st.isDirectory()) return [target];
  for (const e of fs.readdirSync(target, { withFileTypes: true })) {
    const p = path.join(target, e.name);
    if (e.isDirectory()) out.push(...walkFiles(p));
    else if (e.isFile()) out.push(p);
  }
  return out;
}

/**
 * 收集开发机上真实存在的平台账号（data/credentials.json），
 * 再逐个扫描即将打包的文本文件。命中任意账号/密码即中止打包。
 * 另外拦掉 data/、.local、credentials.json 这类路径和手机号形态的字符串。
 */
function assertNoAccounts(items, checkPhone = true) {
  const secrets = new Set();
  const credFile = path.join(APP, 'data', 'credentials.json');
  try {
    const db = JSON.parse(fs.readFileSync(credFile, 'utf8'));
    for (const kind of ['zyh', 'dekt']) {
      for (const c of db[kind] || []) {
        for (const v of [c.user, c.pass]) {
          const s = String(v || '').trim();
          if (s.length >= 4) secrets.add(s);
        }
      }
    }
  } catch {
    /* 没有开发机账号时只做形态检查 */
  }

  const badPath = [];
  const hits = [];
  for (const rel of items) {
    if (/(^|[\\/])(data|\.local)([\\/]|$)/.test(rel) || /(^|[\\/])credentials\.json$/i.test(rel) || /(^|[\\/])\.env$/i.test(rel)) {
      badPath.push(rel);
    }
    for (const file of walkFiles(path.join(APP, rel))) {
      if (!TEXT_EXT.has(path.extname(file).toLowerCase())) continue;
      const text = fs.readFileSync(file, 'utf8');
      const where = path.relative(APP, file);
      for (const s of secrets) {
        if (text.includes(s)) hits.push(`${where} 含账号或密码`);
      }
      if (checkPhone && /\b1[3-9]\d{9}\b/.test(text)) hits.push(`${where} 含手机号形态字符串`);
    }
  }

  const all = [...new Set([...badPath.map((p) => `${p} 属于账号数据路径`), ...hits])];
  if (all.length) {
    throw new Error('打包内容疑似包含账号，已中止：\n  - ' + all.slice(0, 10).join('\n  - '));
  }
}

function build(kind, items) {
  const name = `checkin-display-${kind === 'min' ? 'min' : 'full'}-v${version}.zip`;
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
  assertNoAccounts(BASE, true);
  assertNoAccounts(FULL_ONLY, false);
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
