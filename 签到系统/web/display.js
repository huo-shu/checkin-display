(() => {
const $ = (id) => document.getElementById(id);

const ACCENT = { zyh: '#d92b2b', dekt: '#1d4ed8' };
const DEFAULT_ACCENT = '#0f172a';

let state = null;
let clockOffset = 0;
let rowNodes = new Map();
let listKey = '';
let lastRecentAt = 0;
let booted = false;

const keyOf = (p) => String(p.no || p.id || p.name || '');

function tint(hex, a) {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
}

function groupDigits(text) {
  if (!/^\d{4,8}$/.test(text)) return text;
  return text.replace(/(\d{3})(?=\d)/g, '$1 ');
}

function fmtMeta(a) {
  return [a.date, a.venue, a.org].filter(Boolean).join(' · ');
}

/* ---------------- 渲染 ---------------- */

function applyAccent(stageMeta) {
  const accent = ACCENT[stageMeta?.id] || DEFAULT_ACCENT;
  document.documentElement.style.setProperty('--accent', accent);
  document.documentElement.style.setProperty('--accent-soft', tint(accent, 0.09));
}

function renderStages() {
  const rail = $('stageRail');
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
    const isQr = state.stageMeta.mode === 'qr';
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
  const line = [sig, state.stageMeta.title, who].filter(Boolean).join('　');
  $('codeNote').textContent = c.kind === 'none' ? '' : line;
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
      sub = expired ? '请在控制台重新登录第二课堂' : '请在控制台完成平台登录';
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
    } else if (!r.expected) {
      mark = '…';
      title = '暂无名单';
      sub = '尚未读取到应到名单';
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
      el.querySelector('.no').textContent = p.no || '';
      ol.appendChild(el);
      rec = { el };
      rowNodes.set(k, rec);
      el.classList.add('enter');
      setTimeout(() => el.classList.remove('enter'), 360);
    }
    const idx = rec.el.querySelector('.idx');
    const want = String(i + 1).padStart(2, '0');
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
  if (s.state === 'login') {
    return { cls: 'err', text: /过期/.test(s.reason || '') ? '登录已过期' : '等待登录', tip: s.reason };
  }
  if (s.state === 'paused') return { cls: '', text: '已暂停', tip: s.reason };
  if (ago === null) return { cls: '', text: '准备中…', tip: '' };
  return {
    cls: 'ok',
    text: `${ago}s 前同步 · 下次 ${nextIn}s`,
    tip: `每 ${Math.round(s.intervalMs / 1000)}s 一次 · ${s.reason || ''}`,
  };
}

function renderFoot() {
  if (!state) return;
  const { cls, text, tip } = syncText();
  $('syncDot').className = 'dot ' + cls;
  $('syncText').textContent = text;
  $('syncText').title = tip || '';
}

function toast(name) {
  const wrap = $('toasts');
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

function notify(msg) {
  const wrap = $('toasts');
  const el = document.createElement('div');
  el.className = 'toast warn';
  el.innerHTML = '<i>!</i><span></span>';
  el.querySelector('span').textContent = msg;
  wrap.appendChild(el);
  setTimeout(() => {
    el.classList.add('out');
    setTimeout(() => el.remove(), 300);
  }, 5200);
}

function render() {
  if (!state) return;
  applyAccent(state.stageMeta);
  document.title = `${state.activity.name} · ${state.stageMeta.title}`;
  $('actName').textContent = state.activity.name || '';
  $('actMeta').textContent = fmtMeta(state.activity || {});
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
    $('syncDot').className = 'dot err';
    $('syncText').textContent = '与本地服务断开，重连中…';
  };
}

setInterval(renderFoot, 1000);

$('btnSync').addEventListener('click', async () => {
  const btn = $('btnSync');
  btn.disabled = true;
  btn.textContent = '同步中…';
  try {
    await fetch('/api/sync', { method: 'POST' });
  } catch { /* 忽略，SSE 会带回最新状态 */ }
  setTimeout(() => {
    btn.disabled = false;
    btn.textContent = '立即同步';
  }, 900);
});

$('btnCode').addEventListener('click', async () => {
  const b = $('btnCode');
  const label = b.textContent;
  b.disabled = true;
  b.textContent = '刷新中…';
  try {
    const r = await fetch('/api/code/refresh', { method: 'POST' }).then((x) => x.json());
    if (!r.ok) notify(r.error || r.message || '刷新失败');
  } catch {
    notify('刷新失败');
  }
  setTimeout(() => {
    b.disabled = false;
    b.textContent = label;
  }, 900);
});

$('btnSpecial').addEventListener('click', async () => {
  try {
    const r = await fetch('/api/special-code', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    }).then((x) => x.json());
    if (r.code === 'NEED_LOGIN') return notify('请先在控制台验证操作人');
    notify(r.ok ? r.message || '已生成一次性验证码' : r.error || '暂不可用');
  } catch {
    notify('请求失败');
  }
});

document.addEventListener('keydown', (e) => {
  if (document.body.dataset.view === 'console') return;
  if (/^(INPUT|TEXTAREA|SELECT)$/.test((e.target && e.target.tagName) || '')) return;
  if (e.key === 'f' || e.key === 'F') {
    if (document.fullscreenElement) document.exitFullscreen();
    else document.documentElement.requestFullscreen().catch(() => {});
  }
  if (e.key === 's' || e.key === 'S') $('btnSync').click();
  if (e.key === 'r' || e.key === 'R') $('btnCode').click();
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
})();
