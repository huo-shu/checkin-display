import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { loadConfig } from './config.js';
import { ensureDirs, WEB, CALIB, CONFIG_FILE, DATA } from './paths.js';
import { BrowserSession } from './browser.js';
import { Engine } from './engine.js';
import { logRequest, recentRequests, requestStats, requestPage } from './audit.js';
import { probe } from './probe.js';
import { login, logout, operatorName, requireOperator, remainingMs, touch } from './auth.js';
import { loadCred, listCreds, upsertCred, deleteCred, setActiveCred } from './credentials.js';
import { loadRoll, importRoll, setStatus, resetRoll, exportRoll, exportPath } from './roll.js';
import { loadViews, setFlow, setTransform, setSeatFile, saveImageBuffer, setLastView, removeLate, uploadPath, excelToPng } from './views.js';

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

const savedViews = loadViews();
engine.state.views = savedViews;
engine.state.view = 'flow'; // 打开默认流程说明
engine.state.roll = loadRoll();

const clients = new Set();
let lastSnapshot = null;

function broadcast(snap) {
  lastSnapshot = { ...snap, operator: operatorName(), authRemainMs: remainingMs() };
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
  '/api/roll/import',
  '/api/roll/status',
  '/api/roll/export',
  '/api/roll/reset',
  '/api/views/flow',
  '/api/views/upload',
  '/api/views/transform',
  '/api/views/late/remove',
  '/api/credentials',
  '/api/credentials/delete',
  '/api/credentials/active',
  '/api/zyh/manual-code',
  '/api/sync',
  '/api/code/refresh',
  '/api/activities',
  '/api/activity/select',
  '/api/browser/open',
  '/api/platform-login',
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

async function readRaw(req, limit = 24_000_000) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > limit) throw new Error('文件过大（上限 24MB）');
    chunks.push(c);
  }
  return Buffer.concat(chunks);
}

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > 24_000_000) throw new Error('请求体过大');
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
      return sendJson(
        res,
        { ok: false, code: 'NEED_LOGIN', error: '操作人未登录或已超时（60 秒无操作），请重新验证' },
        401
      );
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

    if (p === '/api/activity/select' && req.method === 'POST') {
      const body = await readBody(req);
      try {
        const snap = await engine.selectActivity(body.stageId, { id: body.id, title: body.title, code: body.code });
        return sendJson(res, { ok: true, state: snap });
      } catch (e) {
        return sendJson(res, { ok: false, error: e.message }, 200);
      }
    }

    // ---- 平台登录：志愿汇自动登录 / 第二课堂代填账号密码 ----
    if (p === '/api/platform-login' && req.method === 'POST') {
      const body = await readBody(req);
      const stageId = body.stageId || config.stages[engine.state.stageIndex].id;
      try {
        browser.allowLaunch = true; // 只有显式点「登录」才允许拉起窗口
        const adapter = engine.adapterForId(stageId);
        let r;
        if (typeof adapter.autoLogin === 'function') r = await adapter.autoLogin();
        else if (typeof adapter.fillLogin === 'function') r = await adapter.fillLogin();
        else r = { ok: false, message: '该阶段不支持自动登录' };
        engine.setLogin(stageId, !!r.ok, r.ok ? '' : r.message || '');
        // 登录成功后立刻刷一次，别等下一个轮询周期
        if (r.ok) engine.syncNow().catch(() => {});
        return sendJson(res, r);
      } catch (e) {
        engine.setLogin(stageId, false, e.message);
        return sendJson(res, { ok: false, code: e.code || '', message: e.message }, 200);
      } finally {
        browser.allowLaunch = false; // 复位：切阶段/轮询绝不能顺手拉浏览器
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

    // ---- 诊断：页面原文落盘 ----
    if (p === '/api/diag/zyh-dump-page' && req.method === 'POST') {
      const body = await readBody(req);
      try {
        const adapter = engine.adapterForId('zyh');
        if (typeof adapter.diagDumpPage !== 'function') return sendJson(res, { ok: false, error: '不支持' }, 200);
        return sendJson(res, { ok: true, ...(await adapter.diagDumpPage(body.path)) });
      } catch (e) {
        return sendJson(res, { ok: false, error: e.message }, 200);
      }
    }

    // ---- 诊断：志愿汇页面字段探测 ----
    if (p === '/api/diag/zyh-get' && req.method === 'POST') {
      const body = await readBody(req);
      try {
        const adapter = engine.adapterForId('zyh');
        if (typeof adapter.diagGet !== 'function') return sendJson(res, { ok: false, error: '不支持' }, 200);
        return sendJson(res, { ok: true, ...(await adapter.diagGet(body.path)) });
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

    // ---- 点名签到 ----
    if (p === '/api/roll' && req.method === 'GET') {
      return sendJson(res, { ok: true, roll: loadRoll() });
    }

    if (p === '/api/roll/import' && req.method === 'POST') {
      const name = decodeURIComponent(url.searchParams.get('name') || '');
      try {
        const buf = await readRaw(req);
        const roll = await importRoll(buf, name);
        engine.setRoll(roll);
        return sendJson(res, { ok: true, roll });
      } catch (e) {
        return sendJson(res, { ok: false, error: e.message }, 200);
      }
    }

    if (p === '/api/roll/status' && req.method === 'POST') {
      const body = await readBody(req);
      try {
        const roll = setStatus(body.id, body.status);
        engine.setRoll(roll);
        return sendJson(res, { ok: true, roll });
      } catch (e) {
        return sendJson(res, { ok: false, error: e.message }, 200);
      }
    }

    if (p === '/api/roll/reset' && req.method === 'POST') {
      try {
        const roll = resetRoll();
        engine.setRoll(roll);
        return sendJson(res, { ok: true, roll });
      } catch (e) {
        return sendJson(res, { ok: false, error: e.message }, 200);
      }
    }

    if (p === '/api/roll/export' && req.method === 'POST') {
      const body = await readBody(req);
      try {
        return sendJson(res, { ok: true, ...(await exportRoll(body.name)) });
      } catch (e) {
        return sendJson(res, { ok: false, error: e.message }, 200);
      }
    }

    if (p.startsWith('/exports/')) {
      const file = exportPath(decodeURIComponent(p.slice('/exports/'.length)));
      if (!file) return sendJson(res, { ok: false, error: 'not found' }, 404);
      const buf = fs.readFileSync(file);
      res.writeHead(200, {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(path.basename(file))}`,
      });
      return res.end(buf);
    }

    // ---- 大屏视图：流程说明 / 座位表 / 第二课堂 / 志愿汇 / 补签单 ----
    // 切视图不需要操作人登录（只是换个显示内容），但仍会记录活跃时间
    if (p === '/api/view' && req.method === 'POST') {
      const body = await readBody(req);
      try {
        touch();
        const view = setLastView(body.view);
        const snap = await engine.setView(view, loadViews());
        return sendJson(res, { ok: true, view, state: snap });
      } catch (e) {
        return sendJson(res, { ok: false, error: e.message }, 200);
      }
    }

    // 任意交互都续期（大屏/控制台切换、点击等）
    if (p === '/api/touch' && req.method === 'POST') {
      if (requireOperator()) return sendJson(res, { ok: true });
      return sendJson(res, { ok: false, code: 'NEED_LOGIN' }, 200);
    }

    if (p === '/api/views' && req.method === 'GET') {
      return sendJson(res, { ok: true, views: loadViews() });
    }

    if (p === '/api/views/flow' && req.method === 'POST') {
      const body = await readBody(req);
      try {
        setFlow(body.text, body.style);
        engine.setViews(loadViews());
        return sendJson(res, { ok: true, views: loadViews() });
      } catch (e) {
        return sendJson(res, { ok: false, error: e.message }, 200);
      }
    }

    if (p === '/api/views/transform' && req.method === 'POST') {
      const body = await readBody(req);
      try {
        setTransform(body.kind === 'late' ? 'late' : 'seat', body.file, body.transform);
        engine.setViews(loadViews());
        return sendJson(res, { ok: true, views: loadViews() });
      } catch (e) {
        return sendJson(res, { ok: false, error: e.message }, 200);
      }
    }

    if (p === '/api/views/late/remove' && req.method === 'POST') {
      const body = await readBody(req);
      try {
        removeLate(body.file);
        engine.setViews(loadViews());
        return sendJson(res, { ok: true, views: loadViews() });
      } catch (e) {
        return sendJson(res, { ok: false, error: e.message }, 200);
      }
    }

    // 图片/Excel 上传：直接收二进制，不再 base64（本地软件，没必要多 33% 开销）
    if (p === '/api/views/upload' && req.method === 'POST') {
      const kind = url.searchParams.get('kind') === 'late' ? 'late' : 'seat';
      const name = decodeURIComponent(url.searchParams.get('name') || '');
      const isExcel = /\.xlsx?$/i.test(name);
      try {
        const buf = await readRaw(req);
        if (!buf.length) throw new Error('没有收到文件内容');
        if (isExcel) {
          const file = await excelToPng(buf, name);
          setSeatFile(file);
        } else {
          saveImageBuffer(kind, buf, req.headers['content-type'] || 'image/png', name);
        }
        engine.setViews(loadViews());
        return sendJson(res, { ok: true, views: loadViews() });
      } catch (e) {
        return sendJson(res, { ok: false, error: e.message }, 200);
      }
    }

    // ---- 账号管理（多条，写 data/credentials.json）----
    if (p === '/api/credentials' && req.method === 'GET') {
      return sendJson(res, { ok: true, credentials: listCreds() });
    }

    if (p === '/api/credentials' && req.method === 'POST') {
      const body = await readBody(req);
      try {
        const list = upsertCred(body.platform, body);
        return sendJson(res, { ok: true, credentials: list });
      } catch (e) {
        return sendJson(res, { ok: false, error: e.message }, 200);
      }
    }

    if (p === '/api/credentials/delete' && req.method === 'POST') {
      const body = await readBody(req);
      try {
        const list = deleteCred(body.platform, body.id);
        return sendJson(res, { ok: true, credentials: list });
      } catch (e) {
        return sendJson(res, { ok: false, error: e.message }, 200);
      }
    }

    if (p === '/api/credentials/active' && req.method === 'POST') {
      const body = await readBody(req);
      try {
        const list = setActiveCred(body.platform, body.id);
        return sendJson(res, { ok: true, credentials: list });
      } catch (e) {
        return sendJson(res, { ok: false, error: e.message }, 200);
      }
    }

    // ---- 志愿汇手动编码兜底 ----
    if (p === '/api/zyh/manual-code' && req.method === 'POST') {
      const body = await readBody(req);
      try {
        const code = String(body.code || '').trim();
        const stage = config.stages.find((s) => s.id === 'zyh');
        if (!stage) throw new Error('未配置志愿汇阶段');
        stage.config = { ...stage.config, manualCode: code };
        engine.refreshAdapter('zyh');
        const snap = await engine.readCode({ quiet: false });
        return sendJson(res, { ok: true, code: snap.text || '', state: engine.snapshot() });
      } catch (e) {
        return sendJson(res, { ok: false, error: e.message }, 200);
      }
    }

    if (p === '/api/logs') {
      const page = Number(url.searchParams.get('page') || 1);
      const size = Number(url.searchParams.get('size') || 200);
      const pg = requestPage(page, size);
      return sendJson(res, { ok: true, stats: requestStats(), logs: pg.items, page: pg.page, pages: pg.pages, total: pg.total });
    }

    // 上传的图片（座位表 / 补签单）
    if (p.startsWith('/uploads/')) {
      const file = uploadPath(p.slice('/uploads/'.length));
      if (!file) return sendJson(res, { ok: false, error: 'not found' }, 404);
      const buf = fs.readFileSync(file);
      res.writeHead(200, { 'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
      return res.end(buf);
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

const PORT = Number(process.env.PORT) || config.server.port;
server.listen(PORT, config.server.host, () => {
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
