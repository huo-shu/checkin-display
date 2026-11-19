import fs from 'node:fs';
import puppeteer from 'puppeteer-core';
import { PROFILE, SHOTS } from './paths.js';

const EDGE_CANDIDATES = [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
];

/**
 * 浏览器会话。
 *
 * 关键取舍：不自动登录。
 * 志愿汇的登录密码在页面里做 RSA 加密，第二课堂有人机拖拽验证——两条路都不适合脚本代填，
 * 更重要的是“自动登录”属于对平台的写操作风险面。这里只做一件事：
 * 打开一个带持久化 profile 的可见浏览器，让人自己登录一次，之后复用 cookie。
 */
export class BrowserSession {
  constructor({ insecureOrigins = [] } = {}) {
    this.browser = null;
    this.launching = null;
    this.lastError = '';
    this.startedAt = 0;
    // 只有用户显式点过“登录”才允许拉起浏览器：避免服务一启动就弹窗
    this.allowLaunch = false;
    // host -> Page：按站点记住标签页。登录跳转到 CAS 后 URL 会变，靠 URL 匹配会认不出来，
    // 于是每次轮询都新开一个标签，把用户正在登录的那个顶掉。
    this.tabs = new Map();
    // 校内系统常是纯 http + 私有网段（如 10.30.2.98），Chromium 会以
    // 「公网上下文访问私有网络」为由直接拦成 ERR_BLOCKED_BY_CLIENT。
    // 这两个参数只把指定 origin 标记为可信，不关闭证书校验。
    this.insecureOrigins = insecureOrigins.filter(Boolean);
  }

  extraArgs() {
    if (!this.insecureOrigins.length) return [];
    return [
      `--unsafely-treat-insecure-origin-as-secure=${this.insecureOrigins.join(',')}`,
      '--disable-features=BlockInsecurePrivateNetworkRequests',
    ];
  }

  executablePath() {
    if (process.env.EDGE_PATH && fs.existsSync(process.env.EDGE_PATH)) return process.env.EDGE_PATH;
    for (const p of EDGE_CANDIDATES) if (fs.existsSync(p)) return p;
    throw new Error('未找到 Microsoft Edge，可在环境变量 EDGE_PATH 指定浏览器路径');
  }

  async ensure() {
    if (this.browser && this.browser.connected) return this.browser;
    if (!this.allowLaunch) {
      const e = new Error('浏览器尚未启动：请到控制台点「登录第二课堂」或「登录志愿汇」');
      e.code = 'NO_BROWSER';
      throw e;
    }
    if (this.launching) return this.launching;
    this.launching = (async () => {
      try {
        this.browser = await puppeteer.launch({
          executablePath: this.executablePath(),
          headless: false,
          defaultViewport: null,
          userDataDir: PROFILE,
          args: [
            '--start-maximized',
            '--disable-blink-features=AutomationControlled',
            '--no-first-run',
            '--no-default-browser-check',
            ...this.extraArgs(),
          ],
          protocolTimeout: 120000,
        });
        this.startedAt = Date.now();
        this.lastError = '';
        this.browser.on('disconnected', () => {
          this.browser = null;
          this.tabs.clear();
        });
        return this.browser;
      } catch (e) {
        this.lastError = e.message;
        this.browser = null;
        throw new Error(`启动浏览器失败：${e.message}`);
      } finally {
        this.launching = null;
      }
    })();
    return this.launching;
  }

  async pages() {
    const b = await this.ensure();
    return b.pages();
  }

  /** 找到（或新开）目标站点的标签页 */
  async pageFor(host, { url, focus = false } = {}) {
    const b = await this.ensure();

    const cached = this.tabs.get(host);
    if (cached && !cached.isClosed()) {
      if (focus) await cached.bringToFront().catch(() => {});
      return cached;
    }

    const pages = await b.pages();
    const urlOf = (p) => {
      try {
        return p.url();
      } catch {
        return '';
      }
    };

    let page = pages.find((p) => !p.isClosed() && urlOf(p).includes(host));

    // 没有目标标签页时，优先复用浏览器自带的 about:blank，避免多开一个空白页
    if (!page) {
      const blank = pages.find((p) => !p.isClosed() && /^(about:blank|chrome:|edge:)/.test(urlOf(p) || 'about:blank'));
      page = blank || (await b.newPage());
      if (url) await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 }).catch(() => {});
    }

    this.tabs.set(host, page);
    // 只在人工触发的场景抢焦点，避免轮询每 20 秒把用户的窗口顶到最前
    if (focus) await page.bringToFront().catch(() => {});
    return page;
  }

  /** 取 iframe（志愿汇把业务页放在 #detail） */
  frameOf(page, matcher) {
    const frames = page.frames();
    if (typeof matcher === 'function') {
      const f = frames.find((fr) => {
        try {
          return matcher(fr);
        } catch {
          return false;
        }
      });
      if (f) return f;
    }
    return page.mainFrame();
  }

  status() {
    return {
      running: !!(this.browser && this.browser.connected),
      profile: PROFILE,
      lastError: this.lastError,
    };
  }

  async close() {
    if (this.browser) {
      await this.browser.close().catch(() => {});
      this.browser = null;
    }
  }

  async pageShot(page, name) {
    const file = `${SHOTS}/${name}-${Date.now()}.png`;
    await page.screenshot({ path: file, fullPage: false }).catch(() => {});
    return file;
  }
}

/** 在页面内用页面自己的 fetch 发请求（自动带 cookie / referer），并统一做只读校验与审计 */
export async function fetchInPage(frame, url, { method = 'GET', params = null, headers = {}, timeout = 20000, audit }) {
  const { assertReadOnly } = await import('./guard.js');
  assertReadOnly(url);

  const body = params
    ? typeof params === 'string'
      ? params
      : new URLSearchParams(
          Object.entries(params).reduce((acc, [k, v]) => {
            acc[k] = v == null ? '' : String(v);
            return acc;
          }, {})
        ).toString()
    : null;

  const t0 = Date.now();
  try {
    // 关键：fetch 传字符串 body 时，浏览器默认按 text/plain 发送，
    // 而这两个平台（Spring/jQuery 栈）只解析 x-www-form-urlencoded——少了这个头，
    // 参数会被整体忽略，表现为接口 200 但查出 0 条。
    const finalHeaders = body
      ? { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8', ...(headers || {}) }
      : { ...(headers || {}) };

    const result = await frame.evaluate(
      async (absUrl, opt) => {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), opt.timeout);
        try {
          const res = await fetch(absUrl, {
            method: opt.method,
            headers: opt.headers,
            body: opt.body,
            credentials: 'include',
            signal: ctrl.signal,
          });
          const text = await res.text();
          return { ok: res.ok, status: res.status, text, url: res.url };
        } finally {
          clearTimeout(timer);
        }
      },
      url,
      { method, headers: finalHeaders, body, timeout }
    );
    audit?.({
      ok: result.ok,
      status: result.status,
      url,
      method,
      ms: Date.now() - t0,
      bytes: result.text?.length || 0,
    });
    if (!result.ok) throw new Error(`HTTP ${result.status}：${url}`);
    return result.text;
  } catch (e) {
    audit?.({ ok: false, status: 0, url, method, ms: Date.now() - t0, error: e.message });
    throw e;
  }
}
