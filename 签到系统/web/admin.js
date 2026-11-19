(() => {
const $ = (id) => document.getElementById(id);
const hub = window.__checkin || {};
const notify = hub.notify || (() => {});
const needLogin = hub.needLogin || (() => {});

let state = null;
let actStage = 'dekt';
let lastItems = [];
let logPage = 1;
let logPages = 1;
let creds = { zyh: [], dekt: [] };
let credsLoaded = false;
/** 会话剩余时间以本地时钟递减，避免 SSE 之间跳变 */
let authTick = { at: 0, remain: 0 };
let flowLoaded = false;

const SYNC_LABEL = { ok: '正常', polling: '同步中', error: '失败', login: '待登录', paused: '已暂停', idle: '准备中' };
const ACCENT = { zyh: '#d92b2b', dekt: '#1d4ed8' };

const escapeHtml = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const fmtTime = (ts) => {
  if (!ts) return '—';
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
};

function applyAccent(stageMeta) {
  const accent = ACCENT[stageMeta?.id] || '#0f172a';
  const n = parseInt(accent.slice(1), 16);
  document.documentElement.style.setProperty('--accent', accent);
  document.documentElement.style.setProperty('--accent-soft', `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, 0.08)`);
}

async function post(url, body) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body || {}),
  });
  const json = await res.json().catch(() => ({ ok: false, error: '响应异常' }));
  if (res.status === 401 || json.code === 'NEED_LOGIN') {
    $('consoleBody').classList.add('locked');
    needLogin();
  }
  return json;
}

/* ---------- 渲染 ---------- */

function renderState() {
  if (!state) return;
  applyAccent(state.stageMeta);

  const login = state.logins?.[actStage] || {};
  $('kv').innerHTML = [
    ['活动', state.stageInfo?.activityName || '（未绑定）'],
    ['时间', state.meta?.time || '—'],
    ['地点', state.meta?.venue || '—'],
    ['当前视图', document.querySelector('#viewSwitch .seg-btn.on')?.textContent || '—'],
    ['数据源', state.roster.source || '—'],
    [
      '签到码',
      state.code.kind === 'image' ? '动态二维码（已取到）' : state.code.kind === 'text' ? state.code.text : state.code.note || '未获取',
    ],
    ['名单', state.roster.expected ? `${state.roster.signed} / ${state.roster.expected}` : `已签到 ${state.roster.signed} 人`],
    ['同步状态', `${SYNC_LABEL[state.sync.state] || state.sync.state}${state.sync.error ? '：' + state.sync.error : ''}`],
    ['最近成功', state.sync.lastOkAt ? fmtTime(state.sync.lastOkAt) : '—'],
    ['轮询间隔', Math.round(state.sync.intervalMs / 1000) + ' 秒'],
  ]
    .map(([k, v]) => `<dt>${k}</dt><dd>${escapeHtml(v)}</dd>`)
    .join('');

  $('rosterKv').innerHTML = [
    ['模式', state.roster.listMode === 'unsigned' ? '未签到' : '已签到'],
    ['应到', state.roster.expected || '—（志愿汇不设应到）'],
    ['已签到', state.roster.signed],
    ['名单条数', (state.roster.listMode === 'unsigned' ? state.roster.unsigned.length : state.roster.signedList.length) + ' 行'],
    ['数据新鲜度', state.sync.lastOkAt ? Math.round((Date.now() - state.sync.lastOkAt) / 1000) + ' 秒前' : '—'],
  ]
    .map(([k, v]) => `<dt>${k}</dt><dd>${escapeHtml(v)}</dd>`)
    .join('');

  $('metaKv').innerHTML = [
    ['时间', state.meta?.time || '（平台未提供）'],
    ['地点', state.meta?.venue || '（平台未提供）'],
    ['来源', state.meta?.source || '—'],
    ['更新时间', state.meta?.updatedAt ? fmtTime(state.meta.updatedAt) : '—'],
  ]
    .map(([k, v]) => `<dt>${k}</dt><dd>${escapeHtml(v)}</dd>`)
    .join('');

  renderActCurrent();
  updateCurrentMarks();
  renderAuth();
  renderLoginState();
  renderLateList();

  if (!flowLoaded) {
    flowLoaded = true;
    $('flowEditor').value = state.views?.flow?.text || '';
  }
}

