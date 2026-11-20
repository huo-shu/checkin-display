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
  ['roll', '点名签到'],
];

let state = null;
let clockOffset = 0;
let rowNodes = new Map();
let listKey = '';
let lastRecentAt = 0;
let booted = false;
let lateIndex = 0;
let editingFlow = false;
let freeMode = false;

const keyOf = (p) => String(p.no || p.id || p.name || '');

function tint(hex, a) {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
}

function groupDigits(text) {
  if (!/^\d{4,8}$/.test(text)) return text;
  return text.replace(/(\d{3})(?=\d)/g, '$1 ');
}

/* ---------------- 提示 ---------------- */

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

function needLogin() {
  notify('操作人未登录或已超时，请到控制台验证后再操作');
}

async function api(url, body, method = 'POST') {
  const res = await fetch(url, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = await res.json().catch(() => ({ ok: false, error: '响应异常' }));
  if (res.status === 401 || json.code === 'NEED_LOGIN') needLogin();
  return json;
}

/* ---------------- 视图 ---------------- */

function renderViewSwitch() {
  const box = $('viewSwitch');
  if (!box) return;
  const cur = state.view;
  const sig = cur;
  if (box.dataset.sig === sig) return;
  box.dataset.sig = sig;
  box.className = 'seg view-switch';
  box.innerHTML = '';
  for (const [id, label] of VIEWS) {
    const b = document.createElement('button');
    b.className = 'seg-btn' + (id === cur ? ' on' : '');
    b.textContent = label;
    b.onclick = () => api('/api/view', { view: id });
    box.appendChild(b);
  }
}

function renderPanes() {
  const v = state.view || 'dekt';
  $('pane-flow').hidden = v !== 'flow';
  $('pane-seat').hidden = v !== 'seat';
  $('pane-late').hidden = v !== 'late';
  $('pane-roll').hidden = v !== 'roll';
  $('pane-platform').hidden = v !== 'dekt' && v !== 'zyh';

  for (const g of document.querySelectorAll('.tool-group')) {
    g.hidden = g.dataset.for !== v;
  }
  // 手改编码只在志愿汇页出现（对二课没有意义）
  $('btnManualCodeTop').hidden = v !== 'zyh';
  $('topTools').hidden = document.body.dataset.view === 'console';
}

/* ---------------- 流程说明 ---------------- */

function renderFlow() {
  const f = state.views?.flow || {};
  const el = $('flowDoc');
  const sig = String(f.updatedAt || 0);
  if (el.dataset.sig !== sig) {
    el.dataset.sig = sig;
    el.innerHTML = '';
    const text = (f.text || '').trim();
    if (!text) {
      el.innerHTML = '<p class="doc-empty">尚未填写流程说明，点右下角「工具」开始编辑</p>';
    } else {
      for (const line of text.split(/\n+/)) {
        const p = document.createElement('p');
        p.textContent = line;
        el.appendChild(p);
      }
    }
  }
  const s = f.style || {};
  el.style.fontSize = (s.size || 30) + 'px';
  el.style.fontFamily = s.family || '"Microsoft YaHei", system-ui, sans-serif';
  el.style.color = s.color || '#0f172a';
  el.style.lineHeight = String(s.lineHeight || 1.75);
  el.style.textAlign = s.align || 'left';
  el.style.fontWeight = s.bold ? '700' : '400';
  $('pane-flow').style.background = s.bg || '#fbfcfe';
}

async function openFlowEditor() {
  if (editingFlow) return;
  editingFlow = true;
  const mask = document.createElement('div');
  mask.className = 'edit-mask';
  mask.innerHTML = `
    <div class="edit-box">
      <div class="edit-title">编辑流程说明</div>
      <textarea class="edit-area"></textarea>
      <div class="edit-actions">
        <button class="btn primary" data-act="save">保存</button>
        <button class="btn" data-act="cancel">取消</button>
      </div>
    </div>`;
  mask.querySelector('.edit-area').value = state.views?.flow?.text || '';
  document.body.appendChild(mask);
  const area = mask.querySelector('.edit-area');
  area.focus();

  const close = () => {
    mask.remove();
    editingFlow = false;
  };
  mask.querySelector('[data-act=cancel]').onclick = close;
  mask.querySelector('[data-act=save]').onclick = async () => {
    const r = await api('/api/views/flow', { text: area.value });
    if (r.ok) {
      notify('流程说明已保存');
      close();
    } else notify(r.error || '保存失败');
  };
}

/* ---------------- 座位表 / 补签单 ---------------- */

function applyTransform(img, t) {
  const scale = Number(t?.scale || 1);
  const sx = Number(t?.sx || 1);
  const sy = Number(t?.sy || 1);
  const dx = Number(t?.dx || 0);
  const dy = Number(t?.dy || 0);
  img.style.transform = `translate(${dx}px, ${dy}px) scale(${scale * sx}, ${scale * sy})`;
}

function renderSeat() {
  const s = state.views?.seat || {};
  const img = $('seatImg');
  if (!s.file) {
    img.hidden = true;
    $('seatEmpty').hidden = false;
    return;
  }
  img.hidden = false;
  $('seatEmpty').hidden = true;
  const src = `/uploads/${s.file}?v=${s.updatedAt || 0}`;
  if (img.getAttribute('src') !== src) img.src = src;
  applyTransform(img, s.transform);
  if (freeMode) requestAnimationFrame(renderResizeFrame);
}

function renderLate() {
  const items = state.views?.late?.items || [];
  const img = $('lateImg');
  if (!items.length) {
    img.hidden = true;
    $('lateEmpty').hidden = false;
    $('lateCounter').textContent = '0 / 0';
    return;
  }
  if (lateIndex >= items.length) lateIndex = 0;
  img.hidden = false;
  $('lateEmpty').hidden = true;
  const cur = items[lateIndex];
  const src = `/uploads/${cur.file}?v=${state.views.late.updatedAt || 0}`;
  if (img.getAttribute('src') !== src) img.src = src;
  applyTransform(img, cur.transform);
  $('lateCounter').textContent = `${lateIndex + 1} / ${items.length}`;
}

/** 把 transform 写回服务端（座位表只影响自己，补签单只影响当前这一张） */
async function pushTransform(kind, t) {
  const items = state.views?.late?.items || [];
  const body = { kind, transform: t };
  if (kind === 'late') {
    if (!items.length) return;
    body.file = items[lateIndex].file;
  }
  await api('/api/views/transform', body);
}

function currentTransform(kind) {
  if (kind === 'seat') return { ...(state.views?.seat?.transform || {}) };
  const items = state.views?.late?.items || [];
  return { ...(items[lateIndex]?.transform || {}) };
}

/* ---------------- 点名签到 ---------------- */

const ROLL_NEXT = { '': 'in', in: 'leave', leave: 'absent', absent: '' };
const ROLL_LABEL = { in: '签到', leave: '请假', absent: '缺勤', '': '未处理' };

function renderRoll() {
  const rows = state.roll?.rows || [];
  const grid = $('rollGrid');
  const sig = rows.map((r) => r.id + ':' + (r.status || '')).join('|');

  const stat = { in: 0, leave: 0, absent: 0, '': 0 };
  for (const r of rows) stat[r.status || ''] += 1;
  $('rollSummary').textContent = rows.length
    ? `共 ${rows.length} 人 · 签到 ${stat.in} · 请假 ${stat.leave} · 缺勤 ${stat.absent} · 未处理 ${stat['']}`
    : '尚未导入名单（右上角「导入名单」）';

  if (grid.dataset.sig === sig) return;
  grid.dataset.sig = sig;
  grid.innerHTML = '';
  for (const r of rows) {
    const el = document.createElement('div');
    el.className = 'roll-card ' + (r.status || '');
    el.innerHTML = '<div class="rn"></div><div class="rno"></div><div class="rs"></div>';
    el.querySelector('.rn').textContent = r.name;
    el.querySelector('.rno').textContent = r.no || '';
    el.querySelector('.rs').textContent = ROLL_LABEL[r.status || ''];
    el.onclick = () => {
      if (!state.operator) return needLogin();
      api('/api/roll/status', { id: r.id, status: ROLL_NEXT[r.status || ''] });
    };
    grid.appendChild(el);
  }
}

$('rollFile').onchange = async (e) => {
  const f = e.target.files?.[0];
  if (!f) return;
  if (!state.operator) return needLogin();
  try {
    const res = await fetch('/api/roll/import?name=' + encodeURIComponent(f.name), {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: f,
    });
    const r = await res.json();
    notify(r.ok ? `已导入 ${r.roll.rows.length} 人` : r.error || '导入失败');
  } catch {
    notify('导入失败');
  }
  e.target.value = '';
};

$('tbRollExport').onclick = async () => {
  if (!state.operator) return needLogin();
  if (!state.roll?.rows?.length) return notify('还没有名单');
  const name = prompt('导出文件名（不含扩展名）', '点名签到-' + new Date().toLocaleDateString('zh-CN').replace(/\//g, '-'));
  if (!name) return;
  const r = await api('/api/roll/export', { name });
  if (r.ok) {
    notify(`已导出：${r.file}（签到 ${r.stat.in} / 请假 ${r.stat.leave} / 缺勤 ${r.stat.absent}）`);
    window.open(r.url, '_blank');
  } else notify(r.error || '导出失败');
};

$('tbRollReset').onclick = async () => {
  if (!state.operator) return needLogin();
  if (!state.roll?.rows?.length) return;
  if (!confirm('清除所有标记？名单会保留。')) return;
  await api('/api/roll/reset');
};

/* ---------------- 平台视图 ---------------- */

function applyAccent(stageMeta) {
  const accent = ACCENT[stageMeta?.id] || DEFAULT_ACCENT;
  document.documentElement.style.setProperty('--accent', accent);
  document.documentElement.style.setProperty('--accent-soft', tint(accent, 0.09));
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
  banner.hidden = !(r.missingRoster && !unsigned);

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
      mark = '!';
      title = '等待登录';
      sub = '请点右上角「登录' + (state.stageMeta.adapter === 'dekt' ? '第二课堂' : '志愿汇') + '」';
      idle = true;
    } else if (sync === 'error') {
      mark = '!';
      title = '读取失败';
      sub = '稍后自动重试';
      idle = true;
    } else if (sync === 'noactivity') {
      mark = '!';
      title = '未绑定活动';
      sub = '请到控制台「活动绑定」选择活动';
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
    const right = p.time || p.no || '';
    const cell = rec.el.querySelector('.no');
    if (cell.textContent !== right) cell.textContent = right;
    const idx = rec.el.querySelector('.idx');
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
  if (s.state === 'login') return { cls: 'err', text: '等待登录', tip: s.reason };
  if (s.state === 'noactivity') return { cls: 'err', text: '未绑定活动', tip: s.reason };
  if (s.state === 'paused') return { cls: '', text: '已暂停', tip: s.reason };
  if (ago === null) return { cls: '', text: '准备中…', tip: '' };
  return { cls: 'ok', text: `${ago}s 前同步 · 下次 ${nextIn}s`, tip: `每 ${Math.round(s.intervalMs / 1000)}s 一次 · ${s.reason || ''}` };
}

function renderFoot() {
  if (!state || !$('syncDot')) return;
  const { cls, text, tip } = syncText();
  $('syncDot').className = 'dot ' + cls;
  $('syncText').textContent = text;
  $('syncText').title = tip || '';
}

/* ---------------- 顶栏登录 ---------------- */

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
    const r = await api('/api/platform-login', { stageId: platform });
    if (!r.code) notify(r.message || (r.ok ? '已登录' : '登录失败'));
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
  if (state.view === 'roll') renderRoll();

  if (state.view === 'dekt' || state.view === 'zyh') {
    $('actName').textContent = state.stageInfo?.activityName || '（未绑定活动）';
    $('actMeta').textContent =
      [state.meta?.time, state.meta?.venue].filter(Boolean).join(' · ') ||
      (state.meta?.updatedAt ? '平台未提供时间/地点' : '');
    $('hintText').textContent = state.stageMeta.hint || '';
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
  renderFoot();
}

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

/* ---------------- 顶栏工具 ---------------- */

async function saveFlowStyle(patch) {
  const s = { ...(state.views?.flow?.style || {}), ...patch };
  await api('/api/views/flow', { text: state.views?.flow?.text || '', style: s });
}

$('tbFlowEdit').onclick = () => {
  if (!state.operator) return needLogin();
  openFlowEditor();
};
$('tbFlowPlus').onclick = () => saveFlowStyle({ size: Math.min(96, (state.views?.flow?.style?.size || 30) + 4) });
$('tbFlowMinus').onclick = () => saveFlowStyle({ size: Math.max(14, (state.views?.flow?.style?.size || 30) - 4) });
$('tbFlowBold').onclick = () => saveFlowStyle({ bold: !state.views?.flow?.style?.bold });
$('tbFlowFamily').onchange = (e) => saveFlowStyle({ family: e.target.value });
$('tbFlowColor').oninput = (e) => saveFlowStyle({ color: e.target.value });
$('tbFlowBg').oninput = (e) => saveFlowStyle({ bg: e.target.value });
$('tbFlowReset').onclick = async () => {
  if (!state.operator) return needLogin();
  await api('/api/views/flow', {
    text: state.views?.flow?.text || '',
    style: {
      size: 30,
      family: '"Microsoft YaHei", system-ui, sans-serif',
      color: '#0f172a',
      bg: '#fbfcfe',
      lineHeight: 1.75,
      align: 'left',
      bold: false,
    },
  });
  notify('样式已恢复默认');
};

async function uploadFile(kind, file) {
  if (!state.operator) return needLogin();
  const url = '/api/views/upload?kind=' + kind + '&name=' + encodeURIComponent(file.name);
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': file.type || 'application/octet-stream' },
    body: file,
  });
  return res.json().catch(() => ({ ok: false, error: '上传失败' }));
}

$('seatFile').onchange = async (e) => {
  const f = e.target.files?.[0];
  if (!f) return;
  const r = await uploadFile('seat', f);
  notify(r.ok ? '座位表已导入' : r.error || '导入失败');
  e.target.value = '';
};

$('seatExcel').onchange = async (e) => {
  const f = e.target.files?.[0];
  if (!f) return;
  const r = await uploadFile('seat', f);
  notify(r.ok ? '表格已转成图片' : r.error || '解析失败');
  e.target.value = '';
};

/* 自由缩放：显示调整框，由鼠标拖八个把手 */
$('tbSeatFree').onclick = () => {
  freeMode = !freeMode;
  $('tbSeatFree').classList.toggle('on', freeMode);
  renderResizeFrame();
  notify(freeMode ? '拖动图片边缘的把手调整大小，完成后点「自由缩放」退出' : '已退出自由缩放');
};

function imageBox() {
  const img = $('seatImg');
  if (!img || img.hidden) return null;
  const r = img.getBoundingClientRect();
  return r.width && r.height ? r : null;
}

function renderResizeFrame() {
  const frame = $('resizeFrame');
  const box = imageBox();
  if (!freeMode || !box) {
    frame.hidden = true;
    return;
  }
  frame.hidden = false;
  frame.style.left = box.left + 'px';
  frame.style.top = box.top + 'px';
  frame.style.width = box.width + 'px';
  frame.style.height = box.height + 'px';
}
window.addEventListener('resize', renderResizeFrame);

let resizeDrag = null;
for (const h of document.querySelectorAll('.rh')) {
  h.addEventListener('mousedown', (e) => {
    if (!state.operator) return;
    const t = currentTransform('seat');
    resizeDrag = {
      dir: h.dataset.h,
      startX: e.clientX,
      startY: e.clientY,
      sx: t.sx || 1,
      sy: t.sy || 1,
      box: imageBox(),
    };
    e.preventDefault();
    e.stopPropagation();
  });
}
window.addEventListener('mousemove', (e) => {
  if (!resizeDrag) return;
  const dir = resizeDrag.dir;
  const box = resizeDrag.box;
  if (!box) return;
  const dx = (e.clientX - resizeDrag.startX) / (box.width || 1);
  const dy = (e.clientY - resizeDrag.startY) / (box.height || 1);
  const t = currentTransform('seat');
  if (/e|w|ne|nw|se|sw/.test(dir)) {
    const sign = dir.includes('w') ? -1 : 1;
    t.sx = Math.max(0.2, Math.min(4, resizeDrag.sx + sign * dx * 2));
  }
  if (/n|s|ne|nw|se|sw/.test(dir)) {
    const sign = dir.includes('n') ? -1 : 1;
    t.sy = Math.max(0.2, Math.min(4, resizeDrag.sy + sign * dy * 2));
  }
  resizeDrag.cur = t;
  applyTransform($('seatImg'), t);
  requestAnimationFrame(renderResizeFrame);
});
window.addEventListener('mouseup', () => {
  if (!resizeDrag) return;
  const cur = resizeDrag.cur;
  resizeDrag = null;
  if (cur) pushTransform('seat', cur);
  renderResizeFrame();
});

$('tbSeatReset').onclick = () => {
  freeMode = false;
  $('tbSeatFree').classList.remove('on');
  renderResizeFrame();
  pushTransform('seat', { scale: 1, sx: 1, sy: 1, dx: 0, dy: 0 });
};

/* 补签单 */
$('lateFile').onchange = async (e) => {
  const f = e.target.files?.[0];
  if (!f) return;
  const r = await uploadFile('late', f);
  notify(r.ok ? '已添加补签单' : r.error || '导入失败');
  e.target.value = '';
};
$('latePrev').onclick = () => {
  const n = state?.views?.late?.items?.length || 0;
  if (!n) return;
  lateIndex = (lateIndex - 1 + n) % n;
  renderLate();
};
$('lateNext').onclick = () => {
  const n = state?.views?.late?.items?.length || 0;
  if (!n) return;
  lateIndex = (lateIndex + 1) % n;
  renderLate();
};
$('tbLateReset').onclick = () => pushTransform('late', { scale: 1, sx: 1, sy: 1, dx: 0, dy: 0 });
$('lateDel').onclick = async () => {
  const items = state?.views?.late?.items || [];
  if (!items.length) return;
  if (!state.operator) return needLogin();
  await api('/api/views/late/remove', { file: items[lateIndex].file });
};

/* 手动修改编码 */
$('btnManualCodeTop').onclick = () => {
  if (!state.operator) return needLogin();
  $('codeModal').hidden = false;
  $('codeInput').value = state.code.kind === 'text' ? state.code.text : '';
  $('codeInput').focus();
};
$('codeCancel').onclick = () => {
  $('codeModal').hidden = true;
};
$('codeOk').onclick = async () => {
  const code = $('codeInput').value.trim();
  if (!code) return;
  const r = await api('/api/zyh/manual-code', { code });
  if (r.ok) {
    $('codeModal').hidden = true;
    notify('已使用手动编码 ' + r.code);
  } else notify(r.error || '应用失败');
};
$('codeClear').onclick = async () => {
  const r = await api('/api/zyh/manual-code', { code: '' });
  if (r.ok) {
    $('codeModal').hidden = true;
    notify('已清除手动编码，恢复自动读取');
  } else notify(r.error || '清除失败');
};

/* 底部按钮 */
$('btnSync')?.addEventListener('click', async () => {
  const btn = $('btnSync');
  btn.disabled = true;
  btn.textContent = '同步中…';
  await api('/api/sync').catch(() => {});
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
  const r = await api('/api/code/refresh').catch(() => ({}));
  if (r && !r.ok && !r.code) notify(r.error || r.message || '刷新失败');
  setTimeout(() => {
    b.disabled = false;
    b.textContent = label;
  }, 900);
});

$('btnSpecial')?.addEventListener('click', async () => {
  const r = await api('/api/special-code').catch(() => ({}));
  if (r?.code === 'NEED_LOGIN') return;
  notify(r.ok ? r.message || '已生成' : r.error || '暂不可用');
});

/* 键盘 */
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

/* 鼠标拖动平移（座位表/补签单） */
let dragging = null;
for (const id of ['seatImg', 'lateImg']) {
  const img = $(id);
  const kind = id === 'seatImg' ? 'seat' : 'late';
  img.style.cursor = 'grab';
  img.addEventListener('mousedown', (e) => {
    if (!state.operator) return;
    const t = currentTransform(kind);
    dragging = { kind, startX: e.clientX, startY: e.clientY, dx: t.dx || 0, dy: t.dy || 0 };
    img.style.cursor = 'grabbing';
    e.preventDefault();
  });
  img.addEventListener('wheel', (e) => {
    if (!state.operator) return;
    e.preventDefault();
    const t = currentTransform(kind);
    t.scale = Math.max(0.2, Math.min(4, (t.scale || 1) * (e.deltaY > 0 ? 0.94 : 1.06)));
    // 先本地缩放（立即可见），再持久化；自由缩放框要跟着重新定位
    applyTransform($(kind === 'seat' ? 'seatImg' : 'lateImg'), t);
    if (kind === 'seat' && freeMode) requestAnimationFrame(renderResizeFrame);
    pushTransform(kind, t);
  }, { passive: false });
}
window.addEventListener('mousemove', (e) => {
  if (!dragging) return;
  const t = currentTransform(dragging.kind);
  t.dx = dragging.dx + (e.clientX - dragging.startX);
  t.dy = dragging.dy + (e.clientY - dragging.startY);
  dragging.cur = t;
  const img = dragging.kind === 'seat' ? $('seatImg') : $('lateImg');
  applyTransform(img, t);
});
window.addEventListener('mouseup', () => {
  if (!dragging) return;
  const { kind, cur } = dragging;
  if (kind === 'seat') $('seatImg').style.cursor = 'grab';
  else $('lateImg').style.cursor = 'grab';
  dragging = null;
  if (cur) pushTransform(kind, cur);
});

let idleTimer;
function wake() {
  document.body.classList.remove('idle');
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    if (document.body.dataset.view === 'display') document.body.classList.add('idle');
  }, 6000);
}
document.addEventListener('mousemove', wake);
document.addEventListener('keydown', wake);
window.addEventListener('viewchange', () => {
  if (document.body.dataset.view === 'console') document.body.classList.remove('idle');
  if (state) renderPanes();
  wake();
});
wake();

connect();

window.__checkin = { notify, needLogin, api, getState: () => state };
})();
