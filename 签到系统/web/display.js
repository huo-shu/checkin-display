(() => {
const $ = (id) => document.getElementById(id);

const ACCENT = { zyh: '#d92b2b', dekt: '#1d4ed8' };
const DEFAULT_ACCENT = '#0f172a';
const VIEWS = [
  ['flow', '流程说明'],
  ['seat', '座位表'],
  ['dekt', '第二课堂'],
  ['zyh', '志愿汇'],
  ['late', '补签单'],
];

let state = null;
let clockOffset = 0;
let rowNodes = new Map();
let listKey = '';
let lastRecentAt = 0;
let booted = false;
let lateIndex = 0;
let lastLateSig = '';

const keyOf = (p) => String(p.no || p.id || p.name || '');

function tint(hex, a) {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
}

function groupDigits(text) {
  if (!/^\d{4,8}$/.test(text)) return text;
  return text.replace(/(\d{3})(?=\d)/g, '$1 ');
}

/* ---------------- 通用提示 ---------------- */

function notify(msg) {
  const wrap = $('toasts');
  if (!wrap) return;
  const el = document.createElement('div');
  el.className = 'toast warn';
  el.innerHTML = '<i>!</i><span></span>';
  el.querySelector('span').textContent = msg;
  wrap.appendChild(el);
  setTimeout(() => {
    el.classList.add('out');
    setTimeout(() => el.remove(), 300);
  }, 4200);
}

function toast(name) {
  const wrap = $('toasts');
  if (!wrap) return;
  const el = document.createElement('div');
  el.className = 'toast';
  el.innerHTML = '<i>✓</i><span></span>';
  el.querySelector('span').textContent = name + ' 已签到';
  wrap.appendChild(el);
  setTimeout(() => {
    el.classList.add('out');
    setTimeout(() => el.remove(), 300);
  }, 3600);
}

/** 统一的「没登录」提示 */
function needLogin() {
  notify('操作人未登录或已超时，请到控制台验证后再操作');
}

/* ---------------- 视图 ---------------- */

function renderViewSwitch() {
  const box = $('viewSwitch');
  if (!box) return;
  const cur = state.view;
  const sig = cur + '|' + VIEWS.length;
  if (box.dataset.sig === sig) return;
  box.dataset.sig = sig;
  box.className = 'seg view-switch';
  box.innerHTML = '';
  for (const [id, label] of VIEWS) {
    const b = document.createElement('button');
    b.className = 'seg-btn' + (id === cur ? ' on' : '');
    b.textContent = label;
    b.onclick = async () => {
      const r = await fetch('/api/view', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ view: id }),
      }).then((x) => x.json()).catch(() => ({}));
      if (r && r.code === 'NEED_LOGIN') needLogin();
    };
    box.appendChild(b);
  }
}

function renderPanes() {
  const v = state.view || 'dekt';
  $('pane-flow').hidden = v !== 'flow';
  $('pane-seat').hidden = v !== 'seat';
  $('pane-late').hidden = v !== 'late';
  $('pane-platform').hidden = v !== 'dekt' && v !== 'zyh';
}

/* 流程说明：阅读器，字号/字体/颜色存在本机 */
const DOC_KEY = 'checkin.docStyle';
function docStyle() {
  try {
    return JSON.parse(localStorage.getItem(DOC_KEY) || '{}');
  } catch {
    return {};
  }
}
function applyDocStyle() {
  const s = docStyle();
  const el = $('flowDoc');
  if (!el) return;
  el.style.fontSize = s.size || '28px';
  el.style.fontFamily = s.family || '"Microsoft YaHei", system-ui, sans-serif';
  el.style.color = s.color || '#0f172a';
  el.style.lineHeight = s.lineHeight || '1.7';
}

function renderFlow() {
  const text = state.views?.flow?.text || '';
  const el = $('flowDoc');
  if (el.dataset.sig !== String(state.views?.flow?.updatedAt || 0)) {
    el.dataset.sig = String(state.views?.flow?.updatedAt || 0);
    el.innerHTML = '';
    if (!text.trim()) {
      el.innerHTML = '<p class="doc-empty">尚未填写流程说明（控制台 → 视图内容 → 流程说明）</p>';
    } else {
      for (const line of text.split(/\n+/)) {
        const p = document.createElement('p');
        p.textContent = line;
        el.appendChild(p);
      }
    }
    applyDocStyle();
  }
}