function renderAuth() {
  const op = state?.operator || '';
  $('loginForm').hidden = !!op;
  $('loginDone').hidden = !op;
  $('opNameShow').textContent = op;
  $('consoleBody').classList.toggle('locked', !op);
  const left = Math.max(0, authTick.remain - (Date.now() - authTick.at));
  $('idleTip').textContent = op ? `剩余 ${Math.round(left / 1000)}s 自动退出` : '';
  // 账号列表是受保护接口，登录后才拉
  if (op && !credsLoaded) {
    credsLoaded = true;
    loadCreds();
  }
  if (!op) credsLoaded = false;
}

function renderLoginState() {
  const z = state.logins?.zyh || {};
  const d = state.logins?.dekt || {};
  $('loginState').textContent = `志愿汇：${z.ok ? '已登录' : '未登录'} · 第二课堂：${d.ok ? '已登录' : '未登录'}`;
}

function renderActCurrent() {
  actStage = state?.stageMeta?.id || 'dekt';
  const info = (state?.stagesInfo || []).find((s) => s.id === actStage) || {};
  const bound = !!info.activityId;
  $('bindStageName').textContent = actStage === 'dekt' ? '第二课堂' : '志愿汇';
  $('actCurrent').innerHTML = [
    ['已绑定', bound ? info.activityName || '—' : '（未绑定）'],
    ['活动 ID', info.activityId || '（未绑定）'],
    ['平台', info.host || (actStage === 'dekt' ? 'dekt.ncist.edu.cn' : 'vms.zyh365.com')],
  ]
    .map(([k, v]) => '<dt>' + k + '</dt><dd>' + escapeHtml(v) + '</dd>')
    .join('');
}

/* ---------- 连接 ---------- */

function connect() {
  const es = new EventSource('/api/stream');
  es.onmessage = (ev) => {
    state = JSON.parse(ev.data);
    authTick = { at: Date.now(), remain: Number(state.authRemainMs) || 0 };
    renderState();
  };
}

/* ---------- 操作人 ---------- */

async function doLogin() {
  const name = $('opName').value.trim();
  const pwd = $('opPwd').value;
  if (!/^[\u4e00-\u9fa5]{2,10}$/.test(name)) return ($('loginMsg').textContent = '姓名需为 2~10 个汉字');
  if (!pwd) return ($('loginMsg').textContent = '请输入操作密码');
  const r = await post('/api/login', { name, password: pwd });
  $('loginMsg').textContent = r.ok ? '' : r.error || '登录失败';
  if (r.ok) {
    $('opPwd').value = '';
    $('opName').value = '';
  }
}

$('btnLogin').onclick = doLogin;
$('opPwd').addEventListener('keydown', (e) => e.key === 'Enter' && doLogin());
$('opName').addEventListener('keydown', (e) => e.key === 'Enter' && $('opPwd').focus());

$('btnLogout').onclick = async () => {
  await post('/api/logout');
  $('loginMsg').textContent = '';
  $('opName').focus();
};

$('btnRetryLogin').onclick = async () => {
  if (!state?.operator) return needLogin();
  const btn = $('btnRetryLogin');
  btn.disabled = true;
  btn.textContent = '登录中…';
  try {
    const r = await post('/api/platform-login', { stageId: actStage });
    notify(r.message || (r.ok ? '已登录' : '登录失败'));
  } finally {
    btn.disabled = false;
    btn.textContent = '重试平台登录';
  }
};

/* ---------- 活动绑定 ---------- */

