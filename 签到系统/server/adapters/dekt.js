import fs from 'node:fs';
import path from 'node:path';
import { CALIB } from '../paths.js';
import { fetchInPage } from '../browser.js';
import { assertReadOnly } from '../guard.js';
import { loadCred } from '../credentials.js';

/**
 * 第二课堂适配器（只读）。
 *
 * 依据 2026-11-18 会话录制与实测：
 *  - 认证：金智 CAS，登录后回跳 dekt.ncist.edu.cn/sys/stu/activity
 *  - 名单：POST /sys/activitysignup/list
 *          activity_id=<32位> & sortname=student_code & sortorder=asc & page & pagesize
 *          列为：学号 姓名 院系 班级 报名时间 报名状态 验证状态 验证时间
 *  - 亮码：GET /sys/activity/erCodeImg?id=<32位>&v=<时间戳>
 *
 * 三个刻意的取舍：
 * 1. 不截图二维码，用页面会话把 erCodeImg 拉成 base64。亮码页靠 setTimeout 每 10 秒换图，
 *    后台标签页的定时器会被降频到分钟级，截图会拿到过期码。
 * 2. 不做自动登录。CAS 密码前端加密 + 滑块，复用持久化 profile 更稳。
 * 3. 活动列表的字段名未知，用「逐行唯一性」判定，而不是猜键名：
 *    活动名、活动 ID 在列表里必然每行不同，而「校级活动」这类字典值会重复，
 *    重复值一律不可能是标题。
 */

const HEX32 = /^[0-9A-F]{32}$/i;
const DEFAULT_HOST = 'dekt.ncist.edu.cn';

export class AuthError extends Error {
  constructor(message = '登录已过期，请重新登录第二课堂') {
    super(message);
    this.name = 'AuthError';
    this.code = 'AUTH_EXPIRED';
  }
}

function loadCalib() {
  const file = path.join(CALIB, 'dekt.json');
  if (!fs.existsSync(file)) return { file, data: {} };
  try {
    return { file, data: JSON.parse(fs.readFileSync(file, 'utf8')) };
  } catch (e) {
    return { file, data: {}, error: e.message };
  }
}

/**
 * 每次成功读到数据就留一份“结构快照”，只保留字段名和两条样例。
 * 好处：下次字段对不上时，不用再让你复现操作，我直接看 data/diag/*.json 就能定位。
 */