function renderSeat() {
  const f = state.views?.seat?.file || '';
  const img = $('seatImg');
  const empty = $('seatEmpty');
  if (!f) {
    img.hidden = true;
    empty.hidden = false;
    return;
  }
  img.hidden = false;
  empty.hidden = true;
  const src = `/uploads/${f}?v=${state.views.seat.updatedAt || 0}`;
  if (img.getAttribute('src') !== src) img.src = src;
}

function renderLate() {
  const files = state.views?.late?.files || [];
  const img = $('lateImg');
  const empty = $('lateEmpty');
  const nav = $('lateNav');
  if (!files.length) {
    img.hidden = true;
    empty.hidden = false;
    nav.hidden = true;
    return;
  }
  if (lateIndex >= files.length) lateIndex = 0;
  img.hidden = false;
  empty.hidden = true;
  nav.hidden = files.length < 2;
  const src = `/uploads/${files[lateIndex]}?v=${state.views.late.updatedAt || 0}`;
  if (img.getAttribute('src') !== src) img.src = src;
  $('lateCounter').textContent = `${lateIndex + 1} / ${files.length}`;
}

/* ---------------- 平台视图 ---------------- */

function applyAccent(stageMeta) {
  const accent = ACCENT[stageMeta?.id] || DEFAULT_ACCENT;
  document.documentElement.style.setProperty('--accent', accent);
  document.documentElement.style.setProperty('--accent-soft', tint(accent, 0.09));
}

function renderStages() {
  const rail = $('stageRail');
  if (!rail) return;
  const sig = state.stages.map((s) => s.id + s.status).join('|');
  if (rail.dataset.sig === sig) return;
  rail.dataset.sig = sig;
  rail.innerHTML = '';
  state.stages.forEach((s, i) => {
    const el = document.createElement('div');
    el.className = 'pill ' + (s.status === 'active' ? 'active' : s.status === 'done' ? 'done' : '');
    el.style.setProperty('--pill', ACCENT[s.id] || DEFAULT_ACCENT);
    el.innerHTML = `<b>${s.status === 'done' ? '✓' : i + 1}</b><span></span>`;
    el.querySelector('span').textContent = s.title;
    rail.appendChild(el);
  });
}

function renderCode() {
  const c = state.code || {};
  const isQr = state.stageMeta.mode === 'qr';
  $('codeKind').textContent = isQr ? '动态二维码' : '活动编码';
  $('codeBadge').textContent = isQr ? '扫码签到' : '编码签到';
  $('btnCode').textContent = isQr ? '刷新二维码' : '刷新编码';
  $('btnSpecial').hidden = state.stageMeta.adapter !== 'dekt';

  const value = $('codeValue');
  const wrap = $('qrWrap');
  const empty = $('codeEmpty');

  if (c.kind === 'text' && c.text) {
    value.hidden = false;
    wrap.hidden = true;
    empty.hidden = true;
    const txt = groupDigits(String(c.text));
    if (value.textContent !== txt) value.textContent = txt;
    value.style.fontSize = txt.length > 8 ? 'clamp(56px, 7vw, 110px)' : '';
  } else if (c.kind === 'image' && c.imageDataUrl) {
    value.hidden = true;
    wrap.hidden = false;
    empty.hidden = true;
    if ($('qrImg').src !== c.imageDataUrl) $('qrImg').src = c.imageDataUrl;
  } else {
    value.hidden = true;
    wrap.hidden = true;
    empty.hidden = false;
    empty.innerHTML = '';
    const mark = document.createElement('div');
    mark.className = 'empty-mark';
    mark.textContent = '!';
    const title = document.createElement('div');
    title.className = 'empty-title';
    title.textContent = isQr ? '等待亮码' : '等待活动编码';
    const sub = document.createElement('div');
    sub.className = 'empty-sub';
    sub.textContent = c.note || '正在读取…';
    empty.append(mark, title, sub);
  }

  const sig = state.activity?.signature || '';
  const who = state.operator ? `操作人：${state.operator}` : '操作人：未登录';
  $('codeNote').textContent = [sig, state.stageMeta.title, who].filter(Boolean).join('　');
}

