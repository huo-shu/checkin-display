(() => {
const $ = (id) => document.getElementById(id);
let state = null;
let actStage = 'dekt';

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

/* ---------- 状态 ---------- */

function renderState() {
  if (!state) return;
  applyAccent(state.stageMeta);

  const rows = [
    ['活动', `${state.activity.name} ${state.activity.date || ''}`],
    ['地点', state.activity.venue || '—'],
    ['当前阶段', `${state.stageMeta.index + 1}. ${state.stageMeta.title}`],
    ['数据源', state.roster.source || '—'],
    [
      '签到码',
      state.code.kind === 'image'
        ? '动态二维码（已取到）'
        : state.code.kind === 'text'
          ? state.code.text
          : state.code.note || '未获取',
    ],
    ['已签到 / 应到', `${state.roster.signed} / ${state.roster.expected || '未知'}`],
    ['未签到', state.roster.listMode === 'unsigned' ? state.roster.unsigned.length + ' 人' : '无法计算'],
    ['同步状态', `${SYNC_LABEL[state.sync.state] || state.sync.state}${state.sync.error ? '：' + state.sync.error : ''}`],
    ['最近成功', state.sync.lastOkAt ? fmtTime(state.sync.lastOkAt) : '—'],
    ['轮询间隔', Math.round(state.sync.intervalMs / 1000) + ' 秒'],
  ];
  $('kv').innerHTML = rows.map(([k, v]) => `<dt>${k}</dt><dd>${escapeHtml(v)}</dd>`).join('');

  $('rosterKv').innerHTML = [
    [
      '模式',
      !state.roster.expected
        ? '待读取'
        : state.roster.listMode === 'unsigned'
          ? '未签到（应到名单已就绪）'
          : '已签到（缺应到名单）',
    ],
    ['应到', state.roster.expected || '—'],
    ['已签到', state.roster.signed],
    ['数据新鲜度', state.sync.lastOkAt ? Math.round((Date.now() - state.sync.lastOkAt) / 1000) + ' 秒前' : '—'],
  ]
    .map(([k, v]) => `<dt>${k}</dt><dd>${escapeHtml(v)}</dd>`)
    .join('');

  const info = (state.stagesInfo || []).find((s) => s.adapter === 'dekt') || state.stageInfo || {};
  const isDektActive = state.stageMeta.adapter === 'dekt';
  $('dektKv').innerHTML = [
    ['站点', info.host || '—'],
    ['活动 ID', info.activityId || '（按活动名匹配）'],
    ['活动名', info.activityName || '—'],
    ['取图节奏', info.captureEveryMs ? info.captureEveryMs / 1000 + ' 秒' : '—'],
    ['字段识别', isDektActive ? state.roster.source || '尚未读取' : '切到阶段 ② 后读取'],
    ['亮码', isDektActive ? state.code.note || (state.code.kind === 'image' ? '已取到' : '未取到') : '切到阶段 ② 后取图'],
  ]
    .map(([k, v]) => `<dt>${k}</dt><dd>${escapeHtml(v)}</dd>`)
    .join('');

  renderActCurrent();
  updateCurrentMarks();
  renderAuth();
  renderStageSwitch();

  const loginBtn = $('btnPlatformLogin');
  if (!loginBtn.disabled) {
    const want = state.stageMeta.adapter === 'dekt' ? '登录第二课堂' : '登录志愿汇';
    if (loginBtn.textContent !== want) loginBtn.textContent = want;
  }
}

function renderAuth() {
  const op = state?.operator || '';
  $('loginForm').hidden = !!op;
  $('loginDone').hidden = !op;
  $('opNameShow').textContent = op;
  $('consoleBody').classList.toggle('locked', !op);
}

function connect() {
  const es = new EventSource('/api/stream');
  es.onmessage = (ev) => {
    state = JSON.parse(ev.data);
    renderState();
  };
}

/* ---------- 操作 ---------- */

async function post(url, body) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body || {}),
  });
  const json = await res.json().catch(() => ({ ok: false, error: '响应异常' }));
  if (res.status === 401) $('consoleBody').classList.add('locked');
  return json;
}

/* ---------- 操作人 ---------- */

async function doLogin() {
  const name = $('opName').value.trim();
  const pwd = $('opPwd').value;
  if (!/^[\u4e00-\u9fa5]{2,10}$/.test(name)) {
    $('loginMsg').textContent = '姓名需为 2~10 个汉字';
    return;
  }
  if (!pwd) {
    $('loginMsg').textContent = '请输入操作密码';
    return;
  }
  const r = await post('/api/login', { name, password: pwd });
  $('loginMsg').textContent = r.ok ? '' : r.error || '登录失败';
  if (r.ok) {
    $('opPwd').value = '';
    $('opName').value = '';
  }
}

