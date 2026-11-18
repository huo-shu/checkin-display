const tabs = document.getElementById('tabs');
const btnFull = document.getElementById('btnFull');

function setView(view, { push = true } = {}) {
  const v = view === 'console' ? 'console' : 'display';
  document.body.dataset.view = v;
  document.getElementById('view-display').hidden = v !== 'display';
  document.getElementById('view-console').hidden = v !== 'console';
  for (const b of tabs.children) b.classList.toggle('on', b.dataset.view === v);
  if (push) {
    const url = v === 'console' ? '?tab=console' : location.pathname;
    history.replaceState(null, '', url);
  }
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

document.addEventListener('keydown', (e) => {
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