function renderList() {
  const r = state.roster;
  const unsigned = r.listMode === 'unsigned';
  const items = unsigned ? r.unsigned : r.signedList;

  $('listTitle').textContent = unsigned ? '未签到' : '已签到';
  $('mainCount').textContent = String(items.length);
  $('totalCount').textContent = r.expected ? '/ ' + r.expected : '';

  const pct = r.expected ? Math.round((r.signed / r.expected) * 100) : 0;
  $('barFill').style.width = Math.max(0, Math.min(100, pct)) + '%';

  const banner = $('banner');
  if (r.missingRoster && !unsigned) {
    banner.hidden = false;
    banner.textContent = '未配置应到名单（roster.csv），无法算出“未签到”，当前显示平台已签到人员。';
  } else {
    banner.hidden = true;
  }

  const ol = $('people');
  const emptyEl = $('emptyState');
  const modeKey = state.stageMeta.id + ':' + r.listMode;
  if (modeKey !== listKey) {
    listKey = modeKey;
    rowNodes.forEach((rec) => rec.el.remove());
    rowNodes = new Map();
    ol.innerHTML = '';
  }

  emptyEl.hidden = items.length > 0;
  if (!items.length) {
    const sync = state.sync.state;
    let mark = '✓';
    let title = '全部到齐';
    let sub = '';
    let idle = false;
    if (sync === 'login') {
      const expired = /过期/.test(state.sync.reason || '');
      mark = '!';
      title = expired ? '登录已过期' : '等待登录';
      sub = '请点右上角「登录' + (state.stageMeta.adapter === 'dekt' ? '第二课堂' : '志愿汇') + '」';
      idle = true;
    } else if (sync === 'error') {
      mark = '!';
      title = '读取失败';
      sub = '稍后自动重试';
      idle = true;
    } else if (sync === 'paused') {
      mark = '!';
      title = '已暂停';
      sub = '请在控制台查看原因';
      idle = true;
    } else if (!r.signed) {
      mark = '…';
      title = '暂无签到记录';
      sub = '等待第一位同学签到';
      idle = true;
    }
    emptyEl.innerHTML = `<div class="ok-mark${idle ? ' idle' : ''}">${mark}</div><div class="empty-title">${title}</div>${
      sub ? `<div class="empty-sub">${sub}</div>` : ''
    }`;
  }

  const keys = [];
  items.forEach((p, i) => {
    const k = keyOf(p);
    keys.push(k);
    let rec = rowNodes.get(k);
    if (!rec) {
      const el = document.createElement('li');
      el.className = 'row';
      el.innerHTML = '<span class="idx"></span><span class="name"></span><span class="no"></span>';
      el.querySelector('.name').textContent = p.name || '—';
      ol.appendChild(el);
      rec = { el };
      rowNodes.set(k, rec);
      el.classList.add('enter');
      setTimeout(() => el.classList.remove('enter'), 360);
    }
    // 志愿汇展示签到时间，第二课堂展示学号
    const right = p.time || p.no || '';
    const cell = rec.el.querySelector('.no');
    if (cell.textContent !== right) cell.textContent = right;
    const idx = rec.el.querySelector('.idx');
    // 已签到按签到时间倒序：最上面是最后签到的人，序号也最大
    const want = String(unsigned ? i + 1 : items.length - i).padStart(2, '0');
    if (idx.textContent !== want) idx.textContent = want;
    ol.appendChild(rec.el);
  });

  for (const [k, rec] of [...rowNodes]) {
    if (!keys.includes(k)) {
      rowNodes.delete(k);
      rec.el.classList.add('leaving');
      setTimeout(() => rec.el.remove(), 320);
    }
  }
}

