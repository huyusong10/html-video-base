/* core/13d-player-input.js · 全屏/网页全屏、键盘快捷键、指针平滑坐标与 PotPlayer 速隐 */
(function (V) {
  V._rt.factories.createPlayerInput = function (ctx) {
    const { S, fn, ui, ptr, sandboxState, RECORD, uiText, changed } = ctx;
    const { clamp } = V.u;
    const getUiCfg = V._rt.ui.getUiCfg;

    function chaptersList() {
      return V.getChapters ? V.getChapters() : [];
    }

    function activeChapterAt(t = S.now) {
      return V.chapterAt ? V.chapterAt(t) : null;
    }

    function isOsFull() {
      return Boolean(document.fullscreenElement || document.webkitFullscreenElement);
    }

    function syncParentFrameFull(on) {
      try {
        const frameEl = window.frameElement;
        if (!frameEl) return;
        if (on) {
          S.savedFrameStyle = frameEl.getAttribute('style');
          frameEl.style.cssText += ';position:fixed !important;inset:0 !important;width:100vw !important;height:100vh !important;max-width:none !important;max-height:none !important;z-index:2147483647 !important;border:0 !important;border-radius:0 !important;margin:0 !important;';
        } else if (S.savedFrameStyle === null) frameEl.removeAttribute('style');
        else frameEl.setAttribute('style', S.savedFrameStyle);
      } catch {}
    }

    function setBtnIcon(btn, cacheKey, iconSpec, title, active) {
      if (!btn || !btn.classList.contains('ctrl-icon-btn')) return;
      btn.classList.toggle('on', active);
      V._rt.ui.swapBtnIcon(btn, cacheKey, iconSpec, title);
    }

    function syncFullUI() {
      const osOn = isOsFull();
      const icons = getUiCfg(V.getCfg()).icons;
      changed('display');
      document.body.classList.toggle('os-full', osOn);
      document.body.classList.toggle('web-full', S.webFull);
      setBtnIcon(ui.webfull, S.webFull ? 'webExit' : 'webEnter', S.webFull ? icons.webExit : icons.webEnter, uiText(S.webFull ? 'webExit' : 'webEnter'), S.webFull);
      setBtnIcon(ui.full, osOn ? 'fullExit' : 'fullEnter', osOn ? icons.fullExit : icons.fullEnter, uiText(osOn ? 'fullExit' : 'fullEnter'), osOn);
      fn.scheduleUiHide(getUiCfg(V.getCfg()).idleHideDelay);
      fit();
    }

    function setWebFull(on) {
      S.webFull = Boolean(on);
      syncParentFrameFull(S.webFull);
      syncFullUI();
      // 外部托管底栏和沙箱模式改由专用 MessagePort display 能力协调全屏，停发旧的通配 postMessage 广播。
      if (!S.externalControls && V._rt.embedding?.mode !== 'sandbox') {
        try { window.parent.postMessage({ type: 'video:webfull', active: S.webFull }, '*'); } catch {}
      }
    }

    function fallbackWebFull(toggleMode) {
      if (getUiCfg(V.getCfg()).webFull) setWebFull(toggleMode ? !S.webFull : true);
    }

    function setFullscreen(active) {
      if (Boolean(active) === isOsFull()) return Promise.resolve();
      const element = active ? document.documentElement : document;
      const request = active ? (element.requestFullscreen || element.webkitRequestFullscreen)
        : (document.exitFullscreen || document.webkitExitFullscreen);
      if (!request) return Promise.reject(new DOMException('Fullscreen unavailable', 'NotSupportedError'));
      return Promise.resolve(request.call(element));
    }

    function toggleOsFull() {
      if (isOsFull()) {
        (document.exitFullscreen || document.webkitExitFullscreen || (() => {})).call(document);
        return;
      }
      setFullscreen(true).catch(() => fallbackWebFull(false));
    }

    function jumpChapterDelta(delta) {
      const list = chaptersList(), cur = activeChapterAt(S.now);
      if (!cur || !list.length) return;
      const idx = cur.index;
      if (delta > 0 && idx < list.length - 1) fn.seek(list[idx + 1].start + 0.01);
      if (delta < 0) fn.seek(list[Math.max(0, S.now - cur.start < 1.5 ? idx - 1 : idx)].start + 0.01);
      const next = activeChapterAt(S.now);
      if (next) fn.flashOsd(`${String(next.index + 1).padStart(2, '0')} ${next.title}`);
    }

    function isEditableTarget(target) {
      if (!target) return false;
      if (target.isContentEditable) return true;
      if (target.tagName === 'INPUT' && target.type === 'range') return false;
      return /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName || '');
    }

    function isNativeSpaceTarget(target) {
      return Boolean(target && target.closest && target.closest('button, a'));
    }

    function handleEscapeKey(bar, e) {
      if (bar?.classList.contains('menu-open')) {
        fn.setOpenMenu(bar, '', true);
        e.preventDefault();
      } else if (sandboxState.active) { fn.exitSandbox(true); e.preventDefault(); }
      else if (!isOsFull() && S.webFull) { setWebFull(false); e.preventDefault(); }
    }

    function toggleMuteShortcut() {
      const next = !S.audioRt.isAllMuted();
      S.audioRt.setMuted(next);
      const pct = Math.round(S.audioRt.getState(S.now).volume * 100);
      fn.flashOsd(next ? uiText('osdMuted') : uiText('osdVol', { pct }));
    }

    function toggleBgmShortcut() {
      if (!S.audioRt.hasBgm()) return;
      const next = !S.audioRt.getState(S.now).bgmOn;
      S.audioRt.setBgm(next);
      fn.flashOsd(uiText(next ? 'osdBgmOn' : 'osdBgmOff'));
    }

    function seekDeltaShortcut(stepSec) {
      fn.seek(S.now + stepSec);
      fn.flashOsd(`${stepSec > 0 ? '+' : ''}${stepSec}s  ${V._rt.ui.fmtTime(S.now)}`);
    }

    function stepFrameShortcut(dir) {
      const fps = Math.max(1, Number(V.getCfg().fps) || 30);
      fn.pause();
      fn.seek(S.now + dir / fps, true);
    }

    function bindKeyboard(bar) {
      const keyMap = {
        '.': () => stepFrameShortcut(1),
        ',': () => stepFrameShortcut(-1),
        ']': () => jumpChapterDelta(1),
        PageDown: () => jumpChapterDelta(1),
        '[': () => jumpChapterDelta(-1),
        PageUp: () => jumpChapterDelta(-1),
        w: () => fallbackWebFull(true),
        W: () => fallbackWebFull(true),
        f: toggleOsFull,
        F: toggleOsFull,
        m: toggleMuteShortcut,
        M: toggleMuteShortcut,
        b: toggleBgmShortcut,
        B: toggleBgmShortcut,
        ArrowUp: e => { e.preventDefault(); fn.stepVolumeBy(0.05, true); },
        ArrowDown: e => { e.preventDefault(); fn.stepVolumeBy(-0.05, true); },
        ArrowRight: e => { if (!fn.isVolumeRange(e.target)) seekDeltaShortcut(e.shiftKey ? 1 : 5); },
        ArrowLeft: e => { if (!fn.isVolumeRange(e.target)) seekDeltaShortcut(e.shiftKey ? -1 : -5); },
      };
      document.addEventListener('keydown', e => {
        if (e.defaultPrevented) return;
        if (e.key === 'Escape') { handleEscapeKey(bar, e); return; }
        if (e.ctrlKey || e.metaKey || e.altKey || isEditableTarget(e.target)) return;
        if (e.code === 'Space') {
          if (!isNativeSpaceTarget(e.target)) { e.preventDefault(); S.playing ? fn.pause() : fn.play(); }
          return;
        }
        if (keyMap[e.key]) keyMap[e.key](e);
      });
    }

    function resetPointerLeave() {
      ptr.inside = false;
      ptr.down = false;
      ptr.nx = 0;
      ptr.ny = 0;
    }

    function isEventOverBar(bar, target) {
      return Boolean(bar && target && bar.contains && bar.contains(target));
    }

    function hitRect(r, cx, cy) {
      if (r.width <= 0 || r.height <= 0) return false;
      return cx >= r.left && cx <= r.right && cy >= r.top && cy <= r.bottom;
    }

    function isPointerOverBar(bar, e) {
      if (!bar) return false;
      if (isEventOverBar(bar, e.target)) return true;
      return Number.isFinite(e.clientX) && hitRect(bar.getBoundingClientRect(), e.clientX, e.clientY);
    }

    function applyStagePointerCoords(e) {
      if (RECORD || !S.stage || !Number.isFinite(e.clientX)) return;
      const r = S.stage.getBoundingClientRect();
      ptr.active = true;
      ptr.rawX = (e.clientX - r.left) / r.width * (V.stageWidth || 1920);
      ptr.rawY = (e.clientY - r.top) / r.height * (V.stageHeight || 1080);
      if (!hitRect(r, e.clientX, e.clientY)) {
        resetPointerLeave();
        return;
      }
      const rx = clamp((e.clientX - r.left) / r.width, 0, 1);
      const ry = clamp((e.clientY - r.top) / r.height, 0, 1);
      ptr.inside = true;
      ptr.x = rx * (V.stageWidth || 1920);
      ptr.y = ry * (V.stageHeight || 1080);
      ptr.nx = rx * 2 - 1;
      ptr.ny = ry * 2 - 1;
    }

    function updatePointerFromEvent(bar, e) {
      applyStagePointerCoords(e);
      ptr.overUI = Boolean(isPointerOverBar(bar, e) || e.target?.closest?.('[data-video-ui],#search-modal,#help-modal'));
      if (ptr.overUI) resetPointerLeave();
    }

    function showPointerUi(uiCfg) {
      if (S.externalControls) return;
      S.pointerInPlayer = true;
      document.body.classList.remove('ui-keyboard');
      fn.flashUi(uiCfg.idleHideDelay);
    }

    function wakeFromPointer(bar, uiCfg, e, force) {
      updatePointerFromEvent(bar, e);
      if (e.clientX < 0 || e.clientX >= innerWidth || e.clientY < 0 || e.clientY >= innerHeight) return;
      if (!force && Math.abs(e.clientX - S.lastPtrX) < 1 && Math.abs(e.clientY - S.lastPtrY) < 1) return;
      S.lastPtrX = e.clientX;
      S.lastPtrY = e.clientY;
      showPointerUi(uiCfg);
    }

    function isBarOverlayHidden(bar) {
      const body = document.body;
      if (!body.matches('.ctrl-overlay, .web-full, .os-full, [data-video-host-fullscreen]')) return false;
      // 开播后处于暂停态时底栏保持可见，避免误拦截第一次底栏点击
      if (body.matches('.ui-active, .scrubbing, .menu-open, .started:not(.playing):not(.ppt-mode)')) return false;
      return !(body.classList.contains('ui-keyboard') && bar?.matches(':has(:focus-visible)'));
    }

    function bindBlindBarGuard(bar, uiCfg) {
      if (!bar) return;
      let blindClick = false;
      bar.addEventListener('pointerdown', e => {
        blindClick = isBarOverlayHidden(bar);
        if (!blindClick) return;
        e.stopPropagation();
        e.preventDefault();
        fn.flashUi(uiCfg.idleHideDelay);
      }, true);
      bar.addEventListener('click', e => {
        if (!blindClick || !e.detail) return;
        blindClick = false;
        e.stopPropagation();
        e.preventDefault();
        if (S.playing && !V.pptMode) fn.pause();
      }, true);
    }

    function clearPlayerPointer(bar, delay) {
      S.pointerInPlayer = false;
      ptr.active = false;
      ptr.overUI = false;
      S.lastPtrX = -9999;
      S.lastPtrY = -9999;
      resetPointerLeave();
      fn.setOpenMenu(bar, '');
      document.body.classList.remove('ui-keyboard');
      if (delay > 0) fn.scheduleUiHide(delay);
      else {
        clearTimeout(S.idleTimer);
        document.body.classList.remove('ui-active');
      }
    }

    function bindIframeWake(viewport, uiCfg) {
      const connected = new WeakSet();
      const connect = frame => {
        const doc = frame.contentDocument;
        if (!doc || connected.has(doc)) return;
        connected.add(doc);
        let x, y;
        doc.addEventListener('pointermove', e => {
          if (e.clientX === x && e.clientY === y) return;
          x = e.clientX;
          y = e.clientY;
          showPointerUi(uiCfg);
        }, { capture: true, passive: true });
        doc.addEventListener('pointerdown', () => showPointerUi(uiCfg), { capture: true, passive: true });
      };
      document.addEventListener('load', e => {
        if (e.target.tagName === 'IFRAME' && viewport.contains(e.target)) connect(e.target);
      }, true);
      viewport.querySelectorAll('iframe').forEach(connect);
    }

    // 仅由真实交互控件与播放器自身浮层拦截舞台点击；外层纯排版容器挂 data-interactive 时不再吞掉播放/暂停
    const STAGE_CTRL_SELECTOR = [
      '#controls', '#hud', '#buffering-status', '#checkpoint-overlay', '.v-sandbox-bar',
      '#search-modal', '#help-modal', '[data-video-ui]', '[data-no-stage-click]',
      'button', 'a[href]', 'input', 'select', 'textarea', 'label', 'summary', 'details',
      'iframe', 'video[controls]', 'audio[controls]',
      '[role="button"]', '[role="slider"]', '[role="switch"]', '[role="tab"]', '[role="menuitem"]',
      '[contenteditable="true"]',
    ].join(',');

    function isStageControlTarget(target) {
      return Boolean(target && target.closest && target.closest(STAGE_CTRL_SELECTOR));
    }

    function bindIdleWake(bar, uiCfg) {
      const viewport = document.getElementById('viewport');
      bindBlindBarGuard(bar, uiCfg);
      if (bar) bindIframeWake(viewport, uiCfg);
      const wakeOnFocus = () => {
        if (document.documentElement.matches(':hover')) showPointerUi(uiCfg);
      };
      const wakeOnKeyboard = e => {
        if (!bar?.contains(e.target) || !e.target.matches(':focus-visible')) return;
        document.body.classList.add('ui-keyboard');
        fn.flashUi(uiCfg.idleHideDelay);
      };
      const clearOnLeave = e => {
        if (e.pointerType !== 'touch') clearPlayerPointer(bar, uiCfg.leaveHideDelay);
      };
      const clearDown = () => { ptr.down = false; };
      document.addEventListener('pointerenter', e => {
        if (e.target === document || (e.target.tagName === 'IFRAME' && viewport.contains(e.target))) wakeFromPointer(bar, uiCfg, e, true);
      }, true);
      addEventListener('pointermove', e => wakeFromPointer(bar, uiCfg, e, false));
      document.addEventListener('pointerleave', clearOnLeave);
      document.addEventListener('mouseleave', clearOnLeave);
      addEventListener('blur', () => {
        if (document.hasFocus() && document.activeElement?.tagName === 'IFRAME') return;
        clearPlayerPointer(bar, 0);
      });
      addEventListener('focus', wakeOnFocus);
      document.addEventListener('visibilitychange', () => {
        if (document.hidden) clearPlayerPointer(bar, 0);
        else wakeOnFocus();
      });
      addEventListener('pointerdown', e => {
        updatePointerFromEvent(bar, e);
        showPointerUi(uiCfg);
        if (ptr.inside) ptr.down = true;
      });
      addEventListener('pointerup', clearDown);
      addEventListener('pointercancel', clearDown);
      bar?.addEventListener('focusin', wakeOnKeyboard);
      bar?.addEventListener('keydown', e => {
        if (e.defaultPrevented || e.key === 'Enter' || e.code === 'Space' ||
            fn.isVolumeRange(e.target) || isEditableTarget(e.target)) wakeOnKeyboard(e);
      });
      wakeOnFocus();
      if (!V.pptMode && stageInput('stageClick')) {
        ui.startHint?.addEventListener('click', e => {
          e.stopPropagation();
          if (!S.playing) fn.play();
        });
        viewport.addEventListener('click', e => {
          if (isStageControlTarget(e.target)) return;
          if (!S.playing && fn.isInteractiveHold()) return;
          S.playing ? fn.pause() : fn.play();
        });
      }
    }

    function stageInput(name) {
      return V.getCfg().ui[name] ?? !S.externalControls;
    }

    function bindInteractiveStage(uiCfg) {
      if (sandboxState.backEl) sandboxState.backEl.onclick = e => { e.stopPropagation(); fn.exitSandbox(true); };
      if (!V.pptMode && uiCfg.hud) fn.bindScrubber(document.getElementById('hud'));
      document.addEventListener('fullscreenchange', syncFullUI);
      document.addEventListener('webkitfullscreenchange', syncFullUI);
      addEventListener('blur', () => fn.endScrub());
      document.addEventListener('visibilitychange', () => { if (document.hidden) fn.endScrub(); });
      bindIdleWake(ui.bar, uiCfg);
    }

    function applyHostOverlap(letterbox, scale) {
      if (!S.externalControls || RECORD) return;
      const dodge = S.overlayBottom > 0 ? Math.max(0, (S.overlayBottom + 6 - letterbox) / Math.max(0.1, scale)) : 0;
      S.stage.style.setProperty('--ctrl-dodge', Math.round(dodge) + 'px');
    }

    function fit() {
      const vp = document.getElementById('viewport');
      const bar = ui.bar;
      const W = V.stageWidth || 1920, H = V.stageHeight || 1080;
      // 默认底栏保留原有 46px 布局回退；外部栏位只使用宿主声明的实际占用。
      const ctrlH = S.externalControls ? S.reservedBottom : ((bar && bar.offsetHeight) || 46);
      document.body.style.setProperty('--ctrl-layout-h', ctrlH + 'px');
      const vpW = (vp && vp.clientWidth) || innerWidth;
      const vpH = (vp && vp.clientHeight) || innerHeight;
      const k = Math.min(vpW / W, vpH / H);
      const letterbox = Math.max(0, (vpH - H * k) / 2);
      const overlap = Math.round(Math.max(0, (ctrlH + 6 - letterbox) / Math.max(0.1, k)));
      S.stage.style.transform = `translate(-50%,-50%) scale(${k})`;
      S.stage.style.setProperty('--ctrl-overlap', overlap + 'px');
      applyHostOverlap(letterbox, k);
      if (vp) vp.style.setProperty('--k', k);
      if (bar?.dataset.menu === 'sound') fn.positionSoundMenu(bar);
    }

    Object.assign(fn, {
      chaptersList, activeChapterAt, isOsFull, syncFullUI, setWebFull, fallbackWebFull,
      setFullscreen, toggleOsFull, jumpChapterDelta, seekDeltaShortcut, bindKeyboard,
      stageInput, bindInteractiveStage, fit,
    });
  };
})(globalThis.V = globalThis.V || {});
