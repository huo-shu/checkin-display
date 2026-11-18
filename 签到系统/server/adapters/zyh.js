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
    return ctx.browser.pageFor(HOST, { url: BASE + '/' });
  }

  async function businessFrame(p) {
    // 业务页在 #detail 这个 iframe 里，优先取它
    return ctx.browser.frameOf(p, (fr) => {
      if (fr.name() === 'detail') return true;
      return fr.url().includes('/activity/sign/');
    });
  }

  async function detectLogin(p) {
    const url = p.url();
    if (/\/login\/login\.do/i.test(url)) return false;
    const frames = p.frames();
    if (frames.some((f) => /\/login\/login\.do/i.test(f.url()))) return false;
    return true;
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
     * 账密只在服务端读取（.local/志愿汇账号密码.txt），不下发到前端——
     * 大屏操作人不该看到管理后台的账号。
     */
    async autoLogin() {
      const cred = loadCred('zyh');
      if (!cred) return { ok: false, message: '未找到志愿汇账号密码文件（.local/志愿汇账号密码.txt）' };

      const p = await page();
      if (await detectLogin(p)) return { ok: true, message: '志愿汇已是登录状态' };

      await p.goto(BASE + '/', { waitUntil: 'domcontentloaded', timeout: 45000 }).catch(() => {});
      await p.waitForSelector('#loginName', { timeout: 20000 }).catch(() => {});
      if (!(await p.$('#loginName'))) return { ok: false, message: '没找到登录表单，请在窗口里手动登录一次' };

      // 提交会触发整页跳转，evaluate 常以 "Execution context was destroyed" 结束，属正常
      await p
        .evaluate((user, pass) => {
          document.getElementById('loginName').value = user;
          document.getElementById('loginPWD').value = pass;
          const agree = document.getElementById('xuzhi');
          if (agree) agree.checked = true;
          const btn = Array.from(document.querySelectorAll('[onclick]')).find((e) =>
            /doSubmit/.test(e.getAttribute('onclick') || '')
          );
          if (btn) btn.click();
        }, cred.user, cred.pass)
        .catch(() => {});

      for (let i = 0; i < 25; i++) {
        await new Promise((r) => setTimeout(r, 1000));
        if (await detectLogin(p)) break;
      }
      const ok = await detectLogin(p);
      return { ok, message: ok ? '志愿汇已自动登录' : '自动登录未完成，请在窗口里手动登录' };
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
