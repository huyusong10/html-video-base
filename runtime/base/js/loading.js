/* Optional entry script. It runs before the player and needs no stylesheet. */
(function () {
  if (typeof location === 'undefined' || !document.body) return;
  const params = new URLSearchParams(location.search);
  if (params.has('record') || params.has('capture')) return;

  const V = globalThis.V = globalThis.V || {};
  if (V._loading) return;

  function resolveLabels() {
    const lang = document.documentElement.lang.toLowerCase();
    if (/^zh-(?:tw|hk|mo|hant)(?:-|$)/.test(lang)) return ['正在載入…', '載入失敗', '重試'];
    if (lang === 'zh' || lang.startsWith('zh-')) return ['正在加载…', '加载失败', '重试'];
    return ['Loading…', 'Loading failed', 'Retry'];
  }

  function injectDefaultStyle() {
    const style = document.createElement('style');
    style.id = 'video-loading-default-style';
    style.textContent = `
      #video-loading {
        --vl-bg: var(--bg, #0f172a);
        --vl-ink: var(--ink, #f8fafc);
        --vl-accent: var(--accent, #38bdf8);
        --vl-track: color-mix(in srgb, currentColor 18%, transparent);
        --vl-bar-w: min(260px, 72vw);
        --vl-bar-h: 4px;
        --vl-radius: 999px;
        position: fixed; inset: 0; z-index: 1000;
        display: grid; place-items: center; background: var(--vl-bg); color: var(--vl-ink);
        font: 500 16px/1.5 system-ui, sans-serif;
      }
      #video-loading .vl-panel { display: flex; flex-direction: column; align-items: center; gap: 10px; }
      #video-loading .vl-row { display: flex; align-items: center; gap: 12px; }
      #video-loading .vl-progress {
        width: var(--vl-bar-w); height: var(--vl-bar-h); border-radius: var(--vl-radius);
        background: var(--vl-track); overflow: hidden;
      }
      #video-loading .vl-progress-bar {
        width: 100%; height: 100%; background: var(--vl-accent);
        transform-origin: left center; transform: scaleX(var(--vl-progress-ratio, 0));
      }
      #video-loading[data-loading-state="failed"] .vl-progress { display: none; }
      #video-loading button {
        padding: 4px 12px; font: inherit; color: inherit; background: transparent;
        border: 1px solid currentColor; border-radius: 6px; cursor: pointer;
      }
    `;
    // 插入 head 最前面使默认样式保持最低覆盖顺序，开发者无需 !important 即可直接覆写。
    document.head.prepend(style);
  }

  function createDefaultScreen(labels) {
    injectDefaultStyle();
    const screen = document.createElement('div');
    screen.id = 'video-loading';
    const panel = document.createElement('div');
    panel.className = 'vl-panel';
    const row = document.createElement('div');
    row.className = 'vl-row';
    const status = document.createElement('span');
    status.setAttribute('role', 'status');
    status.dataset.loadingStatus = '';
    status.textContent = labels[0];
    const retry = document.createElement('button');
    retry.type = 'button';
    retry.dataset.loadingRetry = '';
    retry.textContent = labels[2];
    retry.hidden = true;
    retry.onclick = () => location.reload();
    const bar = document.createElement('div');
    bar.className = 'vl-progress';
    bar.dataset.loadingBar = '';
    bar.setAttribute('role', 'progressbar');
    bar.setAttribute('aria-valuemin', '0');
    bar.setAttribute('aria-valuemax', '100');
    const fill = document.createElement('div');
    fill.className = 'vl-progress-bar';
    bar.append(fill);
    row.append(status, retry);
    panel.append(row, bar);
    screen.append(panel);
    document.body.append(screen);
    return { screen, status, retry, bar };
  }

  function resolveScreenNodes(labels) {
    // 若页面已在 loading.js 前预置了自定义 #video-loading，则完全保留作者 DOM 与样式实现零闪烁接管。
    const custom = document.getElementById('video-loading');
    if (!custom) return createDefaultScreen(labels);
    const status = custom.querySelector('[data-loading-status], [role="status"]');
    const bar = custom.querySelector('[data-loading-bar], [role="progressbar"]');
    const retry = custom.querySelector('[data-loading-retry], button');
    if (status && !status.textContent) status.textContent = labels[0];
    if (retry) {
      retry.hidden = true;
      if (!retry.onclick) retry.onclick = () => location.reload();
    }
    return { screen: custom, status, retry, bar };
  }

  const labels = resolveLabels();
  const { screen, status, retry, bar } = resolveScreenNodes(labels);
  screen.dataset.loadingState = 'loading';
  screen.dataset.progressMode = 'indeterminate';

  const locked = [];
  function lock(element) {
    if (element && !element.inert) {
      element.inert = true;
      locked.push(element);
    }
  }

  function blockKeys(event) {
    if (screen.contains(event.target)) return;
    event.stopImmediatePropagation();
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key === 'Tab' && retry && !retry.hidden) retry.focus();
    event.preventDefault();
  }
  window.addEventListener('keydown', blockKeys, true);

  function fail() {
    screen.dataset.loadingState = 'failed';
    if (status) status.textContent = labels[1];
    if (retry) {
      retry.hidden = false;
      if (document.hasFocus()) retry.focus();
    }
  }

  function applyProgressState(ratio) {
    if (typeof ratio !== 'number' || !Number.isFinite(ratio)) {
      screen.dataset.progressMode = 'indeterminate';
      screen.style.removeProperty('--vl-progress');
      screen.style.removeProperty('--vl-progress-ratio');
      bar?.removeAttribute('aria-valuenow');
      return null;
    }
    const clamped = Math.max(0, Math.min(1, ratio));
    const pct = Math.round(clamped * 100);
    screen.dataset.progressMode = 'determinate';
    screen.style.setProperty('--vl-progress', `${pct}%`);
    screen.style.setProperty('--vl-progress-ratio', String(clamped));
    bar?.setAttribute('aria-valuenow', String(pct));
    return pct;
  }

  function setProgress(ratio, label) {
    if (!screen.isConnected || screen.dataset.loadingState === 'failed') return;
    const pct = applyProgressState(ratio);
    if (!status) return;
    if (pct === null) {
      status.textContent = labels[0];
      return;
    }
    const note = label ? ` (${String(label).slice(0, 60)})` : '';
    status.textContent = `${labels[0]} ${pct}%${note}`;
  }

  function finish() {
    window.removeEventListener('keydown', blockKeys, true);
    for (const element of locked.splice(0)) element.inert = false;
    screen.remove();
  }

  function waitForPaint() {
    if (document.hidden) return Promise.resolve();
    return new Promise(resolve => {
      // 双帧只能让出绘制机会。支持绘制观测时等待实际首次内容绘制，切后台或无绘制时仍须放行。
      let observer, frame;
      function finishWait() {
        clearTimeout(deadline);
        cancelAnimationFrame(frame);
        observer?.disconnect();
        document.removeEventListener('visibilitychange', onVisibility);
        resolve();
      }
      function onVisibility() { if (document.hidden) finishWait(); }
      const paint = 'first-contentful-paint';
      const observe = window.PerformanceObserver?.supportedEntryTypes?.includes('paint')
        && !performance.getEntriesByName(paint).length;
      // 可观测的首绘最多等一秒，防止不可见的嵌入页永久挂起。其余路径保留原双帧和 100ms 兜底。
      const deadline = setTimeout(finishWait, observe ? 1000 : 100);
      document.addEventListener('visibilitychange', onVisibility);
      if (observe) {
        observer = new PerformanceObserver(list => {
          if (list.getEntriesByName(paint).length) finishWait();
        });
        observer.observe({ type: 'paint', buffered: true });
      } else {
        frame = requestAnimationFrame(() => { frame = requestAnimationFrame(finishWait); });
      }
    });
  }

  V._loading = { fail, finish, lock, setProgress, waitForPaint, isActive: () => screen.isConnected };
  document.addEventListener('DOMContentLoaded', () => {
    if (typeof V.boot !== 'function' && screen.isConnected) fail();
  }, { once: true });
})();
