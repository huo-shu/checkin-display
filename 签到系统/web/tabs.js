const tabs = document.getElementById('tabs');
const btnFull = document.getElementById('btnFull');
const viewSwitch = document.getElementById('viewSwitch');

let lastTouch = 0;

/** 任何交互都算“有操作”，续期操作人会话（节流 8 秒） */
function touchSession() {
  const now = Date.now();
  if (now - lastTouch < 8000) return;
  lastTouch = now;
  fetch('/api/touch', { method: 'POST' }).catch(() => {});
}

function setView(view, { push = true } = {}) {
  const v = view === 'console' ? 'console' : 'display';
  document.body.dataset.view = v;
  document.getElementById('view-display').hidden = v !== 'display';
  document.getElementById('view-console').hidden = v !== 'console';
  for (const b of tabs.children) b.classList.toggle('on', b.dataset.view === v);

  // 控制台里不显示/不响应阶段切换：那里只做配置，不切大屏内容
  viewSwitch.classList.toggle('disabled', v === 'console');

  if (push) {
    const url = v === 'console' ? '?tab=console' : location.pathname;
    history.replaceState(null, '', url);
  }
  touchSession();
  window.dispatchEvent(new CustomEvent('viewchange', { detail: { view: v } }));
}

tabs.addEventListener('click', (e) => {
  const b = e.target.closest('.tab');
  if (b) setView(b.dataset.view);
});

btnFull.addEventListener('click', () => {
  if (document.fullscreenElement) document.exitFullscreen();
  else document.documentElement.requestFullscreen().catch(() => {});
});

document.addEventListener('fullscreenchange', () => {
  btnFull.textContent = document.fullscreenElement ? '退出全屏' : '全屏';
});

// 点击、按键都续期
document.addEventListener('click', touchSession, true);
document.addEventListener('keydown', touchSession, true);

document.addEventListener('keydown', (e) => {
  if (document.body.dataset.present) return; // 放映窗口不切控制台
  if (e.key === 'F2' || (e.key === '`' && !/INPUT|TEXTAREA/.test(e.target.tagName))) {
    e.preventDefault();
    setView(document.body.dataset.view === 'console' ? 'display' : 'console');
  }
  if (e.key === 'Escape' && document.body.dataset.view === 'console' && !document.fullscreenElement) {
    setView('display');
  }
});

const initial = new URLSearchParams(location.search).get('tab') === 'console' ? 'console' : 'display';
setView(initial, { push: false });

/**
 * 每次新开页面（含双击启动脚本）都回到「流程说明」。
 * 用 sessionStorage 记一次：同一标签页 F5 刷新仍停在当前视图，
 * 避免现场演示中途刷新被弹回首页。
 */
const isPresent = new URLSearchParams(location.search).has('present');
if (!isPresent && initial === 'display' && !sessionStorage.getItem('checkin.entered')) {
  sessionStorage.setItem('checkin.entered', '1');
  fetch('/api/view', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ view: 'flow' }),
  }).catch(() => {});
}
