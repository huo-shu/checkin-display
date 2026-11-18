import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { loadConfig } from './config.js';
import { ensureDirs, WEB, CALIB, CONFIG_FILE, DATA } from './paths.js';
import { BrowserSession } from './browser.js';
import { Engine } from './engine.js';
import { logRequest, recentRequests, requestStats } from './audit.js';
import { probe } from './probe.js';
import { login, logout, operatorName, requireOperator, invalidate } from './auth.js';

ensureDirs();

const config = loadConfig();

// 从各阶段配置里推导需要放行的内网 http origin
const insecureOrigins = [
  ...new Set(
    config.stages.flatMap((s) => {
      const raw = s.config?.loginUrl || (s.config?.host ? `http://${s.config.host}` : null);
      if (!raw) return [];
      try {
        const u = new URL(raw);
        return u.protocol === 'http:' ? [u.origin] : [];
      } catch {
        return [];
      }
    })
  ),
];
if (!insecureOrigins.length) insecureOrigins.push('http://dekt.ncist.edu.cn');

const browser = new BrowserSession({ insecureOrigins });
const engine = new Engine({
  config,
  browser,
  audit: (e) => logRequest(e),
  onChange: (snap) => broadcast(snap),
});

const clients = new Set();
let lastSnapshot = null;

function broadcast(snap) {
  lastSnapshot = { ...snap, operator: operatorName() };
  const payload = `data: ${JSON.stringify(lastSnapshot)}\n\n`;
  for (const res of clients) {
    try {
      res.write(payload);
    } catch {
      clients.delete(res);
    }
  }
}

// 控制类接口都要先过操作人校验；只读的状态/流不拦，否则大屏会白屏
const PROTECTED = new Set([
  '/api/stage',
  '/api/sync',
  '/api/code/refresh',
  '/api/activities',
  '/api/activity/select',
  '/api/browser/open',
  '/api/platform-login',
  '/api/diag/dump',
  '/api/diag/probe',
  '/api/diag/page',
  '/api/special-code',
]);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
};

function sendJson(res, obj, code = 200) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(body);
}