$('btnPullActs').onclick = async () => {
  const btn = $('btnPullActs');
  btn.disabled = true;
  $('actMsg').textContent = '拉取中…';
  $('actList').innerHTML = '';
  try {
    const r = await fetch(`/api/activities?stage=${encodeURIComponent(actStage)}`).then((x) => x.json());
    if (!r.ok) {
      $('actMsg').textContent = r.code === 'AUTH_EXPIRED' ? '登录已过期，请先登录平台' : r.error || '拉取失败';
      if (r.code === 'NEED_LOGIN') needLogin();
      return;
    }
    if (!r.items?.length) {
      $('actList').innerHTML = `<li class="act-empty">${escapeHtml(r.note || '没有拉到活动')}</li>`;
      $('actMsg').textContent = '';
      return;
    }
    $('actMsg').textContent = `拉到 ${r.items.length} 个活动`;
    lastItems = r.items;
    renderActList(r.items);
  } catch (e) {
    $('actMsg').textContent = '拉取失败：' + e.message;
  } finally {
    btn.disabled = false;
  }
};

function currentActId() {
  return (state?.stagesInfo || []).find((s) => s.id === actStage)?.activityId || '';
}

function updateCurrentMarks() {
  const cur = currentActId();
  for (const li of $('actList').children) {
    if (!li.dataset.id) continue;
    const on = li.dataset.id === cur && li.dataset.dup !== '1';
    li.classList.toggle('on', on);
    const side = li.querySelector('.act-side');
    if (!side) continue;
    const tag = side.querySelector('.tag-cur');
    if (on && !tag) {
      const el = document.createElement('span');
      el.className = 'tag-cur';
      el.textContent = '当前';
      side.insertBefore(el, side.firstChild);
    } else if (!on && tag) {
      tag.remove();
    }
  }
}

function renderActList(items) {
  const list = $('actList');
  list.innerHTML = '';
  const seenId = new Set();

  for (const it of items) {
    const dup = seenId.has(it.id);
    seenId.add(it.id);

    const li = document.createElement('li');
    li.className = 'act-item';
    li.dataset.id = it.id;
    if (dup) li.dataset.dup = '1';

    const main = document.createElement('div');
    main.className = 'act-main';
    const t = document.createElement('div');
    t.className = 't';
    t.textContent = it.title + (dup ? '（ID 重复，已忽略）' : '');
    const m = document.createElement('div');
    m.className = 'm';
    m.textContent = [it.start, it.end].filter(Boolean).join(' → ') || it.id;
    main.append(t, m);
    main.onclick = () => bindActivity(it);

    const side = document.createElement('div');
    side.className = 'act-side';
    const more = document.createElement('button');
    more.className = 'link';
    more.textContent = '详情';
    side.appendChild(more);

    const det = document.createElement('div');
    det.className = 'act-detail';
    det.hidden = true;
    more.onclick = (e) => {
      e.stopPropagation();
      det.hidden = !det.hidden;
      if (!det.dataset.filled) {
        det.innerHTML = Object.entries(it.detail || {})
          .map(([k, v]) => `<div class="dr"><span>${escapeHtml(k)}</span><b>${escapeHtml(v)}</b></div>`)
          .join('');
        det.dataset.filled = '1';
      }
    };

    li.append(main, side, det);
    list.appendChild(li);
  }
  updateCurrentMarks();
}

async function bindActivity(it) {
  $('actMsg').textContent = `正在绑定「${it.title}」…`;
  const code = it.detail?.['活动编码'];
  const r = await post('/api/activity/select', {
    stageId: actStage,
    id: it.id,
    title: it.title,
    code: code && code !== '—' ? code : '',
  });
  if (!r.ok) {
    $('actMsg').textContent = r.error || '绑定失败';
    return;
  }
  $('actMsg').textContent = `已绑定「${it.title}」`;
  if (lastItems.length) renderActList(lastItems);
}

/* ---------- 账号管理 ---------- */