function renderRecent() {
  const strip = $('recentStrip');
  if (!strip) return;
  const recent = (state.roster.recent || []).slice(0, 3);
  if (!recent.length) {
    const signed = state.roster.signed || 0;
    strip.innerHTML = `<span class="label">${signed ? `已签到 ${signed} 人` : '等待第一位签到'}</span>`;
    return;
  }
  strip.innerHTML = '<span class="label">刚签到</span>';
  for (const r of recent) {
    const el = document.createElement('span');
    el.className = 'chip';
    el.innerHTML = '<i></i><span></span>';
    el.querySelector('span').textContent = r.name;
    strip.appendChild(el);
  }
}

function syncText() {
  const s = state.sync;
  const now = Date.now() + clockOffset;
  const nextIn = Math.max(0, Math.round((s.nextAt - now) / 1000));
  const ago = s.lastOkAt ? Math.max(0, Math.round((now - s.lastOkAt) / 1000)) : null;

  if (s.state === 'polling') return { cls: 'polling', text: '同步中…', tip: '' };
  if (s.state === 'error') return { cls: 'err', text: `同步失败 · ${nextIn}s 后重试`, tip: s.error };
  if (s.state === 'login') return { cls: 'err', text: /过期/.test(s.reason || '') ? '登录已过期' : '等待登录', tip: s.reason };
  if (s.state === 'paused') return { cls: '', text: '已暂停', tip: s.reason };
  if (ago === null) return { cls: '', text: '准备中…', tip: '' };
  return {
    cls: 'ok',
    text: `${ago}s 前同步 · 下次 ${nextIn}s`,
    tip: `每 ${Math.round(s.intervalMs / 1000)}s 一次 · ${s.reason || ''}`,
  };
}

function renderFoot() {
  if (!state || !$('syncDot')) return;
  const { cls, text, tip } = syncText();
  $('syncDot').className = 'dot ' + cls;
  $('syncText').textContent = text;
  $('syncText').title = tip || '';
}

/* ---------------- 顶栏登录按钮 ---------------- */

function renderLoginButton() {
  const btn = $('btnPlatformLogin');
  if (!btn) return;
  const platform = state.view === 'zyh' ? 'zyh' : state.view === 'dekt' ? 'dekt' : '';
  if (!platform) {
    btn.hidden = true;
    return;
  }
  btn.hidden = false;
  const label = platform === 'dekt' ? '第二课堂' : '志愿汇';
  const logged = !!state.logins?.[platform]?.ok;
  btn.disabled = logged;
  btn.classList.toggle('done', logged);
  btn.textContent = logged ? `已登录${label}` : `登录${label}`;
  btn.dataset.platform = platform;
}

$('btnPlatformLogin').addEventListener('click', async () => {
  const btn = $('btnPlatformLogin');
  const platform = btn.dataset.platform;
  if (!platform) return;
  if (!state.operator) return needLogin();
  const label = platform === 'dekt' ? '第二课堂' : '志愿汇';
  btn.disabled = true;
  btn.textContent = '登录中…';
  try {
    const r = await fetch('/api/platform-login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ stageId: platform }),
    }).then((x) => x.json());
    if (r.code === 'NEED_LOGIN') {
      needLogin();
      return;
    }
    notify(r.message || (r.ok ? '已登录' : '登录失败'));
  } catch {
    notify('登录失败，请重试');
  } finally {
    btn.disabled = false;
    renderLoginButton();
  }
});

/* ---------------- 渲染入口 ---------------- */

function render() {
  if (!state) return;
  applyAccent(state.stageMeta);
  renderViewSwitch();
  renderPanes();

  if (state.view === 'flow') renderFlow();
  if (state.view === 'seat') renderSeat();
  if (state.view === 'late') renderLate();

  if (state.view === 'dekt' || state.view === 'zyh') {
    document.title = `${state.meta?.time || ''} · ${state.stageMeta.title}`;
    $('actName').textContent = state.stageInfo?.activityName || '（未绑定活动）';
    $('actMeta').textContent =
      [state.meta?.time, state.meta?.venue].filter(Boolean).join(' · ') ||
      (state.meta?.updatedAt ? '平台未提供时间/地点' : '时间/地点读取中…');
    $('hintText').textContent = state.stageMeta.hint || '';
    renderStages();
    renderCode();
    renderList();
    renderRecent();
    renderFoot();

    const recent = state.roster.recent || [];
    const newest = recent[0]?.at || 0;
    if (!booted) {
      lastRecentAt = newest;
      booted = true;
    } else if (newest > lastRecentAt) {
      recent.filter((r) => r.at > lastRecentAt).slice(0, 3).reverse().forEach((r) => toast(r.name));
      lastRecentAt = newest;
    }
  }

  renderLoginButton();
}

