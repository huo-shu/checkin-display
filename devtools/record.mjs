/**
 * 会话录制探针。
 *
 * 目的：第二课堂没有手册，需要你登录后正常操作一遍，把「点了什么 → 发了什么请求 → 返回了什么」
 * 完整记录下来，之后据此标定名单接口。
 *
 * 记录四类东西：
 *   1. 交互：点击 / 输入 / 下拉变更 / 表单提交 / 单页路由跳转
 *   2. 网络：每个请求的方法、参数、状态、响应体（截断）
 *   3. 日志：console 输出、JS 异常、未捕获的 Promise
 *   4. 证据：每次点击后 0.7 秒截一张图
 *
 * 隐私处理（重要）：
 *   - 密码框的值永远记为 ***；请求参数里 pass/pwd/token/captcha 等键同样打码
 *   - 不记录 Cookie / Set-Cookie / Authorization
 *   - 录制目录只在本机，不上传
 *
 * 用法：
 *   node devtools/record.mjs              # 打开浏览器，按 Enter 结束
 *   node devtools/record.mjs --minutes=20     # 20 分钟后自动结束
 *   node devtools/record.mjs --url=http://dekt.ncist.edu.cn/
 */

import fs from 'node:fs';
import path from 'node:path';
import dns from 'node:dns/promises';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const requireFromApp = createRequire(path.resolve(HERE, '..', '签到系统', 'package.json'));
const puppeteer = requireFromApp('puppeteer-core');
// 录制产物统一落在软件的 data/ 下（已 gitignore）
const DATA = path.resolve(HERE, '..', '签到系统', 'data');

const EDGE_CANDIDATES = [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
];

/**
 * 内网 http 站点需要额外放行。
 *
 * 实测：dekt.ncist.edu.cn 解析到 10.30.2.98，Chromium 会把「公网上下文访问私有网络」
 * 直接拦成 ERR_BLOCKED_BY_CLIENT，页面根本打不开。curl 不受该策略影响，所以现象是
 * 「命令行能通、浏览器打不开」。这两个参数只把该 origin 标记为可信，不关闭证书校验。
 */
async function intranetArgs(rawUrl) {
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== 'http:') return [];
    let ip = '';
    try {
      ip = (await dns.lookup(u.hostname)).address;
    } catch {
      return [];
    }
    const priv =
      /^10\./.test(ip) ||
      /^192\.168\./.test(ip) ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(ip) ||
      ip === '127.0.0.1' ||
      ip === '::1';
    if (!priv) return [];
    return [
      `--unsafely-treat-insecure-origin-as-secure=${u.origin}`,
      '--disable-features=BlockInsecurePrivateNetworkRequests',
    ];
  } catch {
    return [];
  }
}

const SENSITIVE = /(pass|pwd|密码|token|captcha|secret|验证码|smscode|authcode)/i;
const DROP_HEADERS = new Set(['cookie', 'set-cookie', 'authorization', 'x-token', 'x-auth-token', 'proxy-authorization']);

/* ---------------- 工具 ---------------- */

const pad = (n, w = 2) => String(n).padStart(w, '0');

