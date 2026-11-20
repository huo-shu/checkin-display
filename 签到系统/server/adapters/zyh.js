import { fetchInPage } from '../browser.js';
import { assertReadOnly } from '../guard.js';
import { loadCred } from '../credentials.js';

const HOST = 'vms.zyh365.com';
const BASE = 'https://vms.zyh365.com';

function abs(frame, p) {
  try {
    return new URL(p, frame.url()).href;
  } catch {
    return BASE + p;
  }
}

async function postJson(frame, path, params, ctx) {
  const url = abs(frame, path);
  assertReadOnly(url);
  const text = await fetchInPage(frame, url, { method: 'POST', params, audit: ctx.audit });
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`返回不是 JSON（可能是登录失效）：${text.slice(0, 120)}`);
  }
}

/**
 * 志愿汇组织版适配器（只读）。
 *
 * 依据 docs/平台操作手册.md 实测过的接口：
 *  - 签到人员与时数：POST /activity/sign/historyVolunteerDuration.do  （参数 activityid，小写 d）
 *  - 活动签到记录页：GET /activity/sign/activity.do?id=<活动id>
 *
 * 刻意不做的事：不点“导出”、不点“查询/翻页”按钮。前者会在服务端生成文件、有明显副作用；
 * 后者会触发 initGrid() 重建表格、把每页条数重置。这里直接打列表接口，翻页在请求层完成。
 */
