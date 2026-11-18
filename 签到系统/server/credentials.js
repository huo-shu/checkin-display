import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './paths.js';

/**
 * 平台账号密码。
 *
 * 为什么放在服务端而不是让操作人输入：管理后台的账密不应该出现在大屏操作人面前。
 * 文件沿用工作区既有的 .local/*.txt（第一行账号、第二行密码），不写进 config、不返回给前端。
 */

const FILES = {
  zyh: '志愿汇账号密码.txt',
  dekt: '第二课堂账号密码.txt',
};

function candidateDirs() {
  return [path.join(ROOT, '.local'), path.join(ROOT, '..', '.local'), path.join(ROOT, '..', '..', '.local')];
}

export function loadCred(kind) {
  const name = FILES[kind];
  if (!name) return null;
  for (const dir of candidateDirs()) {
    const file = path.join(dir, name);
    try {
      if (!fs.existsSync(file)) continue;
      const lines = fs
        .readFileSync(file, 'utf8')
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean);
      if (lines.length >= 2) return { user: lines[0], pass: lines[1], file };
    } catch {
      /* 读不到就换下一个目录 */
    }
  }
  return null;
}

export function hasCred(kind) {
  return !!loadCred(kind);
}