function stamp(d = new Date()) {
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

function clock(ts) {
  const d = new Date(ts);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`;
}

/** 不覆盖已有会话：同名目录顺延 -2、-3，避免两次录制混在一个文件里 */
function uniqueDir(base) {
  if (!fs.existsSync(base)) return base;
  const hasData = fs.existsSync(path.join(base, 'events.jsonl'));
  if (!hasData) return base;
  for (let i = 2; i < 100; i++) {
    const cand = `${base}-${i}`;
    if (!fs.existsSync(cand)) return cand;
  }
  return `${base}-${Date.now()}`;
}

function safeHeaders(h) {
  const out = {};
  for (const [k, v] of Object.entries(h || {})) {
    if (DROP_HEADERS.has(k.toLowerCase())) continue;
    out[k] = String(v).slice(0, 300);
  }
  return out;
}

/** 把 URL 编码 / JSON 里的敏感字段替换成 *** */
export function redactParams(raw) {
  if (!raw) return '';
  let text = String(raw);
  try {
    if (/^\s*\{/.test(text)) {
      const obj = JSON.parse(text);
      const walk = (node) => {
        if (Array.isArray(node)) return node.map(walk);
        if (node && typeof node === 'object') {
          const o = {};
          for (const [k, v] of Object.entries(node)) o[k] = SENSITIVE.test(k) ? '***' : walk(v);
          return o;
        }
        return node;
      };
      return JSON.stringify(walk(obj)).slice(0, 5000);
    }
    text = text
      .split('&')
      .map((kv) => {
        const i = kv.indexOf('=');
        if (i < 0) return kv;
        const key = kv.slice(0, i);
        return SENSITIVE.test(key) ? `${key}=***` : kv;
      })
      .join('&');
  } catch {
    /* 解析失败就按原文打码 */
  }
  return text.slice(0, 5000);
}

/* ---------------- 注入脚本 ---------------- */

function injection() {
  if (window.__wbRecOn) return;
  window.__wbRecOn = true;

  const q = [];
  setInterval(() => {
    if (typeof window.__wbRec !== 'function') return;
    const batch = q.splice(0, 40);
    for (const e of batch) {
      try {
        window.__wbRec(e);
      } catch {
        /* 忽略 */
      }
    }
  }, 350);

  const SENS = /(pass|pwd|密码|token|captcha|secret|验证码|smscode|authcode)/i;

  const textOf = (el) => {
    // 表单控件绝不取 value：密码框的 value 一旦进了日志就等于明文落盘
    if (/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)) {
      const label = el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.getAttribute('title') || '';
      return String(label).replace(/\s+/g, ' ').trim().slice(0, 80);
    }
    const raw = el.innerText || el.getAttribute('aria-label') || el.getAttribute('title') || '';
    return String(raw).replace(/\s+/g, ' ').trim().slice(0, 80);
  };

  const pathOf = (el) => {
    const parts = [];
    let n = el;
    let depth = 0;
    while (n && n.nodeType === 1 && depth < 5) {
      let s = n.tagName.toLowerCase();
      if (n.id) {
        parts.unshift(s + '#' + n.id);
        break;
      }
      const cls = (typeof n.className === 'string' ? n.className : '').trim().split(/\s+/).filter(Boolean).slice(0, 2);
      if (cls.length) s += '.' + cls.join('.');
      parts.unshift(s);
      n = n.parentElement;
      depth += 1;
    }
    return parts.join(' > ');
  };

  const desc = (el) => {
    if (!el || el.nodeType !== 1) return null;
    return {
      tag: el.tagName,
      id: el.id || '',
      name: el.getAttribute('name') || '',
      type: el.getAttribute('type') || '',
      path: pathOf(el),
      text: textOf(el),
      href: el.getAttribute('href') ? String(el.getAttribute('href')).slice(0, 200) : '',
    };
  };

  const valueOf = (el) => {
    if (!el) return '';
    const sensitive = el.type === 'password' || SENS.test(el.name || '') || SENS.test(el.id || '');
    if (sensitive) return '***';
    if (el.type === 'checkbox' || el.type === 'radio') return el.checked ? 'true' : 'false';
    return String(el.value ?? '').slice(0, 200);
  };

  const send = (type, data) => q.push({ type, url: location.href, title: document.title, ...data });

  document.addEventListener(
    'click',
    (e) => {
      const el = e.target && e.target.nodeType === 1 ? e.target.closest('a,button,input,label,li,td,div,span') || e.target : null;
      send('click', { target: desc(el), x: Math.round(e.clientX), y: Math.round(e.clientY) });
    },
    true
  );

  document.addEventListener(
    'change',
    (e) => {
      const el = e.target;
      if (!el || el.nodeType !== 1) return;
      send('change', { target: desc(el), value: valueOf(el) });
    },
    true
  );

  document.addEventListener(
    'submit',
    (e) => {
      const form = e.target;
      const fields = {};
      try {
        for (const el of form.elements || []) {
          if (!el.name) continue;
          fields[el.name] = SENS.test(el.name) || el.type === 'password' ? '***' : String(el.value ?? '').slice(0, 200);
        }
      } catch {
        /* 忽略 */
      }
      send('submit', { target: desc(form), fields, action: form.action || '' });
    },
    true
  );

  for (const name of ['pushState', 'replaceState']) {
    const orig = history[name];
    history[name] = function (...args) {
      const r = orig.apply(this, args);
      send('navigate', { kind: 'spa-' + name, to: location.href });
      return r;
    };
  }
  window.addEventListener('popstate', () => send('navigate', { kind: 'popstate', to: location.href }));

  for (const level of ['log', 'info', 'warn', 'error', 'debug']) {
    const orig = console[level];
    console[level] = function (...args) {
      try {
        send('console', {
          level,
          text: args
            .map((a) => {
              if (typeof a === 'string') return a;
              try {
                return JSON.stringify(a);
              } catch {
                return String(a);
              }
            })
            .join(' ')
            .slice(0, 1500),
        });
      } catch {
        /* 忽略 */
      }
      return orig.apply(this, args);
    };
  }

  window.addEventListener('error', (e) => {
    send('error', { message: String(e.message || '').slice(0, 800), source: String(e.filename || ''), line: e.lineno || 0 });
  });
  window.addEventListener('unhandledrejection', (e) => {
    send('error', { message: 'unhandledrejection: ' + String(e.reason).slice(0, 800) });
  });
}

/* ---------------- 录制器 ---------------- */

export async function recordSession({
  url = 'https://vms.zyh365.com/',
  outDir,
  headless = false,
  seconds = 0,
  minutes = 0,
  shots = true,
  maxBodyKb = 200,
  profile,
  stopOnEnter = false,
  log = console.log,
} = {}) {
  const edge = process.env.EDGE_PATH && fs.existsSync(process.env.EDGE_PATH)
    ? process.env.EDGE_PATH
    : EDGE_CANDIDATES.find((p) => fs.existsSync(p));
  if (!edge) throw new Error('未找到 Microsoft Edge，可用环境变量 EDGE_PATH 指定');

  const dir = uniqueDir(outDir || path.join(DATA, 'record', `session-${stamp()}`));
  const screenDir = path.join(dir, 'screens');
  fs.mkdirSync(screenDir, { recursive: true });

  const eventsFile = path.join(dir, 'events.jsonl');
  const networkFile = path.join(dir, 'network.jsonl');
  const evStream = fs.createWriteStream(eventsFile, { flags: 'a' });
  const netStream = fs.createWriteStream(networkFile, { flags: 'a' });

  const startedAt = Date.now();
  const stats = { events: 0, requests: 0, shots: 0, errors: 0 };
  let shotIndex = 0;
  let lastShot = 0;

  const writeEvent = (page, evt) => {
    const rec = {
      t: clock(Date.now()),
      ts: Date.now(),
      page: safeUrl(page?.url?.() || ''),
      ...evt,
    };
    stats.events += 1;
    if (evt.type === 'error') stats.errors += 1;
    evStream.write(JSON.stringify(rec) + '\n');
  };

  const writeNet = (rec) => {
    stats.requests += 1;
    netStream.write(JSON.stringify(rec) + '\n');
  };

  const safeUrl = (u) => String(u || '').split('#')[0].slice(0, 500);

  const takeShot = async (page, tag) => {
    if (!shots || shotIndex >= 400) return;
    const now = Date.now();
    if (now - lastShot < 1500) return;
    lastShot = now;
    try {
      const buf = await page.screenshot({ type: 'jpeg', quality: 55 });
      if (!buf || !buf.length) return;
      shotIndex += 1;
      const file = path.join(screenDir, `${pad(shotIndex, 4)}-${tag}-${stamp(new Date())}.jpg`);
      fs.writeFileSync(file, buf);
      stats.shots += 1;
    } catch {
      /* 截图失败不影响录制 */
    }
  };

  const extraArgs = await intranetArgs(url);

  const browser = await puppeteer.launch({
    executablePath: edge,
    headless: headless ? 'new' : false,
    defaultViewport: null,
    userDataDir: profile || path.join(DATA, 'record-profile'),
    args: [
      '--start-maximized',
      '--disable-blink-features=AutomationControlled',
      '--no-first-run',
      '--no-default-browser-check',
      ...extraArgs,
    ],
    protocolTimeout: 180000,
  });

  const attach = async (page) => {
    if (page.__wbAttached) return;
    page.__wbAttached = true;

    await page.exposeFunction('__wbRec', (evt) => {
      writeEvent(page, evt);
      if (evt.type === 'click') takeShot(page, 'click');
    }).catch(() => {});

    await page.evaluateOnNewDocument(injection).catch(() => {});
    // 当前页面已经加载过，补注入一次（否则登录前的页面没有监听）
    await page.evaluate(injection).catch(() => {});

    page.on('framenavigated', (frame) => {
      if (frame === page.mainFrame()) {
        writeEvent(page, { type: 'navigate', kind: 'load', to: safeUrl(frame.url()) });
        takeShot(page, 'nav');
      }
    });

    page.on('response', async (res) => {
      // 只记 http(s)：data:/blob: 是内联资源，记下来既没意义又会把日志撑爆
      if (!/^https?:/i.test(res.url())) return;
      const req = res.request();
      const mime = (res.headers()['content-type'] || '').toLowerCase();
      const rtype = req.resourceType();
      const binary = /image|font|css|octet-stream|video|audio/.test(mime);
      // 第二课堂的接口返回不带 Content-Type，只按 mime 判断会把最关键的响应体全丢掉。
      // 因此 xhr/fetch 一律尝试读取，再用内容特征判断是不是 JSON。
      const isText = !binary && (/json|text|html|xml|javascript|form-urlencoded/.test(mime) || ['xhr', 'fetch', 'document', 'script'].includes(rtype));
      let body = '';
      let truncated = false;
      if (isText && !/event-stream/.test(mime)) {
        try {
          // 给个超时：长轮询/永不结束的响应不能把处理器挂死
          const t = await Promise.race([res.text(), new Promise((r) => setTimeout(() => r(null), 4000))]);
          if (t != null) {
            const limit = maxBodyKb * 1024;
            body = t.length > limit ? t.slice(0, limit) : t;
            truncated = t.length > limit;
          }
        } catch {
          /* 重定向等取不到响应体 */
        }
      }
      let filed = '';
      try {
        const cd = res.headers()['content-disposition'] || '';
        const m = cd.match(/filename\*?=(?:UTF-8'')?"?([^";]+)"?/i);
        if (m) filed = decodeURIComponent(m[1]);
      } catch {
        /* 忽略 */
      }

      writeNet({
        t: clock(Date.now()),
        ts: Date.now(),
        page: safeUrl(page.url()),
        method: req.method(),
        url: safeUrl(req.url()),
        type: req.resourceType(),
        status: res.status(),
        mime,
        postData: redactParams(req.postData()),
        reqHeaders: safeHeaders(req.headers()),
        respHeaders: safeHeaders(res.headers()),
        body,
        bodyTruncated: truncated || undefined,
        downloadName: filed || undefined,
        size: Number(res.headers()['content-length'] || 0) || body.length,
      });

      if (isText && body && (/json/i.test(mime) || /^\s*[[{]/.test(body))) {
        const low = body.toLowerCase();
        if (low.includes('名') || low.includes('name') || low.includes('student')) takeShot(page, 'json');
      }
    });

    page.on('requestfailed', (req) => {
      if (!/^https?:/i.test(req.url())) return;
      writeNet({
        t: clock(Date.now()),
        ts: Date.now(),
        page: safeUrl(page.url()),
        method: req.method(),
        url: safeUrl(req.url()),
        type: req.resourceType(),
        status: 0,
        mime: '',
        postData: redactParams(req.postData()),
        error: (req.failure() || {}).errorText || 'failed',
      });
    });

    page.on('dialog', async (dlg) => {
      writeEvent(page, { type: 'dialog', kind: dlg.type(), message: dlg.message() });
      await dlg.dismiss().catch(() => {});
    });
  };

  const attachAll = async () => {
    for (const p of await browser.pages()) await attach(p);
  };

  await attachAll();
  browser.on('targetcreated', async (target) => {
    if (target.type() !== 'page') return;
    const p = await target.page().catch(() => null);
    if (p) await attach(p);
  });

  const first = (await browser.pages())[0] || (await browser.newPage());
  await first.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 }).catch((e) => {
    log(`  打开起始页失败：${e.message}（可以手动在地址栏输入）`);
  });

  fs.writeFileSync(
    path.join(dir, 'session.json'),
    JSON.stringify(
      { startedAt, startedAtText: new Date(startedAt).toISOString(), startUrl: url, headless, shots, maxBodyKb, profile: profile || path.join(DATA, 'record-profile') },
      null,
      2
    ),
    'utf8'
  );

  log('');
  log('  ══════════════════════════════════════════════════');
  log('   录制已开始 —— 现在请在浏览器里正常操作');
  log('   登录 → 活动管理 → 活动验证 → 名单 / 亮码 / 查询');
  log('   操作完成后，回到这个窗口按 Enter 结束录制');
  log(`   实时写入：${dir}`);
  log('  ══════════════════════════════════════════════════');
  log('');

  let stopResolve;
  const stopped = new Promise((r) => {
    stopResolve = r;
  });
  let isStopping = false;

  const finish = async (reason) => {
    if (isStopping) return;
    isStopping = true;
    log(`\n  正在收尾（${reason}）…`);

    await new Promise((r) => setTimeout(r, 400));
    try {
      await browser.close();
    } catch {
      /* 忽略 */
    }
    evStream.end();
    netStream.end();
    await new Promise((r) => setTimeout(r, 300));

    const endedAt = Date.now();
    const summary = buildSummary(dir, { startedAt, endedAt, stats, reason });
    fs.writeFileSync(path.join(dir, 'summary.md'), summary, 'utf8');

    log('');
    log('  ────────────── 录制结束 ──────────────');
    log(`  事件 ${stats.events} 条 · 请求 ${stats.requests} 条 · 截图 ${stats.shots} 张`);
    log(`  目录 ${dir}`);
    log(`  摘要 ${path.join(dir, 'summary.md')}`);
    log('  把这个目录打包发给我即可。');
    log('');
    stopResolve({ dir, stats, endedAt, reason });
  };

  if (seconds > 0) setTimeout(() => finish(`已到 ${seconds} 秒`), seconds * 1000);
  if (minutes > 0) setTimeout(() => finish(`已到 ${minutes} 分钟`), minutes * 60 * 1000);

  if (stopOnEnter) {
    process.stdin.resume();
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', () => finish('手动结束'));
  }

  browser.on('disconnected', () => finish('浏览器已关闭'));

  await stopped;
  return { dir, stats, endedAt: Date.now() };
}

/* ---------------- 摘要 ---------------- */

function arrPath(node, prefix, depth, out) {
  if (!node || depth > 3) return;
  if (Array.isArray(node)) {
    out.push({ path: prefix, items: node });
    return;
  }
  if (typeof node === 'object') {
    for (const [k, v] of Object.entries(node)) {
      if (v && typeof v === 'object') arrPath(v, prefix ? `${prefix}.${k}` : k, depth + 1, out);
    }
  }
}

export function buildSummary(dir, meta = {}) {
  const read = (f) => {
    const p = path.join(dir, f);
    if (!fs.existsSync(p)) return [];
    return fs
      .readFileSync(p, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((l) => {
        try {
          return JSON.parse(l);
        } catch {
          return null;
        }
      })
      .filter(Boolean);
  };

  const events = read('events.jsonl');
  const nets = read('network.jsonl');
  const L = [];

  L.push('# 会话录制摘要');
  L.push('');
  if (meta.startedAt) {
    const dur = Math.round(((meta.endedAt || Date.now()) - meta.startedAt) / 1000);
    L.push(`- 开始：${new Date(meta.startedAt).toLocaleString('zh-CN')}`);
    L.push(`- 时长：${Math.floor(dur / 60)} 分 ${dur % 60} 秒（结束：${meta.reason || '手动'}）`);
  }
  L.push(`- 事件 ${events.length} 条 · 网络 ${nets.length} 条 · 截图 ${meta.stats?.shots ?? 0} 张`);
  L.push('');

  // 页面访问顺序（整页导航 + 单页路由都算）
  const navs = [];
  for (const e of events) if (e.type === 'navigate') navs.push({ ts: e.ts, url: e.to || e.url, kind: e.kind });
  for (const n of nets) if (n.type === 'document' && n.status) navs.push({ ts: n.ts, url: n.url, kind: 'document' });
  navs.sort((a, b) => a.ts - b.ts);
  const seq = [];
  for (const n of navs) {
    if (!n.url) continue;
    if (!seq.length || seq[seq.length - 1].url !== n.url) seq.push(n);
  }
  L.push('## 页面访问顺序');
  L.push('');
  if (!seq.length) L.push('_无_');
  seq.slice(0, 60).forEach((n, i) => L.push(`${i + 1}. \`${n.kind}\` ${n.url}`));
  L.push('');

  // 时间线：把操作过程还原成一条流水
  L.push('## 操作时间线');
  L.push('');
  const brief = (e) => {
    if (e.type === 'click') return `点击「${e.target?.text || e.target?.path || ''}」`;
    if (e.type === 'change') return `修改 ${e.target?.name || e.target?.id || e.target?.path} = ${e.value}`;
    if (e.type === 'submit') return `提交表单 ${e.action || ''}`;
    if (e.type === 'navigate') return `跳转 ${e.to || e.url}`;
    if (e.type === 'console') return `console.${e.level} ${String(e.text).slice(0, 60)}`;
    if (e.type === 'error') return `异常 ${String(e.message).slice(0, 60)}`;
    if (e.type === 'dialog') return `弹窗 ${e.message}`;
    return e.type;
  };
  const marks = events.filter((e) => e.type !== 'console' || e.level !== 'log').slice(0, 120);
  if (!marks.length) L.push('_无交互_');
  marks.forEach((e) => L.push(`- \`${e.t}\` ${brief(e)}`));
  L.push('');

  // 交互
  const clicks = events.filter((e) => e.type === 'click' && e.target);
  const byText = new Map();
  for (const c of clicks) {
    const key = (c.target.text || c.target.path || '').slice(0, 40) || '(无文本)';
    const cur = byText.get(key) || { n: 0, path: c.target.path };
    cur.n += 1;
    byText.set(key, cur);
  }
  L.push('## 交互');
  L.push('');
  L.push(`- 点击 ${clicks.length} 次，提交 ${events.filter((e) => e.type === 'submit').length} 次，输入变更 ${events.filter((e) => e.type === 'change').length} 次`);
  if (byText.size) {
    L.push('');
    L.push('| 元素文本 | 次数 | 选择器 |');
    L.push('|---|---|---|');
    [...byText.entries()]
      .sort((a, b) => b[1].n - a[1].n)
      .slice(0, 25)
      .forEach(([k, v]) => L.push(`| ${k.replace(/\|/g, '/')} | ${v.n} | \`${(v.path || '').replace(/\|/g, '/')}\` |`));
  }
  L.push('');

  // 接口清单
  const groups = new Map();
  for (const n of nets) {
    if (!['xhr', 'fetch', 'document'].includes(n.type)) continue;
    let p = n.url;
    try {
      const u = new URL(n.url);
      p = u.origin + u.pathname;
    } catch {
      /* 相对地址 */
    }
    const key = `${n.method} ${p}`;
    const g =
      groups.get(key) ||
      { key, method: n.method, path: p, count: 0, statuses: new Set(), reqSamples: [], respSamples: [], arrays: [], mime: n.mime };
    g.count += 1;
    g.statuses.add(n.status);
    if (n.postData && g.reqSamples.length < 2) g.reqSamples.push(n.postData);
    const isJson = !!n.body && (/json/i.test(n.mime) || /^\s*[[{]/.test(n.body));
    if (isJson && g.respSamples.length < 1) g.respSamples.push(n.body.slice(0, 3000));
    if (isJson) {
      try {
        const json = JSON.parse(n.body);
        const found = [];
        arrPath(json, '', 0, found);
        // 顺手抓 total：平台常常只返回当前页，真实条数在 total 里
        const totals = [];
        const findTotals = (node, depth) => {
          if (!node || typeof node !== 'object' || depth > 3) return;
          for (const [k, v] of Object.entries(node)) {
            if (typeof v === 'number' && /^total/i.test(k)) totals.push(v);
            else if (v && typeof v === 'object') findTotals(v, depth + 1);
          }
        };
        findTotals(json, 0);
        if (totals.length) g.total = Math.max(g.total || 0, ...totals);
        for (const f of found) {
          if (!f.items.length) continue;
          const key2 = f.path || '(根)';
          const existing = g.arrays.find((x) => x.path === key2);
          const rec = { path: key2, count: f.items.length, keys: Object.keys(f.items.find((x) => x && typeof x === 'object') || {}).slice(0, 25) };
          if (!existing) g.arrays.push(rec);
          else {
            existing.count = Math.max(existing.count, rec.count);
            existing.keys = rec.keys.length > existing.keys.length ? rec.keys : existing.keys;
          }
        }
      } catch {
        /* 不是完整 JSON */
      }
    }
    groups.set(key, g);
  }

  const listAll = [...groups.values()].sort((a, b) => b.count - a.count);
  L.push('## 接口清单（按调用次数）');
  L.push('');
  if (!listAll.length) L.push('_没有捕获到 XHR/Fetch 请求_');
  for (const g of listAll.slice(0, 40)) {
    L.push(`### ${g.method} \`${g.path}\`  ×${g.count}`);
    L.push(`- 状态：${[...g.statuses].join(' / ')}；类型：${g.mime || '-'}`);
    if (g.reqSamples.length) {
      for (const s of g.reqSamples) L.push(`- 请求参数：\`${redactParams(s).slice(0, 400)}\``);
    }
    for (const a of g.arrays.slice(0, 4)) {
      L.push(`- 数组 \`${a.path}\`：${a.count} 条；字段：${a.keys.join(', ')}`);
    }
    if (g.total) L.push(`- 声明的 total：${g.total}`);
    if (g.respSamples.length) L.push(`- 响应样例：\`${String(g.respSamples[0]).replace(/\s+/g, ' ').slice(0, 400)}\``);
    L.push('');
  }

  // 疑似名单接口
  const cands = [];
  for (const g of groups.values()) {
    const best = g.arrays.sort((a, b) => b.count - a.count)[0];
    if (!best) continue;
    const nameKeys = best.keys.filter((k) => /name|姓名|xm|student|学号|no/i.test(k));
    cands.push({ path: g.path, method: g.method, count: best.count, total: g.total, arr: best.path, keys: best.keys, nameKeys });
  }
  cands.sort((a, b) => Math.max(b.count, b.total || 0) - Math.max(a.count, a.total || 0));
  L.push('## 疑似名单接口（按返回记录数排序）');
  L.push('');
  if (!cands.length) L.push('_没有返回数组的接口_');
  cands.slice(0, 10).forEach((c, i) => {
    L.push(`${i + 1}. \`${c.method} ${c.path}\` → \`${c.arr}\` ${c.count} 条${c.total ? `（total ${c.total}）` : ''}`);
    L.push(`   字段：${c.keys.slice(0, 15).join(', ')}${c.nameKeys.length ? `　｜　疑似姓名/学号：${c.nameKeys.join(', ')}` : ''}`);
  });
  L.push('');

  // 日志
  const errs = events.filter((e) => e.type === 'error');
  const logs = events.filter((e) => e.type === 'console' && ['error', 'warn'].includes(e.level));
  L.push('## 前端日志');
  L.push('');
  L.push(`- JS 异常 ${errs.length} 条，console.error/warn ${logs.length} 条`);
  [...errs, ...logs].slice(0, 15).forEach((e) => L.push(`- ${e.t} \`${String(e.message || e.text).slice(0, 200)}\``));
  L.push('');

  L.push('## 文件');
  L.push('');
  L.push('- `events.jsonl` 交互/导航/日志（一行一条）');
  L.push('- `network.jsonl` 请求与响应体（一行一条）');
  L.push('- `screens/` 关键步骤截图');
  L.push('');

  return L.join('\n');
}

/* ---------------- CLI ---------------- */

const isMain = (() => {
  try {
    return path.resolve(fileURLToPath(import.meta.url)) === path.resolve(process.argv[1] || '');
  } catch {
    return false;
  }
})();

if (isMain) {
  const args = Object.fromEntries(
    process.argv.slice(2).map((a) => {
      const m = a.match(/^--([^=]+)(?:=(.*))?$/);
      return m ? [m[1], m[2] === undefined ? true : m[2]] : [a, true];
    })
  );

  const url = args.url || 'https://vms.zyh365.com/';
  const seconds = Number(args.seconds) || 0;
  const minutes = Number(args.minutes) || 0;

  console.log('');
  console.log('  会话录制探针');
  console.log('  起始页：' + url);
  console.log('  说明：会打开一个新的 Edge 窗口（独立 profile），你在里面登录并操作即可。');
  console.log('');

  await recordSession({
    url,
    seconds,
    minutes,
    headless: !!args.headless,
    shots: args.shots !== 'off',
    stopOnEnter: !seconds && !minutes && !args.headless,
    outDir: args.out ? String(args.out) : undefined,
  });
}