function renderCreds() {
  for (const platform of ['zyh', 'dekt']) {
    const ul = platform === 'zyh' ? $('credZyh') : $('credDekt');
    const list = creds[platform] || [];
    ul.innerHTML = '';
    if (!list.length) {
      ul.innerHTML = '<li class="cred-empty">尚未配置</li>';
      continue;
    }
    for (const c of list) {
      const li = document.createElement('li');
      li.className = 'cred-item' + (c.active ? ' on' : '');
      li.innerHTML = `
        <span class="c-name">${escapeHtml(c.name || '未命名')}</span>
        <span class="c-user">${escapeHtml(c.user || '')}</span>
        <span class="c-pass">${escapeHtml(c.pass || '')}</span>
        <span class="c-ops">
          <button class="link act-use">${c.active ? '已启用' : '启用'}</button>
          <button class="link act-edit">编辑</button>
          <button class="link act-del">删除</button>
        </span>`;
      li.querySelector('.act-use').onclick = async () => {
        const r = await post('/api/credentials/active', { platform, id: c.id });
        if (r.ok) {
          creds = r.credentials;
          renderCreds();
        }
      };
      li.querySelector('.act-edit').onclick = () => {
        const form = document.querySelector(`.cred-form[data-platform="${platform}"]`);
        form.querySelector('.i-name').value = c.name || '';
        form.querySelector('.i-user').value = c.user || '';
        form.querySelector('.i-pass').value = c.pass || '';
        form.dataset.editId = c.id;
        form.querySelector('.act-save').textContent = '更新';
      };
      li.querySelector('.act-del').onclick = async () => {
        if (!confirm(`删除账号「${c.name || c.user}」？`)) return;
        const r = await post('/api/credentials/delete', { platform, id: c.id });
        if (r.ok) {
          creds = r.credentials;
          renderCreds();
        } else $('credMsg').textContent = r.error || '删除失败';
      };
      ul.appendChild(li);
    }
  }
}

for (const form of document.querySelectorAll('.cred-form')) {
  const platform = form.dataset.platform;
  form.querySelector('.act-save').onclick = async () => {
    const body = {
      platform,
      id: form.dataset.editId || '',
      name: form.querySelector('.i-name').value,
      user: form.querySelector('.i-user').value,
      pass: form.querySelector('.i-pass').value,
    };
    const r = await post('/api/credentials', body);
    if (!r.ok) {
      $('credMsg').textContent = r.error || '保存失败';
      return;
    }
    creds = r.credentials;
    $('credMsg').textContent = '已保存';
    form.dataset.editId = '';
    form.querySelectorAll('input').forEach((i) => (i.value = ''));
    form.querySelector('.act-save').textContent = '保存';
    renderCreds();
  };
}

async function loadCreds() {
  const r = await fetch('/api/credentials').then((x) => x.json()).catch(() => ({}));
  if (r.ok) {
    creds = r.credentials;
    renderCreds();
  }
}

/* ---------- 视图内容 ---------- */

$('btnSaveFlow').onclick = async () => {
  const r = await post('/api/views', { flow: $('flowEditor').value });
  $('flowMsg').textContent = r.ok ? '已保存，切到「流程说明」查看' : r.error || '保存失败';
};

function readAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(fr.result);
    fr.onerror = () => reject(new Error('读取文件失败'));
    fr.readAsDataURL(file);
  });
}

$('seatFile').onchange = async (e) => {
  const f = e.target.files?.[0];
  if (!f) return;
  $('seatMsg').textContent = '上传中…';
  try {
    const dataUrl = await readAsDataUrl(f);
    const r = await post('/api/views/upload', { kind: 'seat', name: f.name, dataUrl });
    $('seatMsg').textContent = r.ok ? '已导入' : r.error || '导入失败';
  } catch (err) {
    $('seatMsg').textContent = err.message;
  }
  e.target.value = '';
};

