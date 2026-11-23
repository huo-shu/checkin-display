/**
 * 放映：把大屏内容投到另一块显示器。
 *
 * 浏览器不允许脚本移动「当前窗口」，所以做法是打开一个定位到目标屏幕的
 * 独立窗口（只显示大屏内容），再让它进入全屏。
 *
 * 选屏规则：
 *  - 单屏：直接在当前屏放映
 *  - 双屏：自动选「不是当前窗口所在」的那一块
 *  - 三屏及以上：弹出列表让操作人选择
 */
(() => {
  const $ = (id) => document.getElementById(id);
  const params = new URLSearchParams(location.search);
  const notify = (msg) => (window.__checkin?.notify ? window.__checkin.notify(msg) : alert(msg));

  /* ---------------- 放映窗口自身 ---------------- */

  if (params.has('present')) {
    document.body.dataset.present = '1';
    const gate = $('presentGate');

    const sync = () => {
      gate.hidden = !!document.fullscreenElement;
    };

    const enter = async () => {
      try {
        await document.documentElement.requestFullscreen({ navigationUI: 'hide' });
      } catch {
        /* 浏览器拒绝时保留下面的确认按钮 */
      }
      sync();
    };

    document.addEventListener('fullscreenchange', sync);
    // 整块遮罩都可点：浏览器要求一次明确手势时，点画面任意位置即可
    gate.onclick = enter;

    // 多数情况下打开窗口的那次点击会继承激活，可以直接全屏；
    // 被拦截时退回“点一次开始放映”。
    enter();
    setTimeout(enter, 250);
    return;
  }

  /* ---------------- 主窗口：选择屏幕并打开 ---------------- */

  const btn = $('btnPresent');
  if (!btn) return;

  let presentWin = null;

  async function getScreens() {
    if (!('getScreenDetails' in window)) return null;
    try {
      return await window.getScreenDetails();
    } catch {
      return null; // 用户拒绝授权或浏览器不支持
    }
  }

  /** 没有 Window Management API 时的兜底：按常见双屏布局推断 */
  function fallbackScreen() {
    const s = window.screen;
    const left = s.availLeft || 0;
    const top = s.availTop || 0;
    if (!s.isExtended) {
      return { label: '当前显示器', availLeft: left, availTop: top, availWidth: s.availWidth, availHeight: s.availHeight };
    }
    const onPrimary = left === 0 && top === 0;
    return onPrimary
      ? { label: '副屏（右）', availLeft: left + s.availWidth, availTop: top, availWidth: s.availWidth, availHeight: s.availHeight }
      : { label: '主屏', availLeft: 0, availTop: 0, availWidth: s.availWidth, availHeight: s.availHeight };
  }

  function askScreen(screens, current) {
    return new Promise((resolve) => {
      const list = $('screenList');
      const modal = $('screenModal');
      list.innerHTML = '';

      const done = (v) => {
        modal.hidden = true;
        resolve(v);
      };

      screens.forEach((s, i) => {
        const item = document.createElement('button');
        item.className = 'screen-item';
        item.type = 'button';

        const main = document.createElement('span');
        const title = document.createElement('span');
        title.className = 's-main';
        title.textContent = s.label || `显示器 ${i + 1}`;
        const sub = document.createElement('span');
        sub.className = 's-sub';
        sub.textContent = `${s.availWidth} × ${s.availHeight}`;
        main.append(title, document.createElement('br'), sub);

        const tags = document.createElement('span');
        tags.className = 's-tag';
        tags.textContent = [s === current ? '当前' : '', s.isPrimary ? '主显示器' : ''].filter(Boolean).join(' · ') || '副显示器';

        item.append(main, tags);
        item.onclick = () => done(s);
        list.appendChild(item);
      });

      $('screenCancel').onclick = () => done(null);
      modal.hidden = false;
    });
  }

  async function pickScreen() {
    const details = await getScreens();
    if (!details) return { screen: fallbackScreen(), known: false };

    const screens = details.screens || [];
    if (!screens.length) return { screen: fallbackScreen(), known: false };
    if (screens.length === 1) return { screen: screens[0], known: true };
    if (screens.length === 2) {
      const other = screens.find((s) => s !== details.currentScreen);
      return { screen: other || screens[1], known: true };
    }
    return { screen: await askScreen(screens, details.currentScreen), known: true };
  }

  function openPresent(screen) {
    const left = Math.round(screen?.availLeft ?? 0);
    const top = Math.round(screen?.availTop ?? 0);
    const width = Math.round(screen?.availWidth || window.screen.availWidth);
    const height = Math.round(screen?.availHeight || window.screen.availHeight);

    if (presentWin && !presentWin.closed) presentWin.close();

    const feat = `popup=yes,left=${left},top=${top},width=${width},height=${height}`;
    const win = window.open('/?present=1', `checkin-present-${Date.now()}`, feat);
    if (!win) {
      notify('放映窗口被浏览器拦截：请再点一次「放映」');
      return;
    }
    presentWin = win;
    win.focus();
  }

  btn.onclick = async (e) => {
    e.preventDefault();
    btn.disabled = true;
    try {
      const { screen } = await pickScreen();
      if (!screen) return; // 用户取消
      openPresent(screen);
    } finally {
      btn.disabled = false;
    }
  };

  // 放映窗口被关掉后清掉引用
  setInterval(() => {
    if (presentWin && presentWin.closed) presentWin = null;
  }, 2000);
})();