$('btnLogin').onclick = doLogin;
$('opPwd').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') doLogin();
});
$('opName').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') $('opPwd').focus();
});

$('btnLogout').onclick = async () => {
  await post('/api/logout');
  $('loginMsg').textContent = '';
  $('opName').focus();
};

/* ---------- 阶段与平台登录（顶栏） ---------- */

async function setStage(i) {
  const r = await post('/api/stage', { index: i });
  if (!r.ok) $('actMsg').textContent = r.error || '切换失败';
}

function renderStageSwitch() {
  const box = $('stageSwitch');
  const sig = state.stages.map((s) => s.id + (s.status === 'active' ? '*' : '')).join('|');
  if (box.dataset.sig === sig) return;
  box.dataset.sig = sig;
  box.className = 'seg stage-switch';
  box.innerHTML = '';
  const label = { zyh: '志愿汇', dekt: '第二课堂' };
  state.stages.forEach((s, i) => {
    const b = document.createElement('button');
    b.className = 'seg-btn' + (s.status === 'active' ? ' on' : '');
    b.textContent = label[s.id] || s.title;
    b.onclick = () => setStage(i);
    box.appendChild(b);
  });
}

$('btnPlatformLogin').onclick = async () => {
  const btn = $('btnPlatformLogin');
  const stage = state?.stageMeta?.id;
  const label = stage === 'dekt' ? '第二课堂' : '志愿汇';
  btn.disabled = true;
  btn.textContent = '登录中…';
  try {
    const r = await post('/api/platform-login', { stageId: stage });
    $('actMsg').textContent = r.message || (r.ok ? label + '已登录' : '登录失败');
  } catch (e) {
    $('actMsg').textContent = '登录失败：' + e.message;
  } finally {
    btn.disabled = false;
    btn.textContent = '登录' + label;
  }
};

/* ---------- 活动绑定（跟随顶栏所选阶段） ---------- */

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

let lastItems = [];

$('btnPullActs').onclick = async () => {
  const btn = $('btnPullActs');
  btn.disabled = true;
  $('actMsg').textContent = '拉取中…';
  $('actList').innerHTML = '';
  try {
    const r = await fetch(`/api/activities?stage=${encodeURIComponent(actStage)}`).then((x) => x.json());
    if (!r.ok) {
      $('actMsg').textContent = r.code === 'AUTH_EXPIRED' ? '登录已过期，请先点「登录第二课堂」' : r.error || '拉取失败';
      return;
    }
    if (!r.items?.length) {
      $('actList').innerHTML = `<li class="act-empty">${escapeHtml(r.note || '没有拉到活动')}</li>`;
      $('actMsg').textContent = '';
      return;
    }
    const map = r.mapping ? `（标题列 ${r.mapping.titleKey}，ID 列 ${r.mapping.idKey}）` : '';
    $('actMsg').textContent = `拉到 ${r.items.length} 个活动${map}`;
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

/** 只更新“当前”标记，不重建列表（避免把展开的详情收起来） */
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

$('btnDump').onclick = async () => {
  $('actMsg').textContent = '正在读取接口结构…';
  const r = await post('/api/diag/dump', { stageId: actStage });
  $('actMsg').textContent = r.ok ? `已导出：${r.file}` : r.error || '导出失败';
};

async function bindActivity(it) {
  $('actMsg').textContent = `正在绑定「${it.title}」…`;
  const r = await post('/api/activity/select', { stageId: actStage, id: it.id, title: it.title });
  if (!r.ok) {
    $('actMsg').textContent = r.error || '绑定失败';
    return;
  }
  $('actMsg').textContent = r.needLogin ? `已切换活动，请重新验证操作人` : `已绑定「${it.title}」`;
  if (lastItems.length) renderActList(lastItems);
}

/* ---------- 日志 ---------- */

async function loadLogs() {
  try {
    const r = await fetch('/api/logs').then((x) => x.json());
    if (!r.ok) return;
    $('logStats').textContent = `近 1 分钟 ${r.stats.lastMinute} 次 · 近 1 小时 ${r.stats.lastHour} 次 · 成功 ${r.stats.ok} / 失败 ${r.stats.failed}`;
    if (!r.logs.length) {
      $('logBody').innerHTML =
        '<tr><td colspan="5" class="muted" style="padding:14px 8px">暂无平台请求。日志只记录真正打到平台的读取。</td></tr>';
      return;
    }
    $('logBody').innerHTML = r.logs
      .slice(0, 40)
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

connect();
loadLogs();
setInterval(loadLogs, 6000);
setInterval(renderState, 1000);
})();