$('seatExcel').onchange = async (e) => {
  const f = e.target.files?.[0];
  if (!f) return;
  $('seatMsg').textContent = '解析表格并生成图片…';
  try {
    const dataUrl = await readAsDataUrl(f);
    const r = await post('/api/views/upload', { kind: 'seat', name: f.name, excel: dataUrl });
    $('seatMsg').textContent = r.ok ? '已提取有效区域并生成图片' : r.error || '解析失败';
  } catch (err) {
    $('seatMsg').textContent = err.message;
  }
  e.target.value = '';
};

$('lateFile').onchange = async (e) => {
  const f = e.target.files?.[0];
  if (!f) return;
  $('lateMsg').textContent = '上传中…';
  try {
    const dataUrl = await readAsDataUrl(f);
    const r = await post('/api/views/upload', { kind: 'late', name: f.name, dataUrl });
    $('lateMsg').textContent = r.ok ? '已添加' : r.error || '导入失败';
  } catch (err) {
    $('lateMsg').textContent = err.message;
  }
  e.target.value = '';
};

function renderLateList() {
  const ul = $('lateList');
  if (!ul) return;
  const files = state?.views?.late?.files || [];
  ul.innerHTML = '';
  if (!files.length) {
    ul.innerHTML = '<li class="cred-empty">尚未添加</li>';
    return;
  }
  files.forEach((f, i) => {
    const li = document.createElement('li');
    li.className = 'late-item';
    li.innerHTML = `<img src="/uploads/${f}" alt="" /><span>第 ${i + 1} 张</span><button class="link">删除</button>`;
    li.querySelector('button').onclick = async () => {
      const r = await post('/api/views/late/remove', { file: f });
      if (!r.ok) $('lateMsg').textContent = r.error || '删除失败';
    };
    ul.appendChild(li);
  });
}

$('btnManualCode').onclick = async () => {
  const code = $('manualCode').value.trim();
  if (!code) return ($('manualMsg').textContent = '请输入编码');
  const r = await post('/api/zyh/manual-code', { code });
  $('manualMsg').textContent = r.ok ? `已应用：${r.code}` : r.error || '应用失败';
};

/* ---------- 日志 ---------- */

async function loadLogs() {
  try {
    const r = await fetch(`/api/logs?page=${logPage}&size=200`).then((x) => x.json());
    if (!r.ok) return;
    logPages = r.pages || 1;
    if (logPage > logPages) {
      logPage = logPages;
      return loadLogs();
    }
    $('logStats').textContent = `近 1 分钟 ${r.stats.lastMinute} 次 · 近 1 小时 ${r.stats.lastHour} 次 · 成功 ${r.stats.ok} / 失败 ${r.stats.failed}`;
    $('logPage').textContent = `${r.page} / ${r.pages}（共 ${r.total} 条）`;
    if (!r.logs.length) {
      $('logBody').innerHTML =
        '<tr><td colspan="5" class="muted" style="padding:14px 8px">暂无平台请求。日志只记录真正打到平台的读取。</td></tr>';
      return;
    }
    $('logBody').innerHTML = r.logs
      .map((l) => {
        const t = new Date(l.ts);
        const hh = `${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}:${String(t.getSeconds()).padStart(2, '0')}`;
        return `<tr><td class="mono">${hh}</td><td>${l.method || '-'}</td><td class="${l.ok ? 'log-ok' : 'log-fail'}">${l.ok ? l.status || 'OK' : 'FAIL'}</td><td class="mono">${l.ms || 0}ms</td><td class="mono">${escapeHtml(String(l.url || '').replace(/^https?:\/\/[^/]+/, '').slice(0, 60))}</td></tr>`;
      })
      .join('');
  } catch {
    /* 忽略 */
  }
}

$('logPrev').onclick = () => {
  if (logPage > 1) {
    logPage -= 1;
    loadLogs();
  }
};
$('logNext').onclick = () => {
  if (logPage < logPages) {
    logPage += 1;
    loadLogs();
  }
};

connect();
loadCreds();
loadLogs();
setInterval(loadLogs, 6000);
setInterval(renderAuth, 1000);
})();
