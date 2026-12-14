/* 舞台挂载、转场与指针呈现。媒体时间只从播放器读取。 */
(function (V) {
  V._rt.factories.createStage = function ({ S, fn, ui, ptr, sandboxState, params, RECORD, uiText }, renderPage) {
    const rt = V._rt;
    const { h, clamp } = V.u;
    const { getUiCfg } = rt.ui;
    let wipeState = { name: '', handler: null, dom: null };

    function buildScene(sc, si) {
      sc.root = h('div', { class: 'scene ' + (sc.cls || '') });
      sc.ctx = V.makeCtx(sc, si);
      // 构建需要实测 DOM 尺寸。保留旧根直到新幕可用，避免提前移除 iframe 导致无法恢复。
      const previous = S.current?.root;
      S.stage.insertBefore(sc.root, previous?.parentNode === S.stage ? previous : null);
      rt.inSceneBuild = true;
      rt.inSceneUpdate = true;
      try {
        sc.build(sc.root, sc.ctx);
        if (V.localizeDom) V.localizeDom(sc.root, si);
      } finally {
        rt.inSceneBuild = false;
        rt.inSceneUpdate = false;
      }
    }

    function ensurePptRuntime() {
      if (S.pptRt || !rt.factories.createPptRuntime) return S.pptRt;
      S.pptRt = rt.factories.createPptRuntime({
        params,
        renderAt: renderPage,
        uiText,
        makeCtrlIcon: rt.ui.makeCtrlIcon,
        switchMode: () => V.player.presentation.setMode('interactive'),
        stageInput: fn.stageInput,
        selectChapter: fn.selectChapter,
        renderCustomControls: fn.renderCustomControls,
        setOpenMenu: fn.setOpenMenu,
        toggleOsFull: fn.toggleOsFull,
        fallbackWebFull: fn.fallbackWebFull,
        exitWebFullIfActive: () => {
          if (!fn.isOsFull() && S.webFull) { fn.setWebFull(false); return true; }
          return false;
        },
        bindMenuAutoClose: fn.bindMenuAutoClose,
      });
      rt.pptRuntime = S.pptRt;
      return S.pptRt;
    }

    function mountControls(viewport, cfg, uiCfg) {
      if (V.pptMode) ensurePptRuntime();
      document.body.prepend(viewport);
      if (S.externalControls) return;
      ui.bar = V.pptMode ? S.pptRt.buildControlsBar(cfg, uiCfg) : fn.buildControlsBar(cfg, uiCfg);
      viewport.after(ui.bar);
    }

    V.mountStage = function () {
      const cfg = V.getCfg();
      if (!cfg.ppt) V.pptMode = false;
      const uiCfg = getUiCfg(cfg);
      const W = cfg.width || 1920, H = cfg.height || 1080;
      V.stageWidth = W;
      V.stageHeight = H;
      if (!ptr.inside) { ptr.x = W / 2; ptr.y = H / 2; }
      if (cfg.theme && !document.documentElement.dataset.theme) document.documentElement.dataset.theme = cfg.theme;
      document.documentElement.style.setProperty('--stage-w', W + 'px');
      document.documentElement.style.setProperty('--stage-h', H + 'px');
      S.externalControls = params.get('controls') === 'external' || uiCfg.controlsMode === 'external';
      document.body.classList.toggle('ctrl-external', S.externalControls);
      document.body.classList.toggle('ctrl-overlay', !S.externalControls && uiCfg.controlsMode === 'overlay');
      document.body.classList.toggle('ppt-mode', Boolean(V.pptMode));
      if (document.getElementById('stage')) return;

      const sbTxt = h('span', { class: 'v-sandbox-txt egg-ban-txt' }, uiText('sandboxActive'));
      const sbBack = h('button', { class: 'v-sandbox-back egg-back-btn', 'data-interactive': '1', type: 'button' }, uiText('sandboxBack'));
      const sbBar = h('div', { class: 'v-sandbox-bar egg-banner', 'data-interactive': '1' }, sbTxt, sbBack);
      const osdEl = h('div', { id: 'osd', 'aria-live': 'polite' });
      ui.bufferingText = h('span');
      ui.retry = h('button', { type: 'button', hidden: true, 'data-interactive': '1' }, uiText('retryPlayback'));
      ui.retry.onclick = fn.retryPlaybackAssets;
      ui.buffering = h('div', { id: 'buffering-status', role: 'status', 'aria-live': 'polite', 'data-interactive': '1' },
        ui.bufferingText, ui.retry,
        h('span', { class: 'buf-progress', 'aria-hidden': 'true' }, h('i', { class: 'buf-progress-bar' })));
      if (rt.loading) ui.buffering.classList.add('video-loading-panel');
      sandboxState.el = sbBar; sandboxState.txtEl = sbTxt; sandboxState.backEl = sbBack; ui.osd = osdEl;

      // #start-hint 统一为首屏及中途暂停共用的画面中央圆形播放/重播按钮
      ui.startHint = h('div', { id: 'start-hint', role: 'button', tabindex: '0' });
      fn.syncStartHint(cfg);
      const vp = h('div', { id: 'viewport' },
        h('div', { id: 'stage' },
          h('canvas', { id: 'gl', width: String(W), height: String(H), class: V.gl ? '' : 'is-off' }),
          h('div', { id: 'hud', 'data-interactive': '1', class: uiCfg.hud ? '' : 'is-off' }, h('div', { class: 'hud-track' }, h('i', { class: 'hud-bar' }))),
          h('div', { id: 'subs', 'data-sub-pos': 'center' },
            h('div', { class: 'sub-lead' }), h('span', { class: 'sub-speaker' }),
            h('p', { class: 'sub-text' }, h('span', { class: 'ghost' }), h('span')), h('div', { class: 'sub-tail' })),
          sbBar, h('div', { id: 'checkpoint-overlay' }), h('div', { id: 'wipe' }),
          h('div', { id: 'safe-guide' }, h('div', { class: 'safe-action' }), h('div', { class: 'safe-sub' }, 'SUBTITLE SAFE ZONE'))),
        osdEl, ui.buffering, ui.startHint);

      mountControls(vp, cfg, uiCfg);
    };

    function findNearestCut() {
      let near = 999, cutSc = null;
      for (const sc of V.scenes) {
        if (sc.start > 0 && Math.abs(S.now - sc.start) < Math.abs(near)) { near = S.now - sc.start; cutSc = sc; }
      }
      return { near, cutSc };
    }

    function resolveCutDur(cutSc, cfg, handler) {
      if (cutSc && cutSc.transitionDur !== undefined) return cutSc.transitionDur;
      return cfg.transitionDur === undefined ? (handler.dur || 0.28) : cfg.transitionDur;
    }

    function runTransition() {
      if (S.current && S.current.root) { S.current.root.style.transform = ''; S.current.root.style.opacity = ''; }
      if (V.pptMode) return;
      const box = document.getElementById('wipe');
      if (!box || V.scenes.length < 2) return;
      const cfg = V._cfgSnapshot(), { near, cutSc } = findNearestCut();
      const name = (cutSc && cutSc.transition) || cfg.transition || 'fade';
      const handler = V.transitions[name] || V.transitions.fade;
      if (!handler) return;
      if (wipeState.name !== name) {
        box.innerHTML = '';
        wipeState = { name, handler, dom: handler.mount ? handler.mount(box, cfg) : {} };
      }
      handler.update(wipeState.dom, near, resolveCutDur(cutSc, cfg, handler), S.current, cfg);
    }

    function updateHud() {
      const el = document.getElementById('hud');
      if (!el || el.classList.contains('is-off') || !(V.duration > 0)) return;
      const steps = Math.max(400, (V.stageWidth || 1920) * 2);
      el.querySelector('.hud-bar').style.width = ((Math.round(clamp(S.now / V.duration) * steps) / steps) * 100).toFixed(4) + '%';
    }

    function dampAxis(cur, target, k) {
      const next = cur + (target - cur) * k;
      return Math.abs(target - next) < 0.0005 ? target : next;
    }

    function syncStagePointerVars() {
      if (RECORD || !S.stage) return;
      const sig = `${ptr.sx.toFixed(4)}|${ptr.sy.toFixed(4)}|${ptr.presence.toFixed(4)}|${Math.round(ptr.x)}|${Math.round(ptr.y)}|${ptr.inside ? 1 : 0}`;
      if (S.stage._ptrSig === sig) return;
      S.stage._ptrSig = sig;
      S.stage.style.setProperty('--ptr-x', ptr.sx.toFixed(4));
      S.stage.style.setProperty('--ptr-y', ptr.sy.toFixed(4));
      S.stage.style.setProperty('--ptr-px', Math.round(ptr.x) + 'px');
      S.stage.style.setProperty('--ptr-py', Math.round(ptr.y) + 'px');
      S.stage.style.setProperty('--ptr-inside', ptr.inside ? '1' : '0');
      S.stage.style.setProperty('--ptr-presence', ptr.presence.toFixed(4));
    }

    function stepPointerSmoothing(dt) {
      if (RECORD || !S.stage) return;
      const k = dt > 0 ? 1 - Math.exp(-dt * 12) : 0.25;
      ptr.sx = dampAxis(ptr.sx, ptr.inside ? ptr.nx : 0, k);
      ptr.sy = dampAxis(ptr.sy, ptr.inside ? ptr.ny : 0, k);
      ptr.presence = dampAxis(ptr.presence, ptr.inside ? 1 : 0, k);
      syncStagePointerVars();
    }
    return { buildScene, stepPointerSmoothing, runTransition, updateHud };
  };
})(globalThis.V);
