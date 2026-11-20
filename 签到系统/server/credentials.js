import fs from 'node:fs';
import path from 'node:path';
import { DATA, ROOT } from './paths.js';

/**
 * 平台账号密码（可多条）。
 *
 * 为什么放在服务端：管理后台的账密不应该出现在大屏操作人面前。
 * 存储：data/credentials.json，结构
 *   { "zyh": [{ id, name, user, pass, active }], "dekt": [...] }
 * 首次运行会从工作区既有的 .local/*.txt（第一行账号、第二行密码）种入一条。
 *
 * name 是给人看的标签（谁在用这个号），user/pass 才是登录凭据。
 */

const FILE = path.join(DATA, 'credentials.json');
const LEGACY = {
  zyh: '志愿汇账号密码.txt',
  dekt: '第二课堂账号密码.txt',
};

function newId() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}

function legacyDirs() {
  return [path.join(ROOT, '.local'), path.join(ROOT, '..', '.local'), path.join(ROOT, '..', '..', '.local')];
}

function seedFromLegacy() {
  const out = { zyh: [], dekt: [] };
  for (const kind of Object.keys(LEGACY)) {
    for (const dir of legacyDirs()) {
      const f = path.join(dir, LEGACY[kind]);
      try {
        if (!fs.existsSync(f)) continue;
        const lines = fs
          .readFileSync(f, 'utf8')
          .split(/\r?\n/)
          .map((s) => s.trim())
          .filter(Boolean);
        if (lines.length >= 2) {
          out[kind].push({
            id: newId(),
            name: kind === 'zyh' ? '志愿汇管理员' : '第二课堂管理员',
            user: lines[0],
            pass: lines[1],
            active: true,
          });
          break;
        }
      } catch {
        /* 换下一个目录 */
      }
    }
  }
  return out;
}

let cache = null;

function save() {
  try {
    fs.mkdirSync(DATA, { recursive: true });
    fs.writeFileSync(FILE, JSON.stringify(cache, null, 2), 'utf8');
  } catch (e) {
    console.error('[credentials] 写入失败：', e.message);
  }
}

function load() {
  if (cache) return cache;
  try {
    if (fs.existsSync(FILE)) {
      const raw = JSON.parse(fs.readFileSync(FILE, 'utf8'));
      cache = { zyh: Array.isArray(raw.zyh) ? raw.zyh : [], dekt: Array.isArray(raw.dekt) ? raw.dekt : [] };
      return cache;
    }
  } catch {
    /* 损坏则重新种入 */
  }
  cache = seedFromLegacy();
  save();
  return cache;
}

function normalize(kind) {
  const key = String(kind || '');
  if (!/^(zyh|dekt)$/.test(key)) throw new Error('未知平台：' + key);
  return key;
}

/** 自动登录时取「当前启用」的那条 */
export function loadCred(kind) {
  const list = load()[normalize(kind)] || [];
  const hit = list.find((x) => x.active) || list[0];
  if (!hit || !hit.user) return null;
  return { user: hit.user, pass: hit.pass, name: hit.name || '', id: hit.id };
}

export function hasCred(kind) {
  return !!loadCred(kind);
}

export function listCreds() {
  const db = load();
  return { zyh: db.zyh.map((x) => ({ ...x })), dekt: db.dekt.map((x) => ({ ...x })) };
}

export function upsertCred(kind, { id, name, user, pass }) {
  const key = normalize(kind);
  const db = load();
  const list = db[key];
  const clean = {
    name: String(name || '').trim() || '未命名',
    user: String(user || '').trim(),
    pass: String(pass || ''),
  };
  if (!clean.user) throw new Error('账号不能为空');

  if (id) {
    const hit = list.find((x) => x.id === id);
    if (!hit) throw new Error('账号不存在');
    hit.name = clean.name;
    hit.user = clean.user;
    // 密码留空表示不修改，避免编辑时把密码洗掉
    if (clean.pass) hit.pass = clean.pass;
  } else {
    list.push({ id: newId(), ...clean, active: list.length === 0 });
  }
  if (!list.some((x) => x.active) && list.length) list[0].active = true;
  save();
  return listCreds();
}

export function deleteCred(kind, id) {
  const key = normalize(kind);
  const db = load();
  const list = db[key];
  const idx = list.findIndex((x) => x.id === id);
  if (idx < 0) throw new Error('账号不存在');
  const wasActive = list[idx].active;
  list.splice(idx, 1);
  if (wasActive && list.length) list[0].active = true;
  save();
  return listCreds();
}

export function setActiveCred(kind, id) {
  const key = normalize(kind);
  const list = load()[key];
  if (!list.some((x) => x.id === id)) throw new Error('账号不存在');
  for (const x of list) x.active = x.id === id;
  save();
  return listCreds();
}

/**
 * 导出账号表（含明文密码，仅用于换电脑时搬迁）。
 * 不导出内部 id：导入端重新分配，避免两处 id 撞车。
 */
export function exportCreds() {
  const db = load();
  const dump = (list) => list.map((x) => ({ name: x.name || '', user: x.user, pass: x.pass || '', active: !!x.active }));
  return {
    app: 'checkin-display',
    version: 1,
    exportedAt: new Date().toISOString(),
    zyh: dump(db.zyh),
    dekt: dump(db.dekt),
  };
}

/**
 * 导入账号表：按「平台 + 账号」去重。
 * 已存在则更新备注与密码（密码为空则保留原值），不存在则追加。
 */
export function importCreds(payload) {
  if (!payload || typeof payload !== 'object') throw new Error('文件内容不是有效的账号表');
  const db = load();
  let added = 0;
  let updated = 0;

  for (const kind of ['zyh', 'dekt']) {
    const incoming = Array.isArray(payload[kind]) ? payload[kind] : [];
    for (const raw of incoming) {
      const user = String(raw?.user || '').trim();
      if (!user) continue;
      const pass = String(raw?.pass || '');
      const name = String(raw?.name || '').trim();
      const hit = db[kind].find((x) => x.user === user);
      if (hit) {
        if (name) hit.name = name;
        if (pass) hit.pass = pass;
        updated += 1;
      } else {
        db[kind].push({ id: newId(), name: name || '未命名', user, pass, active: false });
        added += 1;
      }
    }
  }

  // 保证每个平台恰好有一条启用项
  for (const kind of ['zyh', 'dekt']) {
    const list = db[kind];
    const actives = list.filter((x) => x.active);
    if (actives.length > 1) actives.slice(1).forEach((x) => (x.active = false));
    if (list.length && !list.some((x) => x.active)) {
      const preferred = payload[kind]?.find?.((x) => x.active);
      const pick = preferred ? list.find((x) => x.user === String(preferred.user || '').trim()) : null;
      (pick || list[0]).active = true;
    }
  }

  if (!added && !updated) throw new Error('文件里没有可导入的账号');
  save();
  return { credentials: listCreds(), added, updated };
}