/* ---------------- 连接 ---------------- */

function connect() {
  const es = new EventSource('/api/stream');
  es.onmessage = (ev) => {
    try {
      state = JSON.parse(ev.data);
      clockOffset = state.serverTime - Date.now();
      render();
    } catch (e) {
      console.error(e);
    }
  };
  es.onerror = () => {
    if ($('syncDot')) {
      $('syncDot').className = 'dot err';
      $('syncText').textContent = '与本地服务断开，重连中…';
    }
  };
}

setInterval(renderFoot, 1000);

$('btnSync')?.addEventListener('click', async () => {
  const btn = $('btnSync');
  btn.disabled = true;
  btn.textContent = '同步中…';
  try {
    const r = await fetch('/api/sync', { method: 'POST' }).then((x) => x.json());
    if (r.code === 'NEED_LOGIN') needLogin();
  } catch { /* SSE 会带回最新状态 */ }
  setTimeout(() => {
    btn.disabled = false;
    btn.textContent = '立即同步';
  }, 900);
});

$('btnCode')?.addEventListener('click', async () => {
  const b = $('btnCode');
  const label = b.textContent;
  b.disabled = true;
  b.textContent = '刷新中…';
  try {
    const r = await fetch('/api/code/refresh', { method: 'POST' }).then((x) => x.json());
    if (r.code === 'NEED_LOGIN') needLogin();
    else if (!r.ok) notify(r.error || r.message || '刷新失败');
  } catch {
    notify('刷新失败');
  }
  setTimeout(() => {
    b.disabled = false;
    b.textContent = label;
  }, 900);
});

$('btnSpecial')?.addEventListener('click', async () => {
  try {
    const r = await fetch('/api/special-code', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    }).then((x) => x.json());
    if (r.code === 'NEED_LOGIN') return needLogin();
    notify(r.ok ? r.message || '已生成一次性验证码' : r.error || '暂不可用');
  } catch {
    notify('请求失败');
  }
});

$('latePrev')?.addEventListener('click', () => {
  const n = state?.views?.late?.files?.length || 0;
  if (!n) return;
  lateIndex = (lateIndex - 1 + n) % n;
  renderLate();
});

$('lateNext')?.addEventListener('click', () => {
  const n = state?.views?.late?.files?.length || 0;
  if (!n) return;
  lateIndex = (lateIndex + 1) % n;
  renderLate();
});

document.addEventListener('keydown', (e) => {
  if (document.body.dataset.view === 'console') return;
  if (/^(INPUT|TEXTAREA|SELECT)$/.test((e.target && e.target.tagName) || '')) return;
  if (e.key === 'f' || e.key === 'F') {
    if (document.fullscreenElement) document.exitFullscreen();
    else document.documentElement.requestFullscreen().catch(() => {});
  }
  if (e.key === 's' || e.key === 'S') $('btnSync')?.click();
  if (e.key === 'r' || e.key === 'R') $('btnCode')?.click();
  if (state?.view === 'late') {
    if (e.key === 'ArrowLeft') $('latePrev')?.click();
    if (e.key === 'ArrowRight') $('lateNext')?.click();
  }
});

let idleTimer;
function wake() {
  document.body.classList.remove('idle');
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    if (document.body.dataset.view === 'display') document.body.classList.add('idle');
  }, 8000);
}
document.addEventListener('mousemove', wake);
document.addEventListener('keydown', wake);
window.addEventListener('viewchange', () => {
  if (document.body.dataset.view === 'console') document.body.classList.remove('idle');
  wake();
});
wake();

connect();

// 供控制台脚本复用
window.__checkin = { notify, needLogin, getState: () => state };
})();