export function createZyhAdapter(stage, ctx) {
  const cfg = stage.config || {};
  const activityId = (cfg.activityId || '').trim();
  const ORG_NAME = cfg.orgName || '应急管理大学青年志愿者';
  let cachedCode = null;
  let orgIdCache = (cfg.orgId || '').trim();

  /** 所属组织 id：配置优先，否则按名称在部门字典里精确匹配 */
  async function resolveOrgId(p) {
    if (orgIdCache) return orgIdCache;
    const json = await postAnywhere(p, '/sys/department/listFromCache.do', { page: '1', rows: '100' });
    const rows = Array.isArray(json?.rows) ? json.rows : Array.isArray(json) ? json : [];
    const name = (r) => String(r.name || r.deptname || '').trim();

    const hit = rows.find((r) => name(r) === ORG_NAME) || rows.find((r) => name(r).includes(ORG_NAME));
    const found = hit || rows.find((r) => /青年志愿者/.test(name(r)) && !/学院|学部|书院|研究生院|团总支/.test(name(r)));
    if (!found) throw new Error(`未找到所属组织「${ORG_NAME}」，可在 config 里填 orgId`);
    orgIdCache = String(found._id);
    return orgIdCache;
  }

  const isOurOrg = (r) =>
    String(r.deptid || '') === orgIdCache || String(r.deptname || '').trim() === ORG_NAME;

  async function page() {
    const p = await ctx.browser.pageFor(HOST, { url: BASE + '/' });
    // 常驻对话框处理：平台的 alert 会阻塞页面 JS 线程，evaluate 会一直不返回
    if (!p.__zyhDialogHooked) {
      p.__zyhDialogHooked = true;
      p.on('dialog', async (d) => {
        p.__lastDialog = d.message();
        await d.dismiss().catch(() => {});
      });
    }
    return p;
  }

  /** 清掉可能已经弹着、没人处理的对话框（CDP 层直接处理） */
  async function clearDialogs(p) {
    try {
      const cdp = await p.createCDPSession();
      await cdp.send('Page.handleJavaScriptDialog', { accept: false }).catch(() => {});
      await cdp.detach().catch(() => {});
    } catch {
      /* 没有弹窗时会报错，忽略 */
    }
  }

  async function businessFrame(p) {
    // 业务页在 #detail 这个 iframe 里，优先取它
    return ctx.browser.frameOf(p, (fr) => {
      if (fr.name() === 'detail') return true;
      return fr.url().includes('/activity/sign/');
    });
  }

  /**
   * 优先在业务 iframe 里发请求；iframe 被销毁/换页时回退到顶层页面。
   * 只用一个 frame 的话，菜单切换后旧 iframe 已 detach，fetch 会直接 "Failed to fetch"。
   */
  async function postAnywhere(p, pathname, params) {
    const frames = [];
    const biz = await businessFrame(p).catch(() => null);
    if (biz) frames.push(biz);
    frames.push(p);

    let lastErr = null;
    for (const f of frames) {
      try {
        return await postJson(f, pathname, params, ctx);
      } catch (e) {
        lastErr = e;
        if (!/Failed to fetch|Execution context|detached|Cannot find context/i.test(e.message)) throw e;
      }
    }
    throw lastErr || new Error('请求失败');
  }

  /** 登录页状态：整条 /login/ 路径（login.do、submit.do）都算未登录，页面报错也算 */
  async function loginState(p) {
    const url = p.url();
    // 不在站内也算未登录
    const onLogin = /\/login\//i.test(url) || !/vms\.zyh365\.com/i.test(url);
    const text = await Promise.race([
      p
        .evaluate(() => (document.body?.innerText || '').slice(0, 300))
        .catch(() => ''),
      new Promise((r) => setTimeout(() => r('__TIMEOUT__'), 3000)),
    ]);

    // 读不到页面文本，通常是弹窗把渲染线程卡住了：清一次再重试
    if (text === '__TIMEOUT__') {
      await clearDialogs(p);
      const retry = await Promise.race([
        p
          .evaluate(() => (document.body?.innerText || '').slice(0, 300))
          .catch(() => ''),
        new Promise((r) => setTimeout(() => r(''), 2000)),
      ]);
      return { onLogin, error: '', text: retry || '', stalled: true };
    }

    const error = /用户名或密码错误/.test(text) ? '用户名或密码错误' : '';
    return { onLogin, error, text };
  }

  async function detectLogin(p) {
    const st = await loginState(p);
    return !st.onLogin && !st.error;
  }

  return {
    id: stage.id,
    kind: 'zyh',

    async ensureReady() {
      if (!activityId) {
        return { ok: false, needActivity: true, reason: '未绑定活动：请到控制台「活动绑定 · 志愿汇」选择活动' };
      }
      let p;
      try {
        p = await page();
      } catch (e) {
        if (e.code === 'NO_BROWSER') return { ok: false, needLogin: true, reason: e.message };
        throw e;
      }
      const ok = await detectLogin(p);
      if (!ok) return { ok: false, needLogin: true, reason: '志愿汇未登录：请点右上角「登录志愿汇」' };
      return { ok: true };
    },

    /**
     * 自动登录志愿汇。
     * 账密只在服务端读取（data/credentials.json），不下发到前端。
     *
     * 踩过的坑：点「登录」后平台会 alert() 报错，而 puppeteer 默认不处理对话框，
     * 页面 JS 线程被阻塞，evaluate 一直挂到协议超时（180s），接口表现为“无响应”。
     * 所以必须先挂 dialog 监听，并把弹窗文案带回来。
     */
    async autoLogin() {
      const cred = loadCred('zyh');
      if (!cred) return { ok: false, message: '未配置志愿汇账号：请到控制台「平台账号」添加，或用「导入账号」迁移' };

      const p = await page();
      await clearDialogs(p);
      if (await detectLogin(p)) return { ok: true, message: '志愿汇已是登录状态' };

      p.__lastDialog = '';

      const withTimeout = (promise, ms, fallback) =>
        Promise.race([promise, new Promise((r) => setTimeout(() => r(fallback), ms))]);

      try {
        await withTimeout(p.goto(BASE + '/', { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {}), 32000, null);

        await withTimeout(
          p.waitForSelector('#loginName', { timeout: 15000 }),
          16000,
          null
        ).catch(() => {});
        if (!(await p.$('#loginName'))) return { ok: false, message: '没找到登录表单，请在窗口里手动登录一次' };

        // 用真实的键盘/鼠标事件（CDP 派发），不要 el.click() 塞在 evaluate 里：
        // doSubmit 里的同步加密 + ajax 会把 evaluate 的调用栈占满，evaluate 永远不返回。
        await p.focus('#loginName').catch(() => {});
        await p.evaluate(() => {
          const el = document.getElementById('loginName');
          if (el) el.value = '';
        });
        await p.type('#loginName', cred.user, { delay: 25 }).catch(() => {});

        await p.focus('#loginPWD').catch(() => {});
        await p.evaluate(() => {
          const el = document.getElementById('loginPWD');
          if (el) el.value = '';
        });
        await p.type('#loginPWD', cred.pass, { delay: 25 }).catch(() => {});

        // 勾选须知（复选框可能是样式隐藏的，直接置位最稳）
        await p
          .evaluate(() => {
            const cb = document.getElementById('xuzhi');
            if (cb && !cb.checked) cb.checked = true;
          })
          .catch(() => {});

        // 真实鼠标点击「登录」按钮
        const btnSel = 'input[onclick*="doSubmit"]';
        const btn = await p.$(btnSel);
        if (!btn) return { ok: false, message: '找不到登录按钮' };
        await Promise.race([btn.click().catch(() => {}), new Promise((r) => setTimeout(r, 8000))]);

        // 等跳转：只用 URL 判断，不碰渲染线程（提交期间它可能正忙）
        const t0 = Date.now();
        while (Date.now() - t0 < 25000) {
          if (!/\/login\//i.test(p.url())) break;
          await new Promise((r) => setTimeout(r, 600));
        }
      } finally {
        /* 对话框由 page() 里的常驻监听处理，这里不用摘 */
      }

      const st = await loginState(p);
      if (!st.onLogin && !st.error) return { ok: true, message: '志愿汇已自动登录' };
      if (/新密码|确认密码|重新设置密码/.test(st.text)) {
        return { ok: false, message: '该账号被要求先修改密码，请在窗口里手动完成一次改密后再试' };
      }
      if (st.error === '用户名或密码错误') {
        const masked = cred.user.replace(/^(.{3}).*(.{4})$/, '$1****$2');
        return {
          ok: false,
          message: `平台返回「用户名或密码错误」（账号 ${masked}）。若确认账密无误，可能是页面加密用的 ticket 已变化，请把窗口留着由人工登录一次`,
        };
      }
      const dialogMsg = p.__lastDialog || '';
      if (dialogMsg) return { ok: false, message: '志愿汇登录失败：' + dialogMsg };
      const cur = p.url();
      return { ok: false, message: `志愿汇登录未完成（当前页 ${cur.replace(/^https?:\/\/[^/]+/, '')}），请手动登录一次` };
    },

    async readCode() {
      if (cfg.manualCode) {
        return { kind: 'text', text: String(cfg.manualCode), note: '手动录入的编码' };
      }
      if (!activityId) {
        return { kind: 'none', note: '未绑定活动：请到控制台「活动绑定 · 志愿汇」选择活动' };
      }
      // 必须先确认会话可用：否则会把上次存的编码当成"当前有效"显示出来
      let p;
      try {
        p = await page();
      } catch {
        return { kind: 'none', note: '等待登录志愿汇' };
      }
      const st = await loginState(p);
      if (st.onLogin) return { kind: 'none', note: '等待登录志愿汇' };

      // 活动编码在「签到活动管理」列表里才有值，选中活动时就带过来了
      if (cfg.activityCode) {
        return { kind: 'text', text: String(cfg.activityCode), note: '来自活动列表' };
      }
      if (cachedCode) return cachedCode;

      if (cfg.codePageUrl && activityId) {
        const target = cfg.codePageUrl.replace('{activityId}', activityId);
        await p.goto(abs(p.mainFrame(), target), { waitUntil: 'domcontentloaded', timeout: 45000 }).catch(() => {});
        await new Promise((r) => setTimeout(r, 1800));
      }

      // 在页面上把可见文本拼起来再正则，避免依赖具体 DOM 结构
      const texts = [];
      for (const fr of p.frames()) {
        const t = await fr.evaluate(() => document.body?.innerText || '').catch(() => '');
        if (t) texts.push(t);
      }
      const all = texts.join('\n');
      const re = new RegExp(cfg.codeRegex || '活动编码[：:\\s]*([0-9]{4,10})');
      const m = all.match(re);
      if (m) {
        cachedCode = { kind: 'text', text: m[1], note: '从页面识别' };
        return cachedCode;
      }
      return {
        kind: 'none',
        note: '未能从页面识别活动编码。可在 config.json 里填 manualCode，或调整 codeRegex。',
      };
    },

    /** 诊断：把登录页当前状态原样带回来，用于判断是没填上、还是提交报错 */
    async debugPage() {
      const p = await page();
      return p.evaluate(() => {
        const g = (id) => document.getElementById(id);
        const txt = (document.body.innerText || '').replace(/\s+/g, ' ');
        return {
          url: location.href,
          title: document.title,
          loginNameLen: (g('loginName')?.value || '').length,
          pwdLen: (g('loginPWD')?.value || '').length,
          agreeChecked: !!g('xuzhi')?.checked,
          hasSubmit: Array.from(document.querySelectorAll('[onclick]')).some((e) =>
            /doSubmit/.test(e.getAttribute('onclick') || '')
          ),
          captcha: !!document.querySelector('#captcha, input[placeholder*="验证码"], img[src*="captcha"], img[src*="verify"]'),
          text: txt.slice(0, 400),
        };
      });
    },

    /** 维护：只清本站 cookie，用于验证“冷启动能否自动登录”，或登录态卡死时重置 */
    async resetSession() {
      const p = await page();
      const cdp = await p.createCDPSession();
      const { cookies } = await cdp.send('Network.getCookies', { urls: [BASE + '/'] });
      for (const c of cookies) {
        await cdp.send('Network.deleteCookies', { name: c.name, domain: c.domain, path: c.path }).catch(() => {});
      }
      await cdp.detach().catch(() => {});
      await p.goto(BASE + '/login/login.do', { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
      return { ok: true, cleared: cookies.length };
    },

    /** 诊断：看活动列表接口的真实结构 */
    async debugActivities() {
      const p = await page();
      const res = await postAnywhere(p, '/activity/manage_cp/listFromCache.do', { page: '1', rows: '20' });
      const arr = res?.rows || res?.data || (Array.isArray(res) ? res : []);
      return { total: res?.total ?? null, keys: Object.keys(arr[0] || {}), sample: arr.slice(0, 2) };
    },

    /** 诊断：只读 POST 任意 .do 接口，用来看列表/字典结构（受只读护栏约束） */
    async diagPost(pathname, params) {
      const p = await page();
      const { __sample, ...query } = params || {};
      const json = await postAnywhere(p, pathname, query);
      const arr = json?.rows || json?.data || (Array.isArray(json) ? json : []);
      return {
        total: json?.total ?? null,
        count: Array.isArray(arr) ? arr.length : 0,
        keys: Object.keys((Array.isArray(arr) ? arr[0] : arr) || {}),
        sample: Array.isArray(arr) ? arr.slice(0, Number(__sample) || 3) : arr,
      };
    },

    /**
     * 活动列表：签到活动管理里「所属组织 = 校青协、近一个月发布」的活动。
     *
     * 两个坑：
     * 1. 接口的 createtimeFrom/To 传常见日期格式会返回 0 条 → 时间在本地筛。
     * 2. deptid 参数后端根本没过滤（返回的是全校活动）→ 组织也在本地筛。
     *    实测 200 条里只有 58 条属于「应急管理大学青年志愿者」。
     */
    async listActivities() {
      const p = await page();
      const orgId = await resolveOrgId(p);

      // 后端 total 不可信（约等于 rows+1）；按页拉，连续两页没有新的本组织活动就停。
      // 实测通常 1 页就能覆盖近一个月的全部活动，比固定拉 5 页快 3~4 倍。
      const seen = new Set();
      const rows = [];
      let dry = 0;
      for (let pageNo = 1; pageNo <= 5; pageNo++) {
        const json = await postAnywhere(p, '/activity/manage_cp/listFromCache.do', {
          title: '',
          showTotal: '0',
          actcode: '',
          status: '',
          year: String(new Date().getFullYear()),
          sort: 'createtime',
          order: 'desc',
          createtimeFrom: '',
          createtimeTo: '',
          acttypeStr: '',
          page: String(pageNo),
          rows: '200',
        });
        const list = Array.isArray(json?.rows) ? json.rows : [];
        let added = 0;
        for (const r of list) {
          const k = String(r._id || '');
          if (!k || seen.has(k)) continue;
          seen.add(k);
          rows.push(r);
          added += 1;
        }
        const fresh = list.filter(
          (r) => Number(r.createtime) >= Date.now() - 30 * 24 * 3600 * 1000 && isOurOrg(r)
        ).length;
        dry = fresh ? 0 : dry + 1;
        if (list.length < 200 || added === 0 || dry >= 2) break;
      }
      if (!rows.length) return { items: [], keys: [], note: '平台没有返回活动' };

      const fmt = (ts) => {
        if (!ts) return '';
        const d = new Date(ts);
        const p2 = (n) => String(n).padStart(2, '0');
        return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}`;
      };

      const since = Date.now() - 30 * 24 * 3600 * 1000;
      const items = rows
        // 后端 deptid 参数无效，必须本地按所属组织过滤
        .filter(isOurOrg)
        .filter((r) => Number(r.createtime) >= since)
        .sort((a, b) => Number(b.createtime) - Number(a.createtime))
        .map((r) => ({
          id: String(r._id || ''),
          title: String(r.title || '').trim(),
          start: fmt(r.createtime),
          end: '',
          detail: {
            所属组织: r.deptname || '',
            发布时间: fmt(r.createtime),
            活动编码: r.actcode || '—',
            签到人数: String(r.signnum ?? ''),
            状态: String(r.status ?? ''),
          },
        }))
        .filter((x) => x.id && x.title);

      return {
        items,
        keys: Object.keys(rows[0] || {}),
        mapping: { idKey: '_id', titleKey: 'title', filter: `${ORG_NAME} · 近 30 天发布` },
        unique: { raw: rows.length, kept: items.length, capped: rows.length >= 200 },
      };
    },

    /** 诊断：读任意站内 GET 页面，找时间/地点字段（只读） */
    async diagGet(pathname) {
      const p = await page();
      const url = abs(p.mainFrame(), pathname);
      const r = await p.evaluate(async (u) => {
        const res = await fetch(u, { credentials: 'include' });
        const t = await res.text();
        return { status: res.status, text: t };
      }, url);
      const grab = (re) => {
        const out = [];
        const g = new RegExp(re, 'gi');
        let m;
        while ((m = g.exec(r.text)) && out.length < 4) {
          out.push(r.text.slice(Math.max(0, m.index - 30), m.index + 90).replace(/\s+/g, ' '));
        }
        return out;
      };
      return {
        status: r.status,
        len: r.text.length,
        time: grab('活动时间|开始时间|activity_start|startTime|start_time'),
        venue: grab('活动地点|活动地址|地点|address|place|venue'),
      };
    },

    /** 诊断：把站内页面原文落盘，便于本地检索字段 */
    async diagDumpPage(pathname) {
      const p = await page();
      const url = abs(p.mainFrame(), pathname);
      const html = await p.evaluate(async (u) => {
        const res = await fetch(u, { credentials: 'include' });
        return res.text();
      }, url);
      const fs = await import('node:fs');
      const path = await import('node:path');
      const file = path.join(process.cwd(), 'data', 'diag', 'zyh-page.html');
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, html, 'utf8');
      return { file, len: html.length };
    },

    async refreshCode() {
      cachedCode = null;
      const c = await this.readCode();
      return { ok: c.kind !== 'none', message: c.kind === 'none' ? c.note : '已重新读取' };
    },

    async readRoster() {
      const p = await page();
      const rows = [];
      const pageSize = 500;
      for (let pageNo = 1; pageNo <= 10; pageNo++) {
        const r = await postAnywhere(p, '/activity/sign/historyVolunteerDuration.do', {
          activityid: activityId,
          page: pageNo,
          rows: pageSize,
        });
        const list = Array.isArray(r?.rows) ? r.rows : Array.isArray(r?.data) ? r.data : [];
        rows.push(...list);
        const total = Number(r?.total ?? list.length);
        if (!list.length || rows.length >= total) break;
        await new Promise((res) => setTimeout(res, 350)); // 分页之间留出间隔
      }

      const signed = rows.map((r) => {
        // 该接口没有 signintime，签到时间在 updatetime（毫秒时间戳）
        const raw = r.signintime || '';
        const ts = Number(r.updatetime) || (raw ? Date.parse(String(raw).replace(' ', 'T')) : 0);
        return {
          id: String(r.volunteerid ?? r.vcode ?? r.mphone ?? ''),
          name: r.volunteername || r.name || '',
          // 志愿汇不展示志愿者编号，改为展示签到时间（名单按时间倒序，最新在最上面）
          no: '',
          signAt: Number.isFinite(ts) ? ts : 0,
          signTime: raw,
          raw: { value: r.value, hisduration: r.hisduration },
        };
      });

      return {
        expected: null, // 志愿汇只给“已签到”，不设应到名单
        signed,
        source: `志愿汇 historyVolunteerDuration（${signed.length} 人，按签到时间倒序）`,
      };
    },

    /**
     * 活动时间/地点：志愿汇的活动设置（编辑页）里有，
     * 但值在页面内的 JSON 里，不在可见文本中——所以必须读源码而不是 innerText。
     */
    async readMeta() {
      if (!activityId) return { time: '', venue: '', source: '' };
      try {
        const p = await page();
        const url = abs(p.mainFrame(), `/activity/manage_cp/edit.do?id=${activityId}`);
        const html = await p.evaluate(async (u) => {
          const res = await fetch(u, { credentials: 'include' });
          return res.text();
        }, url);

        const pick = (k) => (html.match(new RegExp('"' + k + '"\\s*:\\s*"([^"]*)"')) || [])[1] || '';
        const start = pick('actstarttime');
        const end = pick('actendtime');
        const placeName = pick('placeName');
        const addr = pick('actaddress');

        const time = start === end || !end ? start : `${start} ~ ${end}`;
        const venue = [placeName, addr].filter(Boolean).join(' · ');
        if (time || venue) return { time, venue, source: '志愿汇活动设置' };
      } catch {
        /* 读不到就留空 */
      }
      return { time: '', venue: '', source: '' };
    },
  };
}