function sendFile(res, file) {
  if (!fs.existsSync(file)) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('404');
    return;
  }
  res.writeHead(200, {
    'Content-Type': MIME[path.extname(file)] || 'application/octet-stream',
    'Cache-Control': 'no-cache',
  });
  fs.createReadStream(file).pipe(res);
}

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > 1_000_000) throw new Error('请求体过大');
    chunks.push(c);
  }
  if (!chunks.length) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    return {};
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const p = url.pathname;

  try {
    // ---- 页面 ----
    if (p === '/') {
      return sendFile(res, path.join(WEB, 'app.html'));
    }
    if (p === '/app') {
      return sendFile(res, path.join(WEB, 'app.html'));
    }
    if (p === '/display') {
      res.writeHead(302, { Location: '/?tab=display' });
      return res.end();
    }
    if (p === '/admin') {
      res.writeHead(302, { Location: '/?tab=console' });
      return res.end();
    }
    if (p.startsWith('/assets/')) {
      const file = path.resolve(WEB, p.slice('/assets/'.length));
      if (!file.startsWith(WEB)) return sendJson(res, { ok: false, error: 'forbidden' }, 403);
      return sendFile(res, file);
    }

    // ---- 操作人 ----
    if (p === '/api/login' && req.method === 'POST') {
      const body = await readBody(req);
      const r = login(body.name, body.password);
      if (r.ok) {
        broadcast(engine.snapshot());
        return sendJson(res, { ok: true, operator: r.operator });
      }
      return sendJson(res, { ok: false, error: r.error }, 200);
    }

    if (p === '/api/logout' && req.method === 'POST') {
      logout();
      broadcast(engine.snapshot());
      return sendJson(res, { ok: true });
    }

    if (PROTECTED.has(p) && !requireOperator()) {
      return sendJson(res, { ok: false, code: 'NEED_LOGIN', error: '请先填写操作人姓名与密码' }, 401);
    }

    // ---- 状态 ----
    if (p === '/api/state') {
      return sendJson(res, { ok: true, state: lastSnapshot || { ...engine.snapshot(), operator: operatorName() } });
    }

    if (p === '/api/stream') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      });
      res.write(`retry: 3000\n\n`);
      res.write(`data: ${JSON.stringify({ ...engine.snapshot(), operator: operatorName() })}\n\n`);
      clients.add(res);
      engine.setClients(clients.size);
      req.on('close', () => {
        clients.delete(res);
        engine.setClients(clients.size);
      });
      return;
    }

    // ---- 控制 ----
    if (p === '/api/stage' && req.method === 'POST') {
      const body = await readBody(req);
      const idx = Number(body.index);
      if (!Number.isInteger(idx) || idx < 0 || idx >= config.stages.length) {
        return sendJson(res, { ok: false, error: '阶段序号非法' }, 400);
      }
      await engine.activate(idx);
      return sendJson(res, { ok: true, state: engine.snapshot() });
    }

    if (p === '/api/code/refresh' && req.method === 'POST') {
      const r = await engine.refreshCode();
      return sendJson(res, r);
    }

    if (p === '/api/sync' && req.method === 'POST') {
      const snap = await engine.syncNow();
      return sendJson(res, { ok: true, state: snap });
    }

    // ---- 活动绑定 ----
    if (p === '/api/activities') {
      const stageId = url.searchParams.get('stage') || config.stages[0].id;
      const stage = config.stages.find((s) => s.id === stageId);
      if (!stage) return sendJson(res, { ok: false, error: '未知阶段' }, 400);
      try {
        const adapter = engine.adapterForId(stage.id);
        if (typeof adapter.listActivities !== 'function') {
          return sendJson(res, { ok: true, items: [], note: `${stage.title}暂不支持从平台拉取活动列表` });
        }
        const r = await adapter.listActivities();
        return sendJson(res, { ok: true, stage: stage.id, ...r });
      } catch (e) {
        return sendJson(res, { ok: false, code: e.code || '', error: e.message }, 200);
      }
    }

    // ---- 诊断：试参数组合 ----
    if (p === '/api/diag/probe' && req.method === 'POST') {
      const body = await readBody(req);
      try {
        const adapter = engine.adapterForId(body.stageId || 'dekt');
        if (typeof adapter.probeSignup !== 'function') return sendJson(res, { ok: false, error: '该阶段不支持探测' }, 200);
        const data = await adapter.probeSignup({ activityId: body.activityId });
        return sendJson(res, { ok: true, ...data });
      } catch (e) {
        return sendJson(res, { ok: false, code: e.code || '', error: e.message }, 200);
      }
    }

    // ---- 诊断：原样落盘接口结构，用于标定未知字段 ----
    if (p === '/api/diag/dump' && req.method === 'POST') {
      const body = await readBody(req);
      try {
        const adapter = engine.adapterForId(body.stageId || 'dekt');
        if (typeof adapter.dumpRaw !== 'function') return sendJson(res, { ok: false, error: '该阶段不支持诊断' }, 200);
        const data = await adapter.dumpRaw();
        const dir = path.join(DATA, 'diag');
        fs.mkdirSync(dir, { recursive: true });
        const file = path.join(dir, `dekt-${Date.now()}.json`);
        fs.writeFileSync(file, JSON.stringify(data, null, 2), 'utf8');
        return sendJson(res, { ok: true, file });
      } catch (e) {
        return sendJson(res, { ok: false, code: e.code || '', error: e.message }, 200);
      }
    }

    if (p === '/api/activity/select' && req.method === 'POST') {
      const body = await readBody(req);
      try {
        const stage = config.stages.find((s) => s.id === body.stageId);
        const before = stage?.config?.activityId || '';
        const snap = await engine.selectActivity(body.stageId, { id: body.id, title: body.title });
        // 换了活动就注销操作人会话：避免上一场的人继续操作下一场
        const changed = !!before && before !== body.id;
        if (changed) {
          invalidate();
          broadcast(snap);
        }
        return sendJson(res, { ok: true, needLogin: changed, state: snap });
      } catch (e) {
        return sendJson(res, { ok: false, error: e.message }, 200);
      }
    }

    // ---- 平台登录：志愿汇自动登录 / 第二课堂代填账号密码 ----
    if (p === '/api/platform-login' && req.method === 'POST') {
      const body = await readBody(req);
      const stageId = body.stageId || config.stages[engine.state.stageIndex].id;
      try {
        browser.allowLaunch = true;
        const adapter = engine.adapterForId(stageId);
        if (typeof adapter.autoLogin === 'function') return sendJson(res, await adapter.autoLogin());
        if (typeof adapter.fillLogin === 'function') return sendJson(res, await adapter.fillLogin());
        return sendJson(res, { ok: false, message: '该阶段不支持自动登录' }, 200);
      } catch (e) {
        return sendJson(res, { ok: false, code: e.code || '', message: e.message }, 200);
      }
    }

    // ---- 诊断：读当前页面状态 ----
    if (p === '/api/diag/page' && req.method === 'POST') {
      const body = await readBody(req);
      try {
        const adapter = engine.adapterForId(body.stageId || 'zyh');
        if (typeof adapter.debugPage !== 'function') return sendJson(res, { ok: false, error: '该阶段不支持' }, 200);
        return sendJson(res, { ok: true, page: await adapter.debugPage() });
      } catch (e) {
        return sendJson(res, { ok: false, error: e.message }, 200);
      }
    }

    // ---- 诊断：只读 POST 探测 ----
    if (p === '/api/diag/zyh-post' && req.method === 'POST') {
      const body = await readBody(req);
      try {
        const adapter = engine.adapterForId('zyh');
        if (typeof adapter.diagPost !== 'function') return sendJson(res, { ok: false, error: '不支持' }, 200);
        return sendJson(res, { ok: true, ...(await adapter.diagPost(body.path, body.params || {})) });
      } catch (e) {
        return sendJson(res, { ok: false, error: e.message }, 200);
      }
    }

    // ---- 诊断：志愿汇活动列表结构 ----
    if (p === '/api/diag/zyh-activities' && req.method === 'POST') {
      try {
        const adapter = engine.adapterForId('zyh');
        if (typeof adapter.debugActivities !== 'function') return sendJson(res, { ok: false, error: '不支持' }, 200);
        return sendJson(res, { ok: true, ...(await adapter.debugActivities()) });
      } catch (e) {
        return sendJson(res, { ok: false, error: e.message }, 200);
      }
    }

    // ---- 诊断：截图当前阶段页面（多模态核对用） ----
    if (p === '/api/diag/shot' && req.method === 'POST') {
      const body = await readBody(req);
      try {
        const stageId = body.stageId || config.stages[engine.state.stageIndex].id;
        const adapter = engine.adapterForId(stageId);
        if (typeof adapter.screenshot !== 'function') return sendJson(res, { ok: false, error: '该阶段不支持截图' }, 200);
        return sendJson(res, { ok: true, file: await adapter.screenshot() });
      } catch (e) {
        return sendJson(res, { ok: false, error: e.message }, 200);
      }
    }

    // ---- 维护：清本站登录态 ----
    if (p === '/api/diag/reset-login' && req.method === 'POST') {
      const body = await readBody(req);
      try {
        const adapter = engine.adapterForId(body.stageId || 'zyh');
        if (typeof adapter.resetSession !== 'function') return sendJson(res, { ok: false, error: '该阶段不支持' }, 200);
        return sendJson(res, { ok: true, ...(await adapter.resetSession()) });
      } catch (e) {
        return sendJson(res, { ok: false, error: e.message }, 200);
      }
    }

    // ---- 特殊签到途径（生成一次性验证码，接口预留） ----
    if (p === '/api/special-code' && req.method === 'POST') {
      try {
        const adapter = engine.adapterForId('dekt');
        if (typeof adapter.requestSpecialCode !== 'function') {
          return sendJson(res, { ok: false, error: '当前阶段不支持特殊签到' }, 200);
        }
        return sendJson(res, await adapter.requestSpecialCode());
      } catch (e) {
        return sendJson(res, { ok: false, code: e.code || '', error: e.message }, 200);
      }
    }

    if (p === '/api/logs') {
      return sendJson(res, { ok: true, stats: requestStats(), logs: recentRequests(80) });
    }

    if (p === '/api/config') {
      const safe = JSON.parse(JSON.stringify(config));
      // 不把任何凭据类字段推给前端
      for (const s of safe.stages) {
        for (const k of Object.keys(s.config || {})) {
          if (/pass|pwd|token|cookie|secret/i.test(k)) delete s.config[k];
        }
      }
      return sendJson(res, { ok: true, config: safe, configFile: CONFIG_FILE });
    }

    // ---- 浏览器 ----
    if (p === '/api/browser/status') {
      return sendJson(res, { ok: true, ...browser.status() });
    }

    if (p === '/api/browser/open' && req.method === 'POST') {
      const body = await readBody(req);
      const target = body.url || 'https://vms.zyh365.com/';
      browser.allowLaunch = true; // 用户显式要求登录，才允许拉起窗口
      await browser.ensure();
      const page = await browser.pageFor(new URL(target).host, { url: target, focus: true });
      return sendJson(res, { ok: true, url: page.url() });
    }

    // ---- 平台探测（只读）----
    if (p === '/api/probe/run' && req.method === 'POST') {
      const body = await readBody(req);
      const host = body.host || 'dekt.ncist.edu.cn';
      const seconds = Math.min(60, Math.max(10, Number(body.seconds) || 25));
      await browser.ensure();
      const page = await browser.pageFor(host);
      const report = await probe(page, { seconds });
      return sendJson(res, { ok: true, report });
    }

    if (p === '/api/calibration') {
      const platform = url.searchParams.get('platform') || 'dekt';
      const file = path.join(CALIB, `${platform}.json`);
      if (!fs.existsSync(file)) return sendJson(res, { ok: true, exists: false, file });
      return sendJson(res, { ok: true, exists: true, file, data: JSON.parse(fs.readFileSync(file, 'utf8')) });
    }

    if (p === '/api/calibration/save' && req.method === 'POST') {
      const body = await readBody(req);
      const platform = body.platform || 'dekt';
      if (!/^[a-z0-9_-]+$/i.test(platform)) return sendJson(res, { ok: false, error: '平台名非法' }, 400);
      let data = body.data;
      if (typeof data === 'string') {
        try {
          data = JSON.parse(data);
        } catch (e) {
          return sendJson(res, { ok: false, error: `JSON 解析失败：${e.message}` }, 400);
        }
      }
      const file = path.join(CALIB, `${platform}.json`);
      fs.writeFileSync(file, JSON.stringify(data, null, 2), 'utf8');
      return sendJson(res, { ok: true, file });
    }

    return sendJson(res, { ok: false, error: 'not found' }, 404);
  } catch (e) {
    return sendJson(res, { ok: false, error: e.message }, 500);
  }
});

// SSE 心跳，防止代理/浏览器断流
setInterval(() => {
  for (const res of clients) {
    try {
      res.write(': ping\n\n');
    } catch {
      clients.delete(res);
    }
  }
}, 15000).unref();

await engine.start();

server.listen(config.server.port, config.server.host, () => {
  const base = `http://${config.server.host}:${config.server.port}`;
  console.log('');
  console.log('  签到大屏已启动');
  console.log(`  大屏（投屏用）  ${base}/display`);
  console.log(`  控制台          ${base}/admin`);
  console.log(`  活动            ${config.activity.name} ${config.activity.date || ''}`);
  console.log(`  轮询            ${config.polling.baseMs / 1000}s 起 / 最慢 ${config.polling.maxIdleMs / 1000}s`);
  console.log('');
});

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, async () => {
    engine.stop();
    await browser.close();
    process.exit(0);
  });
}
