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
  let cachedCode = null;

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

  /** 登录页状态：整条 /login/ 路径（login.do、submit.do）都算未登录，页面报错也算 */
  async function loginState(p) {
    const url = p.url();
    // 整条 /login/ 路径（login.do、submit.do）都算未登录；不在站内也算未登录
    const onLogin = /\/login\//i.test(url) || !/vms\.zyh365\.com/i.test(url);
    const text = await p
      .evaluate(() => (document.body?.innerText || '').slice(0, 300))
      .catch(() => '');
    const error = /用户名或密码错误/.test(text)
      ? '用户名或密码错误'
      : /验证码/.test(text) && /错误/.test(text)
        ? '需要验证码'
        : '';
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
      let p;
      try {
        p = await page();
      } catch (e) {
        if (e.code === 'NO_BROWSER') return { ok: false, needLogin: true, reason: e.message };
        throw e;
      }
      const ok = await detectLogin(p);
      if (!ok) return { ok: false, needLogin: true, reason: '志愿汇未登录：请点顶栏「登录志愿汇」' };
      if (!activityId) {
        return { ok: false, reason: '未绑定活动：请从平台拉取活动并选择' };
      }
      return { ok: true };
    },

    /**
     * 自动登录志愿汇。
     * 账密只在服务端读取（.local/志愿汇账号密码.txt），不下发到前端。
     *
     * 踩过的坑：点「登录」后平台会 alert() 报错，而 puppeteer 默认不处理对话框，
     * 页面 JS 线程被阻塞，evaluate 一直挂到协议超时（180s），接口表现为“无响应”。
     * 所以必须先挂 dialog 监听，并把弹窗文案带回来。
     */
    async autoLogin() {
      const cred = loadCred('zyh');
      if (!cred) return { ok: false, message: '未找到志愿汇账号密码文件（.local/志愿汇账号密码.txt）' };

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

        // 提交会触发整页跳转，evaluate 常以 "Execution context was destroyed" 结束，属正常
        // 注意：页面的 doSubmit() 并不直接提交。它先 RSA 加密密码，再请求
        // /find/needResetPwdIdcard.do 判断“是否必须先改密”，只有返回 needReset=0 才 submit()。
        // 任何异常都会 alert + 重载，字段被清空，看起来像“没反应”。
        // 这里复用页面自己的加密函数，跳过那一步校验直接提交。
        const clickResult = await withTimeout(
          p
            .evaluate(async (user, pass) => {
              const $ = window.jQuery;
              if (!$) return { ok: false, error: '页面未加载 jQuery' };
              $('#loginName').val(user);
              $('#loginPWD').val(pass);
              if (!$('#xuzhi').prop('checked')) $('#xuzhi').click();

              try {
                // 公钥由页面启动时异步拉取，可能还没到，缺了就自己取一次
                if (!$('#exponent').val() || !$('#modulus').val()) {
                  const r = await fetch(location.origin + '/rsa/keyPair.do', {
                    method: 'POST',
                    credentials: 'include',
                    headers: { 'X-Requested-With': 'XMLHttpRequest' },
                  });
                  const d = await r.json();
                  $('#exponent').val(d.exponent);
                  $('#modulus').val(d.modulus);
                }
                const exponent = $('#exponent').val();
                const modulus = $('#modulus').val();
                if (!exponent || !modulus) return { ok: false, error: '缺少 RSA 公钥' };

                window.setMaxDigits(130);
                const key = new window.RSAKeyPair(exponent, '', modulus);
                const enc = window.encryptedString(key, $.trim($('#loginPWD').val()));
                // ticket 在页面里是硬编码常量
                $('#loginPWD').val(new window.Base64().encode(enc + '391459'));
              } catch (e) {
                return { ok: false, error: '密码加密失败：' + e.message };
              }

              $('#loginForm').submit();
              return { ok: true };
            }, cred.user, cred.pass)
            .catch((e) => ({ ok: false, error: e.message })),
          10000,
          { ok: false, error: '页面提交超时' }
        );
        if (clickResult && clickResult.ok === false) {
          return { ok: false, message: '志愿汇登录失败：' + clickResult.error };
        }

        for (let i = 0; i < 20; i++) {
          await new Promise((r) => setTimeout(r, 1000));
          const st = await loginState(p);
          if (!st.onLogin || st.error) break;
          if (p.__lastDialog) break;
        }
      } finally {
        /* 对话框由 page() 里的常驻监听处理，这里不用摘 */
      }

      const st = await loginState(p);
      if (!st.onLogin && !st.error) return { ok: true, message: '志愿汇已自动登录' };
      if (st.error === '用户名或密码错误') {
        const masked = cred.user.replace(/^(.{3}).*(.{4})$/, '$1****$2');
        return {
          ok: false,
          message: `平台返回「用户名或密码错误」（文件里的账号是 ${masked}），请核对 .local/志愿汇账号密码.txt`,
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
      if (cachedCode) return cachedCode;

      const p = await page();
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

    async refreshCode() {
      cachedCode = null;
      const c = await this.readCode();
      return { ok: c.kind !== 'none', message: c.kind === 'none' ? c.note : '已重新读取' };
    },

    async readRoster() {
      const p = await page();
      const frame = await businessFrame(p);
      const rows = [];
      const pageSize = 500;
      for (let pageNo = 1; pageNo <= 10; pageNo++) {
        const r = await postJson(
          frame,
          '/activity/sign/historyVolunteerDuration.do',
          { activityid: activityId, page: pageNo, rows: pageSize },
          ctx
        );
        const list = Array.isArray(r?.rows) ? r.rows : Array.isArray(r?.data) ? r.data : [];
        rows.push(...list);
        const total = Number(r?.total ?? list.length);
        if (!list.length || rows.length >= total) break;
        await new Promise((res) => setTimeout(res, 350)); // 分页之间留出间隔
      }

      const signed = rows.map((r) => ({
        id: String(r.volunteerid ?? r.vcode ?? r.mphone ?? ''),
        name: r.volunteername || r.name || '',
        no: String(r.vcode ?? r.studentId ?? ''),
        raw: { value: r.value, hisduration: r.hisduration },
      }));

      return {
        expected: null, // 志愿汇只给“已签到”，应到名单由本地排班表提供
        signed,
        source: `志愿汇 historyVolunteerDuration（${signed.length} 人）`,
      };
    },
  };
}