function snapshot(name, data) {
  try {
    const dir = path.join(CALIB, '..', 'diag');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${name}.json`), JSON.stringify({ at: new Date().toISOString(), ...data }, null, 2), 'utf8');
  } catch {
    /* 快照失败不影响主流程 */
  }
}

function pickArray(json) {
  if (Array.isArray(json)) return json;
  const cands = [json?.rows, json?.data?.rows, json?.data?.list, json?.data, json?.list, json?.records, json?.resultList];
  for (const c of cands) if (Array.isArray(c)) return c;
  // 兜底：结构再套一层（如 {data:{page:{list:[]}}}）也能找到
  return deepArray(json) || [];
}

function deepArray(node, depth = 0) {
  if (depth > 3 || !node || typeof node !== 'object') return null;
  if (Array.isArray(node)) return node.length && typeof node[0] === 'object' ? node : null;
  for (const v of Object.values(node)) {
    const r = deepArray(v, depth + 1);
    if (r) return r;
  }
  return null;
}

function pickTotal(json, fallback) {
  const n = [
    json?.totalSize,
    json?.data?.totalSize,
    json?.total,
    json?.data?.total,
    json?.count,
    json?.data?.count,
    json?.totalCount,
  ].find((v) => typeof v === 'number');
  return typeof n === 'number' ? n : fallback;
}

/** 逐列统计：用来判断哪一列是 ID、哪一列是标题 */
export function columnStats(rows) {
  const keys = Object.keys(rows[0] || {});
  const out = {};
  for (const k of keys) {
    const vals = rows.map((r) => r?.[k]).filter((v) => v !== null && v !== undefined && v !== '');
    const strs = vals.map((v) => String(v));
    const set = new Set(strs);
    out[k] = {
      filled: vals.length,
      distinct: set.size,
      unique: vals.length === rows.length && set.size === rows.length,
      hex: strs.length > 0 && strs.every((v) => HEX32.test(v)),
      cn: strs.length > 0 && strs.every((v) => /[\u4e00-\u9fa5]/.test(v)),
      avgLen: strs.reduce((a, v) => a + v.length, 0) / Math.max(1, strs.length),
      sample: strs[0] || '',
    };
  }
  return out;
}

/** 活动列表字段推断：ID 与标题都必须逐行唯一 */
export function inferActivityKeys(rows) {
  const keys = Object.keys(rows[0] || {});
  const st = columnStats(rows);

  const idKey =
    keys.find((k) => /^id$/i.test(k) && st[k].unique) ||
    keys.find((k) => /(^|_)id$/i.test(k) && st[k].unique && st[k].hex) ||
    keys.find((k) => st[k].hex && st[k].unique) ||
    keys.find((k) => /^id$/i.test(k));

  const titleKey =
    ['title', 'activityname', 'activity_name', 'name', 'titlename']
      .map((n) => keys.find((k) => k.toLowerCase() === n))
      .find((k) => k && st[k].cn && st[k].distinct > 1) ||
    keys
      .filter(
        (k) =>
          st[k].cn &&
          st[k].distinct > 1 &&
          !/type|level|org|dept|status|class|term|year|address|place|sort|remark|creat|update/i.test(k)
      )
      .sort((a, b) => st[b].avgLen - st[a].avgLen)[0];

  const startKey =
    keys.find((k) => /start|begin/i.test(k) && /\d{4}-\d{2}-\d{2}/.test(st[k].sample)) ||
    keys.find((k) => /\d{4}-\d{2}-\d{2}/.test(st[k].sample) && !/end|finish|create|update/i.test(k));

  const endKey =
    keys.find((k) => /end|finish/i.test(k) && /\d{4}-\d{2}-\d{2}/.test(st[k].sample)) ||
    keys.filter((k) => /\d{4}-\d{2}-\d{2}/.test(st[k].sample)).sort((a, b) => st[b].sample.localeCompare(st[a].sample))[0];

  return { idKey, titleKey, startKey, endKey, keys, stats: st };
}

/** 名单字段推断 */
export function inferMapping(rows) {
  const sample = rows.find((r) => r && typeof r === 'object') || {};
  const keys = Object.keys(sample);
  const val = (k) => String(sample[k] ?? '');

  const BAD_KEY = /activity|class|dept|college|course|file|type|status|state|school|major|title/i;
  const nameKey =
    keys.find((k) => /^(student_?name|stu_?name|name|姓名)$/i.test(k)) ||
    keys.find((k) => /姓名|(^|_)name$/i.test(k) && !BAD_KEY.test(k)) ||
    keys.find(
      (k) =>
        /^[\u4e00-\u9fa5·]{2,5}$/.test(val(k)) &&
        !/^(已|未)/.test(val(k)) &&
        !/状态|学院|大学|专业|班级|院系|学期|学年/.test(val(k))
    );

  const noKey =
    keys.find((k) => /student_?code|stu_?no|学号/i.test(k)) ||
    keys.find((k) => /^\d{6,14}$/.test(val(k)) && /code|no|id/i.test(k));

  const statusLike = keys.filter((k) => typeof sample[k] === 'string' && sample[k].length <= 8);
  const verifyKey =
    statusLike.find((k) => /^(已|未)(验证|签到)/.test(val(k))) ||
    statusLike.find((k) => /verif|checkin/i.test(k)) ||
    statusLike.find((k) => /status|state|状态/i.test(k));

  const verifyTimeKey =
    keys.find((k) => /verify_?time|验证时间/i.test(k)) ||
    keys.find((k) => /verif/i.test(k) && /time/i.test(k));

  return { nameKey, noKey, verifyKey, verifyTimeKey, keys };
}

/** '2026-11-14 19:06:20' → 毫秒时间戳（本地时区） */
export function parseTime(v) {
  if (!v) return 0;
  const s = String(v).trim().replace(' ', 'T');
  const t = Date.parse(s);
  return Number.isFinite(t) ? t : 0;
}

export function isVerified(value) {
  const v = String(value ?? '').trim();
  if (!v) return false;
  // 平台用枚举：verify_state 1=已验证、0=未验证（已用 verify_time 交叉确认）
  if (/^-?\d+$/.test(v)) return v !== '0';
  if (/^未/.test(v)) return false;
  return /已验|已验证|已签到|已通过/.test(v);
}

export function createDektAdapter(stage, ctx) {
  const cfg = stage.config || {};
  const host = cfg.host || loadCalib().data?.host || DEFAULT_HOST;
  const origin = `http://${host}`;

  let cachedCode = null;
  let resolvedId = cfg.activityId || '';
  let lastMapping = null;
  let lastMeta = null;

  /** 固定复用同一标签页（BrowserSession 按 host 记，登录跳到 CAS 也不会认丢） */
  async function page() {
    const p = await ctx.browser.pageFor(host, { url: `${origin}/sys/stu/activity` });
    // alert 会阻塞页面 JS，evaluate 会一直不返回；常驻监听并自动关掉
    if (!p.__dektDialogHooked) {
      p.__dektDialogHooked = true;
      p.on('dialog', async (d) => {
        p.__lastDialog = d.message();
        await d.dismiss().catch(() => {});
      });
    }
    return p;
  }

  async function post(p, pathname, params) {
    const url = origin + pathname;
    assertReadOnly(url);
    const text = await fetchInPage(p, url, { method: 'POST', params, audit: ctx.audit });
    try {
      return JSON.parse(text);
    } catch {
      if (/<!DOCTYPE|<html|authserver|统一身份认证/i.test(text.slice(0, 300))) throw new AuthError();
      throw new Error(`返回不是 JSON：${text.trim().slice(0, 80)}`);
    }
  }

  async function rawActivities(p, pageSize = 60) {
    const json = await post(p, '/sys/activity/list', { page: '1', pagesize: String(pageSize) });
    return { json, rows: pickArray(json) };
  }

  async function fetchActivities(p) {
    const { rows } = await rawActivities(p, Number(cfg.activityPageSize) || 60);
    if (!rows.length) return { items: [], keys: [], note: '平台返回 0 个活动' };

    const { idKey, titleKey, startKey, endKey, keys, stats } = inferActivityKeys(rows);
    if (!idKey || !titleKey) {
      snapshot('last-activities', { error: 'parse-failed', keys, sample: rows.slice(0, 2) });
      throw new Error(`活动列表解析失败（ID=${idKey || '?'}，标题=${titleKey || '?'}），字段：${keys.slice(0, 12).join(', ')}`);
    }
    snapshot('last-activities', {
      keys,
      mapping: { idKey, titleKey, startKey, endKey },
      total: rows.length,
      sample: rows.slice(0, 2),
    });

    const items = rows
      .map((row) => {
        const detail = {};
        for (const k of keys) {
          if (k === idKey) continue;
          const v = row[k];
          if (v === null || v === undefined || v === '') continue;
          if (typeof v === 'object') continue;
          detail[k] = String(v).slice(0, 60);
        }
        return {
          id: String(row[idKey] ?? ''),
          title: String(row[titleKey] ?? '').trim(),
          start: startKey ? String(row[startKey] ?? '') : '',
          end: endKey ? String(row[endKey] ?? '') : '',
          detail,
        };
      })
      .filter((x) => x.id && x.title)
      .sort((a, b) => String(b.start).localeCompare(String(a.start)));

    return {
      items,
      keys,
      mapping: { idKey, titleKey, startKey, endKey },
      unique: { id: stats[idKey]?.distinct, title: stats[titleKey]?.distinct },
    };
  }

  /** 活动 ID：配置优先；没配就按活动名精确匹配（用同一套推断，避免又选到字典列） */
  async function activityId(p) {
    if (resolvedId) return resolvedId;
    const name = cfg.activityName;
    if (!name) throw new Error('未绑定活动：请在控制台从平台拉取活动并选择');

    const { items } = await fetchActivities(p);
    const hit = items.find((x) => x.title === name);
    if (!hit) throw new Error(`活动列表里找不到名为「${name}」的活动`);
    resolvedId = hit.id;
    return resolvedId;
  }

  return {
    id: stage.id,
    kind: 'dekt',

    async ensureReady() {
      // 先看有没有绑活动：没绑就不必拉起页面，也不该让用户等到超时
      if (!cfg.activityId && !cfg.activityName) {
        return { ok: false, needActivity: true, reason: '未绑定活动：请到控制台「活动绑定 · 第二课堂」选择活动' };
      }
      let p;
      try {
        p = await page();
      } catch (e) {
        if (e.code === 'NO_BROWSER') return { ok: false, needLogin: true, reason: e.message };
        throw e;
      }
      if (/authserver|\/login$|\/cas/i.test(p.url())) {
        return { ok: false, needLogin: true, reason: '第二课堂未登录：请点右上角「登录第二课堂」' };
      }
      return { ok: true };
    },

    /**
     * 帮操作人把 CAS 的账号密码填好，只留验证码/滑块给人。
     *
     * 这里踩过一个时序坑：从 dekt 跳到 CAS 是 302 链，`goto` 在 dekt 页 domcontentloaded 就返回了，
     * 此时 URL 还不是 authserver。如果按 URL 判断，会误判成“已登录”并提前返回，
     * 结果就是登录页空白、什么都没填。正确做法是直接等 `#username` 出现。
     */
    async fillLogin() {
      const cred = loadCred('dekt');
      if (!cred) return { ok: false, message: '未找到第二课堂账号密码文件（.local/第二课堂账号密码.txt）' };

      const p = await page();
      let hasForm = !!(await p.$('#username'));

      if (!hasForm) {
        await p.goto(`${origin}/sys/stu/activity`, { waitUntil: 'domcontentloaded', timeout: 45000 }).catch(() => {});
        // 等登录表单出现：跳转、CAS 渲染都在这个窗口里完成
        hasForm = !!(await p.waitForSelector('#username', { timeout: 20000 }).catch(() => null));
      }
      if (!hasForm) return { ok: true, message: '第二课堂已是登录状态' };

      // 逐步填写并回读校验，避免“设了但没生效”
      const fill = async () =>
        p.evaluate((user, pass) => {
          const setVal = (el, v) => {
            if (!el) return false;
            const proto = el.tagName === 'INPUT' ? window.HTMLInputElement.prototype : window.HTMLTextAreaElement.prototype;
            const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
            setter.call(el, v); // 走原生 setter，框架的受控 input 也能收到
            el.dispatchEvent(new Event('input', { bubbles: true }));
            el.dispatchEvent(new Event('change', { bubbles: true }));
            return el.value === v;
          };
          const okUser = setVal(document.querySelector('#username'), user);
          const okPwd = setVal(document.querySelector('#password'), pass);
          return { okUser, okPwd, user: document.querySelector('#username')?.value || '', pwdLen: (document.querySelector('#password')?.value || '').length };
        }, cred.user, cred.pass);

      let r = await fill().catch((e) => ({ error: e.message }));

      // 兜底：有的浏览器/框架对程序赋值不认，改用真实键盘输入
      if (!r.okUser || !r.okPwd) {
        await p.click('#username').catch(() => {});
        await p.keyboard.down('Control');
        await p.keyboard.press('KeyA');
        await p.keyboard.up('Control');
        await p.type('#username', cred.user, { delay: 20 }).catch(() => {});
        await p.click('#password').catch(() => {});
        await p.type('#password', cred.pass, { delay: 20 }).catch(() => {});
        r = await p
          .evaluate(() => ({
            user: document.querySelector('#username')?.value || '',
            pwdLen: (document.querySelector('#password')?.value || '').length,
          }))
          .catch(() => ({ user: '', pwdLen: 0 }));
        r.okUser = r.user === cred.user;
      }

      if (!r.okUser) return { ok: false, message: '没找到账号输入框，请在窗口里手动登录' };

      // 填完直接点「登录」，让平台把验证码弹出来，操作人只需输入验证码
      let clicked = false;
      try {
        const btn = await p.$('#login_submit');
        if (btn) {
          await Promise.race([btn.click().catch(() => {}), new Promise((r) => setTimeout(r, 4000))]);
          clicked = true;
          await new Promise((r) => setTimeout(r, 1200));
        }
      } catch {
        /* 点不到就让操作人自己点 */
      }

      return {
        ok: true,
        message: clicked
          ? `已填好账号 ${cred.user} 并点击登录，请输入验证码`
          : `已填好账号 ${cred.user} 和密码，请点「登录」`,
      };
    },

    /** 维护：清本站 cookie，用于验证冷启动或登录态卡死时重置 */
    async resetSession() {
      const p = await page();
      const cdp = await p.createCDPSession();
      const urls = [`${origin}/`, `https://auth.ncist.edu.cn/`];
      const { cookies } = await cdp.send('Network.getCookies', { urls }).catch(() => ({ cookies: [] }));
      for (const c of cookies) {
        await cdp.send('Network.deleteCookies', { name: c.name, domain: c.domain, path: c.path }).catch(() => {});
      }
      await cdp.detach().catch(() => {});
      await p.goto(`${origin}/`, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
      return { ok: true, cleared: cookies.length };
    },

    async readCode() {
      // 没绑活动就不该去读亮码：直接给明确提示，避免一直"正在读取"最后超时
      if (!resolvedId && !cfg.activityName) {
        return { kind: 'none', note: '未绑定活动：请到控制台「活动绑定 · 第二课堂」选择活动' };
      }
      const p = await page();
      const id = await activityId(p);
      const url = `${origin}/sys/activity/erCodeImg?id=${id}&v=${Date.now()}`;
      assertReadOnly(url);
      const res = await p.evaluate(async (u) => {
        const r = await fetch(u, { credentials: 'include' });
        const buf = new Uint8Array(await r.arrayBuffer());
        // 这个接口不返回 Content-Type，只能靠文件头判断是不是图
        let mime = '';
        const b = buf;
        if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) mime = 'image/png';
        else if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) mime = 'image/jpeg';
        else if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) mime = 'image/gif';
        else if (b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57) mime = 'image/webp';

        if (!mime) {
          return {
            ok: false,
            status: r.status,
            ct: r.headers.get('content-type') || '',
            head: new TextDecoder().decode(b.slice(0, 300)),
            size: b.length,
          };
        }
        let bin = '';
        const chunk = 0x8000;
        for (let i = 0; i < b.length; i += chunk) bin += String.fromCharCode.apply(null, b.subarray(i, i + chunk));
        return { ok: true, status: r.status, ct: mime, dataUrl: `data:${mime};base64,` + btoa(bin), size: b.length };
      }, url);

      if (!res.ok) {
        if (/html|text\/plain/i.test(res.ct) || /<!DOCTYPE|<html|authserver/i.test(res.head || '')) throw new AuthError();
        const snippet = String(res.head || '').replace(/\s+/g, ' ').slice(0, 120);
        throw new Error(`亮码接口没有返回图片（HTTP ${res.status}，${res.size || 0} 字节）${snippet ? '：' + snippet : ''}`);
      }

      cachedCode = {
        kind: 'image',
        imageDataUrl: res.dataUrl,
        note: `活动 ${id.slice(0, 8)}… · 平台每 10 秒轮换`,
        updatedAt: Date.now(),
      };
      ctx.audit?.({ ok: true, status: 200, url, method: 'GET', ms: 0, bytes: res.size, note: '亮码图片' });
      return cachedCode;
    },

    /** 诊断：把当前标签页截一张图，供人/多模态核对 */
    async screenshot() {
      const p = await page();
      const dir = path.join(CALIB, '..', 'diag');
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, 'shot.png');
      await p.screenshot({ path: file }).catch(async () => {
        // 页面很宽时按视口截
        await p.screenshot({ path: file, captureBeyondViewport: false });
      });
      return file;
    },

    /** 活动时间/地点：活动列表里就有 activity_start/end 与 activity_addr，直接用 */
    async readMeta() {
      if (lastMeta && Date.now() - (lastMeta.__at || 0) < 5 * 60 * 1000) return lastMeta;
      try {
        const p = await page();
        const { rows } = await rawActivities(p, Number(cfg.pageSize) || 60);
        const id = resolvedId || cfg.activityId;
        const row =
          rows.find((r) => String(r.id || r.activity_id || '') === String(id)) ||
          rows.find((r) => String(r.activity_name || '').trim() === String(cfg.activityName || '').trim());

        if (row) {
          lastMeta = {
            time: [row.activity_start, row.activity_end].filter(Boolean).join(' ~ '),
            venue: String(row.activity_addr || row.address || ''),
            source: '第二课堂活动列表',
            __at: Date.now(),
          };
          return lastMeta;
        }
      } catch {
        /* 读不到就退回缓存/普通页面文本 */
      }
      return lastMeta || { time: '', venue: '', source: '' };
    },

    /** 诊断：当前标签页状态 */
    async debugPage() {
      const p = await page();
      const info = await p.evaluate(() => ({
        url: location.href,
        title: document.title,
        text: (document.body.innerText || '').replace(/\s+/g, ' ').slice(0, 300),
      })).catch(() => ({ url: p.url(), title: '', text: '' }));
      return info;
    },

    async listActivities() {
      const p = await page();
      return fetchActivities(p);
    },

    /**
     * 特殊签到途径：生成一次性签到验证码。
     * 目前只找到“核验”侧入口，没有找到生成侧，先留桩并明确报错，
     * 等平台侧确认接口后把 url/params 填进来即可。
     */
    async requestSpecialCode() {
      return {
        ok: false,
        code: 'NOT_IMPLEMENTED',
        error:
          '未找到平台的“生成一次性验证码”入口（只找到核验侧）。接口已预留，确认生成地址后可直接接上。',
      };
    },

    /** 诊断：试几种参数组合，看名单接口到底认哪种（只在排障时手动调用） */
    async probeSignup(opts = {}) {
      const p = await page();
      const id = opts.activityId || (await activityId(p));
      const base = { activity_id: id, sortname: 'student_code', sortorder: 'asc', page: '1' };
      const variants = [
        { label: 'pagesize=500', params: { ...base, pagesize: '500' } },
        { label: 'pagesize=100', params: { ...base, pagesize: '100' } },
        { label: 'pagesize=50', params: { ...base, pagesize: '50' } },
        { label: 'pagesize=50 + XHR头', params: { ...base, pagesize: '50' }, headers: { 'X-Requested-With': 'XMLHttpRequest' } },
        { label: '只有 activity_id', params: { activity_id: id } },
      ];

      const out = [];
      for (const v of variants) {
        try {
          const text = await fetchInPage(p, `${origin}/sys/activitysignup/list`, {
            method: 'POST',
            params: v.params,
            headers: v.headers || {},
            audit: ctx.audit,
          });
          let rows = -1;
          let total = null;
          try {
            const j = JSON.parse(text);
            rows = pickArray(j).length;
            total = pickTotal(j, null);
          } catch {
            /* 不是 JSON */
          }
          out.push({ label: v.label, rows, total, head: text.slice(0, 400) });
        } catch (e) {
          out.push({ label: v.label, error: e.message });
        }
        await new Promise((r) => setTimeout(r, 250));
      }
      return { activityId: id, out };
    },

    /** 诊断：原样返回接口结构与前几条记录，用于标定未知字段 */
    async dumpRaw() {      const p = await page();
      const a = await rawActivities(p, 20);
      const signup = await post(p, '/sys/activitysignup/list', {
        activity_id: await activityId(p),
        sortname: 'student_code',
        sortorder: 'asc',
        page: '1',
        pagesize: '5',
      });
      const sRows = pickArray(signup);
      return {
        activities: {
          total: pickTotal(a.json, a.rows.length),
          keys: Object.keys(a.rows[0] || {}),
          inferred: inferActivityKeys(a.rows),
          rows: a.rows.slice(0, 3),
        },
        signup: {
          total: pickTotal(signup, sRows.length),
          keys: Object.keys(sRows[0] || {}),
          rows: sRows.slice(0, 3),
        },
      };
    },

    async refreshCode() {
      cachedCode = null;
      const code = await this.readCode();
      return { ok: code.kind === 'image', message: '已取最新亮码' };
    },

    async readRoster() {
      const p = await page();
      const id = await activityId(p);

      const pageSize = Number(cfg.pageSize) || 500;
      const rows = [];
      const seen = new Set();
      let total = Infinity;
      let pages = 0;

      for (let pageNo = 1; pageNo <= 12; pageNo++) {
        const json = await post(p, '/sys/activitysignup/list', {
          activity_id: id,
          sortname: 'student_code',
          sortorder: 'asc',
          page: String(pageNo),
          pagesize: String(pageSize),
        });
        const list = pickArray(json);
        total = pickTotal(json, list.length);
        pages += 1;

        let added = 0;
        for (const r of list) {
          const k = JSON.stringify(r);
          if (seen.has(k)) continue;
          seen.add(k);
          rows.push(r);
          added += 1;
        }
        if (!list.length || rows.length >= total) break;
        // 分页参数无效时会反复返回同一页，加了去重后“没有新增”即停，避免白打请求
        if (added === 0) break;
        await new Promise((r) => setTimeout(r, 300));
      }

      if (!rows.length) {
        throw new Error(`名单接口返回 0 条（活动 ID ${id.slice(0, 8)}…）。可能 ID 不是活动主键，或该活动没有报名记录。`);
      }

      const map = lastMapping || inferMapping(rows);
      lastMapping = map;
      const nameKey = cfg.nameKey || map.nameKey;
      const noKey = cfg.noKey || map.noKey;
      const verifyKey = cfg.verifyKey || map.verifyKey;
      const verifyTimeKey = cfg.verifyTimeKey || map.verifyTimeKey;

      snapshot('last-signup', {
        total: rows.length,
        keys: map.keys,
        mapping: { nameKey, noKey, verifyKey },
        distinct: Object.fromEntries(
          map.keys.slice(0, 20).map((k) => [k, [...new Set(rows.map((r) => String(r[k] ?? '')))].slice(0, 6)])
        ),
        sample: rows.slice(0, 2),
      });

      const people = rows.map((r) => ({
        id: String(r[noKey] ?? r.id ?? ''),
        name: String(r[nameKey] ?? '').trim(),
        no: String(r[noKey] ?? '').trim(),
        verified: verifyKey ? isVerified(r[verifyKey]) : false,
        verifyAt: verifyTimeKey ? parseTime(r[verifyTimeKey]) : 0,
      }));

      // 报名记录里带活动起止时间，直接拿来展示，避免用 config 里的静态值
      const first = rows[0] || {};
      if (first.activity_start || first.activity_end) {
        lastMeta = {
          time: [first.activity_start, first.activity_end].filter(Boolean).join(' ~ '),
          venue: String(first.activity_venue || first.activity_address || ''),
          source: '第二课堂报名记录',
        };
      }
      if (first.activity_name) lastMeta.title = String(first.activity_name);

      const signed = verifyKey ? people.filter((x) => x.verified) : [];

      // 把验证字段的取值分布带出来：字段名猜对不代表取值判对，这里能直接看出枚举值
      let counts = '';
      if (verifyKey) {
        const m = new Map();
        for (const r of rows) {
          const v = String(r[verifyKey] ?? '');
          m.set(v, (m.get(v) || 0) + 1);
        }
        counts = [...m.entries()]
          .sort((a, b) => b[1] - a[1])
          .slice(0, 5)
          .map(([v, c]) => `${v || '空'}:${c}`)
          .join(' ');
      }

      const mappingNote = verifyKey
        ? `验证字段=${verifyKey}（${counts}）`
        : `未识别验证状态（字段：${map.keys.slice(0, 8).join(',')}）`;

      return {
        expected: people,
        signed,
        source: `第二课堂 signup（${people.length}/${total} 人 / 已验证 ${signed.length} / ${pages} 页 / ${mappingNote}）`,
      };
    },
  };
}
