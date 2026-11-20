(() => {
const $ = (id) => document.getElementById(id);
const hub = window.__checkin || {};
const notify = hub.notify || (() => {});
const needLogin = hub.needLogin || (() => {});
const api = hub.api || (async () => ({}));

let state = null;
let creds = { zyh: [], dekt: [] };
let credsLoaded = false;
let logPage = 1;
let logPages = 1;
let authTick = { at: 0, remain: 0 };

const SYNC_LABEL = { ok: '正常', polling: '同步中', error: '失败', login: '待登录', paused: '已暂停', noactivity: '未绑定活动', idle: '准备中' };

const escapeHtml = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const fmtTime = (ts) => {
  if (!ts) return '—';
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
};

/* ---------- 渲染 ---------- */

function renderState() {
  if (!state) return;

  $('kv').innerHTML = [
    ['活动', state.stageInfo?.activityName || '（未绑定）'],
    ['时间', state.meta?.time || '（平台未提供）'],
    ['地点', state.meta?.venue || '（平台未提供）'],
    ['数据源', state.roster.source || '—'],
    ['签到码', state.code.kind === 'image' ? '动态二维码（已取到）' : state.code.kind === 'text' ? state.code.text : state.code.note || '未获取'],
    ['名单', state.roster.expected ? `${state.roster.signed} / ${state.roster.expected}` : `已签到 ${state.roster.signed} 人`],
    ['同步状态', `${SYNC_LABEL[state.sync.state] || state.sync.state}${state.sync.error ? '：' + state.sync.error : ''}`],
    ['最近成功', state.sync.lastOkAt ? fmtTime(state.sync.lastOkAt) : '—'],
    ['轮询间隔', Math.round(state.sync.intervalMs / 1000) + ' 秒'],
  ]
    .map(([k, v]) => `<dt>${k}</dt><dd>${escapeHtml(v)}</dd>`)
    .join('');

  renderAuth();
  renderLoginState();
  renderBinders();
}

function renderAuth() {
  const op = state?.operator || '';
  $('loginForm').hidden = !!op;
  $('loginDone').hidden = !op;
  $('opNameShow').textContent = op;
  $('consoleBody').classList.toggle('locked', !op);
  const left = Math.max(0, authTick.remain - (Date.now() - authTick.at));
  $('idleTip').textContent = op ? `剩余 ${Math.round(left / 1000)}s 自动退出` : '';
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
  const r = await api('/api/login', { name, password: pwd });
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
  await api('/api/logout');
  $('loginMsg').textContent = '';
};

$('btnRetryLogin').onclick = async () => {
  if (!state?.operator) return needLogin();
  const btn = $('btnRetryLogin');
  btn.disabled = true;
  btn.textContent = '登录中…';
  try {
    const r = await api('/api/platform-login', { stageId: state.stageMeta.id });
    notify(r.message || (r.ok ? '已登录' : '登录失败'));
  } finally {
    btn.disabled = false;
    btn.textContent = '重试平台登录';
  }
};

/* ---------- 活动绑定（两张卡各自独立） ---------- */

const binders = {};

function initBinder(card) {
  const stageId = card.dataset.stage;
  const b = {
    stageId,
    card,
    msg: card.querySelector('.bind-msg'),
    kv: card.querySelector('.bind-kv'),
    list: card.querySelector('.bind-list'),
    pull: card.querySelector('.bind-pull'),
    items: [],
  };
  binders[stageId] = b;

  b.pull.onclick = async () => {
    if (!state?.operator) return needLogin();
    b.pull.disabled = true;
    b.msg.textContent = '拉取中…';
    b.list.innerHTML = '';
    try {
      const r = await fetch(`/api/activities?stage=${encodeURIComponent(stageId)}`).then((x) => x.json());
      if (!r.ok) {
        b.msg.textContent = r.code === 'AUTH_EXPIRED' ? '登录已过期，请先登录平台' : r.error || '拉取失败';
        return;
      }
      if (!r.items?.length) {
        b.list.innerHTML = `<li class="act-empty">${escapeHtml(r.note || '没有拉到活动')}</li>`;
        b.msg.textContent = '';
        return;
      }
      b.msg.textContent = `拉到 ${r.items.length} 个活动`;
      b.items = r.items;
      renderList(b);
    } catch (e) {
      b.msg.textContent = '拉取失败：' + e.message;
    } finally {
      b.pull.disabled = false;
    }
  };
}

function renderBinders() {
  for (const stageId of ['zyh', 'dekt']) {
    const b = binders[stageId];
    if (!b) continue;
    const info = (state.stagesInfo || []).find((s) => s.id === stageId) || {};
    const bound = !!info.activityId;
    const active = state.stageMeta.id === stageId;
    b.card.classList.toggle('active', active);
    b.kv.innerHTML = [
      ['已绑定', bound ? info.activityName || '—' : '（未绑定）'],
      ['活动 ID', info.activityId || '（未绑定）'],
      // 时间地点属于这个活动的详情，直接放这里
      ['时间', active ? state.meta?.time || '（平台未提供）' : '切到该视图后读取'],
      ['地点', active ? state.meta?.venue || '（平台未提供）' : '切到该视图后读取'],
      ['来源', active ? state.meta?.source || '—' : '—'],
    ]
      .map(([k, v]) => '<dt>' + k + '</dt><dd>' + escapeHtml(v) + '</dd>')
      .join('');
    updateMarks(b);
  }
}

function updateMarks(b) {
  const cur = (state?.stagesInfo || []).find((s) => s.id === b.stageId)?.activityId || '';
  for (const li of b.list.children) {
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
    } else if (!on && tag) tag.remove();
  }
}

function renderList(b) {
  b.list.innerHTML = '';
  const seen = new Set();
  for (const it of b.items) {
    const dup = seen.has(it.id);
    seen.add(it.id);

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
    main.onclick = () => bindActivity(b, it);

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
    b.list.appendChild(li);
  }
  updateMarks(b);
}

async function bindActivity(b, it) {
  if (!state?.operator) return needLogin();
  b.msg.textContent = `正在绑定「${it.title}」…`;
  const code = it.detail?.['活动编码'];
  const r = await api('/api/activity/select', {
    stageId: b.stageId,
    id: it.id,
    title: it.title,
    code: code && code !== '—' ? code : '',
  });
  if (!r.ok) {
    b.msg.textContent = r.error || '绑定失败';
    return;
  }
  b.msg.textContent = `已绑定「${it.title}」`;
  if (b.items.length) renderList(b);
}

/* ---------- 账号管理 ---------- */

function mask(pass) {
  return pass ? '••••••' : '（未设置）';
}

function renderCreds() {
  for (const platform of ['zyh', 'dekt']) {
    const ul = platform === 'zyh' ? $('credZyh') : $('credDekt');
    const list = creds[platform] || [];
    ul.innerHTML = '';
    if (!list.length) {
      ul.innerHTML = '<li class="cred-empty">尚未配置，点上方「添加」</li>';
      continue;
    }
    for (const c of list) {
      const li = document.createElement('li');
      li.className = 'cred-item' + (c.active ? ' on' : '');
      li.innerHTML = `
        <span class="c-name">${escapeHtml(c.name || '未命名')}</span>
        <span class="c-user">${escapeHtml(c.user || '')}</span>
        <span class="c-pass">${mask(c.pass)}</span>
        <span class="c-ops">
          <button class="link act-use">${c.active ? '已启用' : '启用'}</button>
          <button class="link act-edit">编辑</button>
          <button class="link act-del">删除</button>
        </span>`;
      li.querySelector('.act-use').onclick = async () => {
        const r = await api('/api/credentials/active', { platform, id: c.id });
        if (r.ok) {
          creds = r.credentials;
          renderCreds();
        }
      };
      li.querySelector('.act-edit').onclick = () => {
        const form = document.querySelector(`.cred-form[data-platform="${platform}"]`);
        form.hidden = false;
        form.querySelector('.i-name').value = c.name || '';
        form.querySelector('.i-user').value = c.user || '';
        form.querySelector('.i-pass').value = '';
        form.querySelector('.i-pass').placeholder = '留空表示不修改';
        form.dataset.editId = c.id;
      };
      li.querySelector('.act-del').onclick = async () => {
        if (!confirm(`删除账号「${c.name || c.user}」？`)) return;
        const r = await api('/api/credentials/delete', { platform, id: c.id });
        if (r.ok) {
          creds = r.credentials;
          renderCreds();
        } else $('credMsg').textContent = r.error || '删除失败';
      };
      ul.appendChild(li);
    }
  }
}

document.querySelectorAll('.add-cred').forEach((btn) => {
  btn.onclick = () => {
    if (!state?.operator) return needLogin();
    const platform = btn.dataset.platform;
    const form = document.querySelector(`.cred-form[data-platform="${platform}"]`);
    form.hidden = false;
    form.dataset.editId = '';
    form.querySelectorAll('input').forEach((i) => (i.value = ''));
    form.querySelector('.i-pass').placeholder = '密码';
    form.querySelector('.i-name').focus();
  };
});

for (const form of document.querySelectorAll('.cred-form')) {
  const platform = form.dataset.platform;
  form.querySelector('.act-cancel').onclick = () => {
    form.hidden = true;
    form.dataset.editId = '';
  };
  form.querySelector('.act-save').onclick = async () => {
    if (!state?.operator) return needLogin();
    const body = {
      platform,
      id: form.dataset.editId || '',
      name: form.querySelector('.i-name').value,
      user: form.querySelector('.i-user').value,
      pass: form.querySelector('.i-pass').value,
    };
    const r = await api('/api/credentials', body);
    if (!r.ok) return ($('credMsg').textContent = r.error || '保存失败');
    creds = r.credentials;
    $('credMsg').textContent = '已保存';
    form.hidden = true;
    form.dataset.editId = '';
    form.querySelectorAll('input').forEach((i) => (i.value = ''));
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

/* 导入/导出：换电脑时搬账号，文件含明文密码 */
$('credExport').onclick = async () => {
  if (!state?.operator) return needLogin();
  if (!confirm('导出的文件包含明文密码，仅用于迁移到其他电脑。继续导出？')) return;
  const r = await api('/api/credentials/export', undefined, 'GET');
  if (!r.ok) return ($('credIO').textContent = r.error || '导出失败');
  const blob = new Blob([JSON.stringify(r.data, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `平台账号-${new Date().toLocaleDateString('sv-SE')}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 3000);
  $('credIO').textContent = '已导出（含明文密码，请妥善保管）';
};

$('credImport').onchange = async (e) => {
  const f = e.target.files?.[0];
  if (!f) return;
  e.target.value = '';
  if (!state?.operator) return needLogin();
  let data;
  try {
    data = JSON.parse(await f.text());
  } catch {
    $('credIO').textContent = '文件不是有效的 JSON';
    return;
  }
  const r = await api('/api/credentials/import', { data });
  if (!r.ok) return ($('credIO').textContent = r.error || '导入失败');
  creds = r.credentials;
  renderCreds();
  $('credIO').textContent = `已导入：新增 ${r.added} 条，更新 ${r.updated} 条`;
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

document.querySelectorAll('.bind-card').forEach(initBinder);
connect();
loadLogs();
setInterval(loadLogs, 6000);
setInterval(renderAuth, 1000);
})();
