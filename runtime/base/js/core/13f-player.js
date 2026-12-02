/* core/13f-player.js · 播放器核心状态机、舞台挂载、转场沙盒、主循环与 V.start / V.boot 入口 */
(function (V) {
  if (typeof location === 'undefined') return;
  const rt = V._rt;
  const { clamp, h, syncVideoClip } = V.u;
  const { getUiCfg, fmtTime } = rt.ui;

  const params = new URLSearchParams(location.search);
  const RECORD = params.has('record') || params.has('capture');
  const DEV = params.has('dev') && !RECORD;
  rt.isRecord = RECORD;

  const AUDIO_BUFFERING_DELAY_MS = 300;
  let resolveReady, rejectReady;
  const readyPromise = new Promise((resolve, reject) => { resolveReady = resolve; rejectReady = reject; });
  // 课程作者仍可只等待 boot()；未订阅北向接口时不产生第二个未处理的 rejection。
  readyPromise.catch(() => {});
  V.whenPlayerReady = () => readyPromise;

  const ptr = (V.pointer = V.pointer || {
    x: 960, y: 540, rawX: 960, rawY: 540, nx: 0, ny: 0, sx: 0, sy: 0, presence: 0, active: false, inside: false, down: false, overUI: false,
  });
  const ui = {};
  const sandboxState = { active: false, entering: false, autoExitOnLast: true, returnTime: null, el: null, txtEl: null, backEl: null };
  const S = {
    stage: null, current: null, now: 0, prevRenderNow: 0, playing: false,
    lastTs: 0, lastFrameTs: 0, ambientOffset: 0, idleSec: 0, ended: false, scrubbing: false,
    buffering: false, bufferingError: '', waitingAssets: false, audioStallSince: 0,
    loadingProgress: null, loadingLabel: '', unsubFrameProgress: null,
    showSubs: !params.has('nosubs'), playbackRate: 1, loopScene: false,
    lastSeekTarget: -1, lastSeekAt: 0, activeCueIdx: -1,
    webFull: false, savedFrameStyle: null, idleTimer: 0, osdTimer: 0,
    pointerInPlayer: false, lastPtrX: -9999, lastPtrY: -9999,
    wipeState: { name: '', handler: null, dom: null }, cssImageDecodes: new Map(),
    audioRt: null, pptRt: null, localeSwitch: Promise.resolve(), localeLoading: false, pendingLang: null,
    externalControls: false, playerReady: false, capabilities: null, downloads: null,
    reservedBottom: 0, overlayBottom: 0, catalog: {}, lastScrubSeek: 0, scrubId: 0,
  };
  const fn = {};
  const uiText = (key, vars) => (V.uiStr ? V.uiStr(key, vars) : key);
  const changed = (...names) => { S.capabilities?.changed(...names); };
  const ctx = { S, fn, ui, ptr, sandboxState, params, RECORD, DEV, uiText, changed };

  const assetsApi = rt.factories.createPlayerAssets(ctx);
  rt.factories.createPlayerLocale(ctx);
  rt.factories.createPlayerChrome(ctx);
  rt.factories.createPlayerInput(ctx);
  rt.factories.createPlayerApi(ctx);

  function ensurePptRuntime() {
    if (S.pptRt || !rt.factories.createPptRuntime) return S.pptRt;
    S.pptRt = rt.factories.createPptRuntime({
      params,
      renderAt: t => { S.ambientOffset = 0; render(t, 0); },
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
    ui.retry.onclick = retryPlaybackAssets;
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

  function sceneAt(t) {
    for (const sc of V.scenes) if (t < sc.start + sc.duration) return sc;
    return V.scenes[V.scenes.length - 1];
  }

  function enter(sc) {
    if (S.current && S.current.root) S.current.root.remove();
    rt.videoClips.clear();
    rt.subtitlesRuntime?.resetSceneSubLayout?.();
    const si = V.scenes.indexOf(sc);
    rt.currentSceneIdx = si;
    sc.root = h('div', { class: 'scene ' + (sc.cls || '') });
    sc.ctx = V.makeCtx(sc, si);
    S.stage.appendChild(sc.root);
    rt.inSceneBuild = true;
    rt.inSceneUpdate = true;
    try {
      sc.build(sc.root, sc.ctx);
      if (V.localizeDom) V.localizeDom(sc.root, si);
    } finally {
      rt.inSceneBuild = false;
      rt.inSceneUpdate = false;
    }
    S.current = sc;
    if (S.audioRt && S.audioRt.syncSceneVolume) S.audioRt.syncSceneVolume();
    V.emit('onSceneEnter', { scene: sc, sceneIndex: si });
  }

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
    if (S.wipeState.name !== name) {
      box.innerHTML = '';
      S.wipeState = { name, handler, dom: handler.mount ? handler.mount(box, cfg) : {} };
    }
    handler.update(S.wipeState.dom, near, resolveCutDur(cutSc, cfg, handler), S.current, cfg);
  }

  function updateHud() {
    const el = document.getElementById('hud');
    if (!el || el.classList.contains('is-off') || !(V.duration > 0)) return;
    const steps = Math.max(400, (V.stageWidth || 1920) * 2);
    el.querySelector('.hud-bar').style.width = ((Math.round(clamp(S.now / V.duration) * steps) / steps) * 100).toFixed(4) + '%';
  }

  function syncSceneVideoClips(lt) {
    const tick = rt.renderTick || 0;
    for (const clip of rt.videoClips) {
      if (!clip.isConnected) continue;
      if (clip._vclip && clip._vclip._syncedTick === tick) continue;
      syncVideoClip(clip, lt, S.playing && !S.scrubbing && !S.localeLoading);
    }
  }

  function resolveDefaultSandboxReturn() {
    const last = V.scenes[V.scenes.length - 1];
    if (!last) return Math.max(0, V.duration - 0.5);
    if (typeof last.sandboxReturnOffset === 'number') return last.start + last.sandboxReturnOffset;
    const lastCue = last.cues && last.cues.length ? last.cues[last.cues.length - 1] : null;
    return lastCue ? Math.min(V.duration - 0.05, last.start + lastCue.start + 2.5) : Math.max(0, V.duration - 0.5);
  }

  function setSandboxActiveDom(on, hint, backLabel) {
    sandboxState.active = on;
    document.body.classList.toggle('sandbox-mode', on);
    document.body.classList.toggle('egg-mode', on);
    if (!sandboxState.el) return;
    sandboxState.el.classList.toggle('on', on);
    if (on && hint && sandboxState.txtEl) sandboxState.txtEl.textContent = hint;
    if (on && backLabel && sandboxState.backEl) sandboxState.backEl.textContent = backLabel;
  }

  function exitSandbox(seekBack = true) {
    const ret = sandboxState.returnTime;
    setSandboxActiveDom(false);
    if (seekBack && ret != null) { seek(ret); pause(); }
  }

  function enterSandbox(opts = {}) {
    const target = Number(opts.targetTime);
    if (!Number.isFinite(target)) return;
    if (opts.sfx !== false && V.sfx) V.sfx(opts.sfx || 'pop', 0.45);
    const prefix = opts.prefix === undefined ? uiText('sandboxPrefix') : opts.prefix;
    const label = opts.hint ? prefix + opts.hint : uiText('sandboxActive');
    const last = V.scenes[V.scenes.length - 1];
    sandboxState.autoExitOnLast = !last || target < last.start;
    sandboxState.returnTime = Number.isFinite(opts.returnTime) ? opts.returnTime : resolveDefaultSandboxReturn();
    sandboxState.entering = true;
    setSandboxActiveDom(true, label, opts.backLabel || uiText('sandboxBack'));
    seek(target);
    pause();
    sandboxState.entering = false;
  }

  function tryEgg(targetTime, hint, opts) {
    enterSandbox(Object.assign({}, opts || {}, { targetTime, hint }));
  }

  function replay() {
    S.ambientOffset = 0; S.idleSec = 0;
    exitSandbox(false);
    V.resetCheckpoints();
    seek(0); play();
  }

  function isInteractiveHold() {
    if (sandboxState.active) return true;
    if (!S.ended || !S.current) return false;
    const cfg = V._cfgSnapshot();
    return Boolean(S.current.live || S.current.interactiveEnd || cfg.interactiveEnd);
  }

  function shouldContinueSceneAtEnd(sc, idle) {
    if (!S.ended || idle <= 0 || !sc.live || sc.freezeTimelineAtEnd) return false;
    return sc === V.scenes[V.scenes.length - 1];
  }

  function syncSceneCtxAndEndState(sc, idle) {
    S.ended = !S.playing && S.now >= V.duration - 0.01;
    document.body.classList.toggle('is-ended', S.ended);
    if (sandboxState.active && !sandboxState.entering && sandboxState.autoExitOnLast && sc === V.scenes[V.scenes.length - 1]) setSandboxActiveDom(false);
    if (sc !== S.current) enter(sc);
    sc.ctx.clock = rt.clock;
    sc.ctx.alive = rt.clock;
    sc.ctx.sceneClock = rt.clock - sc.start;
    sc.ctx.idle = idle;
    sc.ctx.playing = S.playing && !S.scrubbing && !S.localeLoading;
    sc.ctx.ended = S.ended;
    sc.ctx.pointer = ptr;
    sc.ctx.frame = V.getFrameState();
  }

  function runSceneUpdate(sc, lt, idle) {
    rt.renderTick = (rt.renderTick || 0) + 1;
    rt.isPlaying = S.playing && !S.scrubbing && !S.localeLoading;
    rt.inSceneUpdate = true;
    try { sc.update(shouldContinueSceneAtEnd(sc, idle) ? lt + idle : lt, sc.ctx); }
    finally { rt.inSceneUpdate = false; }
  }

  function publishFrame(sc, clock, idle, precise) {
    S.ended = !S.playing && S.now >= V.duration - 0.01;
    rt.frameRuntime.begin(sc, V.scenes.indexOf(sc), S.now, clock, idle, {
      playing: S.playing && !S.scrubbing && !S.localeLoading, ended: S.ended, buffering: S.buffering,
      subsEnabled: S.showSubs, isRecord: RECORD, precise,
    });
  }

  function syncPlaybackFrame() {
    const previous = V.getFrameState(), active = S.playing && !S.scrubbing && !S.localeLoading;
    if (!S.current || !previous || (previous.playing === active && previous.ended === S.ended)) return;
    publishFrame(S.current, previous.clock, S.idleSec, true);
    syncSceneCtxAndEndState(S.current, S.idleSec);
    rt.isPlaying = active;
    if (!RECORD) rt.frameRuntime.preview(V.getFrameState());
  }

  function completeFrameUI() {
    if (RECORD) return;
    fn.updateUI();
    rt.frameRuntime.preview(V.getFrameState());
  }

  function render(t, nextIdle, precise = true) {
    if (!V.scenes.length || !Number.isFinite(t)) return;
    const idle = RECORD ? 0 : (nextIdle === undefined ? S.idleSec : nextIdle);
    S.idleSec = idle;
    const prevT = S.prevRenderNow;
    S.now = clamp(t, 0, V.duration - 0.001);
    const clock = RECORD ? S.now : S.now + S.ambientOffset;
    S.prevRenderNow = S.now;
    rt.now = S.now; rt.clock = clock;
    if (RECORD || V.pptMode) rt.checkpointsRuntime.syncRecordCheckpoints(S.now);
    const sc = sceneAt(S.now);
    publishFrame(sc, clock, idle, precise);
    syncSceneCtxAndEndState(sc, idle);
    const lt = S.now - sc.start, idx = V.scenes.indexOf(sc);

    runTransition();
    if (V.gl && V.gl.ready) V.gl.render(S.now, clock);
    updateHud();
    S.stage.style.setProperty('--tg', ((clock % 6) / 6) * 150);
    S.stage.style.setProperty('--anim-t', (-clock).toFixed(3) + 's');
    document.body.classList.toggle('started', S.now > 0.05);
    const videoCue = V.pptMode ? null : rt.subtitlesRuntime.prepareVideoCue(sc, lt);
    runSceneUpdate(sc, lt, idle);
    syncSceneVideoClips(lt);
    S.activeCueIdx = rt.subtitlesRuntime.updateSubs(sc, idx, lt, S.now, clock, S.showSubs, videoCue);
    rt.layersRuntime.updateLayers(sc, idx, lt, S.now, S.activeCueIdx >= 0);
    if (!RECORD && !V.pptMode) rt.checkpointsRuntime.checkSceneCheckpoints(sc, idx, prevT, S.now, { isRecord: false, playing: S.playing, scrubbing: S.scrubbing, pause, play });
    const aState = S.audioRt ? S.audioRt.getState(S.now) : { hasAudio: false, muted: false, voiceOn: true, volume: 1 };
    V.emit('onRender', {
      frame: V.getFrameState(), now: S.now, clock, alive: clock, idle, ended: S.ended, prevT, lt,
      scene: sc, sceneIndex: idx, activeCueIdx: S.activeCueIdx, playing: S.playing, scrubbing: S.scrubbing,
      buffering: S.buffering, sandbox: sandboxState.active, pointer: ptr, hasAudio: aState.hasAudio,
      isRecord: RECORD, muted: aState.muted, voiceOn: aState.voiceOn !== false, volume: aState.volume,
    });
    completeFrameUI();
    changed('playback', 'timeline', 'chapters', 'presentation');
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

  function shouldTickAmbientPause(sc) {
    if (RECORD || (typeof document !== 'undefined' && document.hidden) || !sc) return false;
    if (sc.live) return true;
    const uiCfg = getUiCfg(V._cfgSnapshot());
    return uiCfg.livePause !== false && sc.livePause !== false;
  }

  function setBuffering(value, error = '') {
    document.body.classList.toggle('is-buffering-center', Boolean(value && (error || S.waitingAssets)));
    if (S.buffering === value && S.bufferingError === error) return;
    S.buffering = value; S.bufferingError = error;
    changed('playback');
    document.body.classList.toggle('is-buffering', value);
    fn.syncBufferingText();
    if (ui.retry) ui.retry.hidden = !error;
  }

  function retryPlaybackAssets() {
    if (!S.bufferingError) return;
    S.audioStallSince = performance.now() - AUDIO_BUFFERING_DELAY_MS;
    S.audioRt?.retry();
    rt.frameRuntime.retryActive().catch(() => {});
    setBuffering(true);
    render(S.now);
  }

  function syncLoadingProgress() {
    if (rt.loading?.isActive?.()) {
      const startup = rt.frameRuntime.startupProgress?.();
      if (startup) rt.loading.setProgress?.(startup.progress, startup.progressLabel);
    }
    const source = rt.frameRuntime.readiness();
    const nextProgress = source.waiting && !S.bufferingError ? (source.progress ?? null) : null;
    const nextLabel = nextProgress !== null ? (source.progressLabel || '') : '';
    if (S.loadingProgress === nextProgress && S.loadingLabel === nextLabel) return;
    S.loadingProgress = nextProgress;
    S.loadingLabel = nextLabel;
    fn.syncBufferingText();
    changed('playback');
  }

  function syncAssetAvailability() {
    const source = rt.frameRuntime.readiness();
    const error = S.audioRt.hasError() ? 'narrationFailed' : (source.failed ? 'visualFailed' : '');
    const next = source.waiting || Boolean(error), previous = S.waitingAssets;
    S.waitingAssets = next;
    if (next || previous) setBuffering(next, error);
    syncLoadingProgress();
    if (next && !previous) S.audioRt.pausePlayback();
    if (!next && previous && S.playing && !S.scrubbing) {
      S.audioRt.seekTracks(S.now);
      S.audioRt.startPlayback();
      S.lastTs = performance.now();
    }
  }

  function renderBufferingFrame(rawDt) {
    if (!shouldTickAmbientPause(S.current)) return;
    S.ambientOffset += rawDt;
    render(S.now, 0, false);
  }

  function advanceAudioClock(ts, rawDt) {
    const mTime = S.audioRt.tickMasterClock();
    S.lastTs = ts;
    if (mTime != null) {
      S.audioStallSince = 0; setBuffering(false);
      if (S.loopScene && S.current && S.now <= S.current.start + S.current.duration - 0.03 && mTime >= S.current.start + S.current.duration - 0.03) {
        seek(S.current.start + 0.02); return;
      }
      if (mTime >= V.duration - 0.01) { render(V.duration - 0.001, 0); pause(); V.emit('onEnded', { duration: V.duration, scene: S.current }); }
      else render(mTime, 0, false);
      return;
    }
    const audioWaiting = S.audioRt.canUseMasterClock();
    if (!audioWaiting) S.audioStallSince = 0;
    else if (!S.audioStallSince) S.audioStallSince = ts;
    setBuffering(audioWaiting && ts - S.audioStallSince >= AUDIO_BUFFERING_DELAY_MS);
    renderBufferingFrame(rawDt);
  }

  function advanceWallClock(ts) {
    S.audioStallSince = 0; setBuffering(false);
    const dt = Math.min(0.1, (ts - S.lastTs) / 1000) * S.playbackRate;
    S.lastTs = ts;
    if (S.loopScene && S.current && S.now <= S.current.start + S.current.duration - 0.03 && S.now + dt >= S.current.start + S.current.duration - 0.03) {
      seek(S.current.start + 0.02); return;
    }
    if (S.audioRt) S.audioRt.syncWithWallClock(S.now);
    if (S.now + dt >= V.duration - 0.002) { render(V.duration - 0.001, 0); pause(); V.emit('onEnded', { duration: V.duration, scene: S.current }); }
    else render(S.now + dt, 0, false);
  }

  function frame(ts) {
    const rawDt = S.lastFrameTs > 0 ? clamp((ts - S.lastFrameTs) / 1000, 0, 0.1) : 0;
    S.lastFrameTs = ts;
    if (rt.frameRuntime.isHeld()) { S.lastTs = ts; requestAnimationFrame(frame); return; }
    stepPointerSmoothing(rawDt);
    syncAssetAvailability();
    if (S.localeLoading) S.lastTs = ts;
    else if (V.pptMode && S.pptRt) { if (shouldTickAmbientPause(S.current)) { S.ambientOffset += rawDt; S.idleSec += rawDt; render(S.now, S.idleSec, false); } }
    else if (S.scrubbing) { S.lastTs = ts; renderBufferingFrame(rawDt); }
    else if (S.playing) {
      if (S.waitingAssets) { S.lastTs = ts; renderBufferingFrame(rawDt); }
      else if (S.audioRt && S.audioRt.canUseMasterClock()) advanceAudioClock(ts, rawDt);
      else advanceWallClock(ts);
    } else if (shouldTickAmbientPause(S.current)) { S.ambientOffset += rawDt; S.idleSec += rawDt; render(S.now, S.idleSec, false); }
    requestAnimationFrame(frame);
  }

  function play() {
    if (rt.loading?.isActive?.()) return;
    if (S.now >= V.duration - 0.01) { S.ambientOffset = 0; S.idleSec = 0; V.resetCheckpoints(); seek(0); }
    setSandboxActiveDom(false);
    S.ended = false; S.idleSec = 0;
    document.body.classList.remove('is-ended');
    rt.checkpointsRuntime.closeCheckpointOverlay();
    fn.setOpenMenu(ui.bar, '');
    S.playing = true; S.audioStallSince = 0; setBuffering(false);
    S.lastTs = performance.now();
    syncAssetAvailability();
    if (S.audioRt && !S.waitingAssets && !S.scrubbing) S.audioRt.startPlayback();
    document.body.classList.add('playing');
    syncPlaybackFrame();
    changed('playback');
    V.emit('onPlay', { now: S.now, playing: true });
    if (!RECORD) { fn.scheduleUiHide(getUiCfg(V._cfgSnapshot()).idleHideDelay); fn.updateUI(); }
  }

  function pause() {
    S.playing = false; S.audioStallSince = 0; setBuffering(false); S.idleSec = 0;
    S.ended = S.now >= V.duration - 0.01;
    document.body.classList.remove('playing');
    document.body.classList.toggle('is-ended', S.ended);
    if (S.audioRt) S.audioRt.pausePlayback();
    for (const clip of rt.videoClips) if (clip.pause) clip.pause();
    syncPlaybackFrame();
    changed('playback');
    V.emit('onPause', { now: S.now, ended: S.ended, playing: false });
    if (!RECORD) { if (S.pointerInPlayer) fn.flashUi(getUiCfg(V._cfgSnapshot()).idleHideDelay); fn.updateUI(); }
  }

  function setRate(rate) {
    S.playbackRate = clamp(Number(rate) || 1, 0.25, 4);
    rt.playbackRate = S.playbackRate;
    if (S.audioRt) S.audioRt.setRate(S.playbackRate);
    fn.syncRateBtnUI(); fn.syncRateMenuSelection();
    changed('speed'); V.emit('onRateChange', S.playbackRate);
  }

  function setSubs(nextOn) {
    S.showSubs = Boolean(nextOn);
    document.body.classList.toggle('nosubs', !S.showSubs);
    fn.syncSubsBtnUI(); render(S.now);
    changed('subtitles'); V.emit('onSubsChange', S.showSubs);
  }

  function seek(t, force = false) {
    if (!Number.isFinite(t)) return;
    if (V.pptMode && S.pptRt && !S.pptRt.isInternalRender()) { S.pptRt.seekToNearestPage(t); return; }
    const target = clamp(t, 0, V.duration - 0.001), ts = performance.now();
    if (!force && Math.abs(target - S.lastSeekTarget) < 0.015 && Math.abs(target - S.now) < 0.015 && ts - S.lastSeekAt < 250) return;
    S.lastTs = ts; S.idleSec = 0; S.audioStallSince = 0;
    if (!S.waitingAssets && !S.bufferingError) setBuffering(false);
    S.lastSeekTarget = target; S.lastSeekAt = ts;
    rt.checkpointsRuntime?.onSeek?.(target);
    V.emit('onBeforeSeek', target);
    render(target, 0);
    V.emit('onSeek', target);
    if (S.audioRt) S.audioRt.seekTracks(S.now);
  }

  function requireTime(t) {
    if (!Number.isFinite(t)) throw new TypeError('Expected a finite time in seconds');
    return t;
  }

  function beginScrub(t) {
    requireTime(t);
    if (S.scrubbing || V.pptMode || RECORD || S.localeLoading) throw new DOMException('Cannot begin scrub', 'InvalidStateError');
    S.scrubbing = true; S.lastScrubSeek = performance.now();
    S.audioRt.pausePlayback();
    document.body.classList.add('scrubbing');
    seek(t); changed('playback', 'timeline');
    return ++S.scrubId;
  }

  function previewScrub(t, gesture = S.scrubId) {
    requireTime(t);
    if (!S.scrubbing || gesture !== S.scrubId) return;
    const ts = performance.now();
    if (ts - S.lastScrubSeek > 120) { S.lastScrubSeek = ts; seek(t); }
    else render(t);
  }

  function endScrub(t = S.now, gesture = S.scrubId) {
    requireTime(t);
    if (!S.scrubbing || gesture !== S.scrubId) return;
    S.scrubbing = false;
    document.body.classList.remove('scrubbing');
    seek(t, true);
    syncAssetAvailability();
    if (S.playing && !S.waitingAssets) S.audioRt.startPlayback();
    changed('playback', 'timeline');
  }

  Object.assign(fn, {
    render, syncPlaybackFrame, seek, play, pause, replay, setRate, setSubs,
    requireTime, beginScrub, previewScrub, endScrub, retryPlaybackAssets,
    isInteractiveHold, enterSandbox, exitSandbox, tryEgg,
  });

  function resolveInitialTime(uiCfg) {
    try {
      const raw = sessionStorage.getItem('__video_hmr_t');
      if (raw != null) { sessionStorage.removeItem('__video_hmr_t'); const v = parseFloat(raw); return { t: Number.isFinite(v) ? v : 0, resumed: false }; }
    } catch {}
    if (params.has('t')) return { t: parseFloat(params.get('t')) || 0, resumed: false };
    if (params.has('scene')) {
      const sIdx = clamp(+params.get('scene') || 0, 0, Math.max(0, V.scenes.length - 1));
      return { t: V.scenes[sIdx] ? V.scenes[sIdx].start + 0.01 : 0, resumed: false };
    }
    const savedT = rt.prefsRuntime ? rt.prefsRuntime.resolveSavedResumeTime(params, uiCfg, V.duration) : 0;
    return { t: savedT, resumed: savedT > 0 };
  }

  function applySavedPrefs(saved) {
    if (!saved) return;
    if (typeof saved.subs === 'boolean' && !params.has('nosubs')) {
      S.showSubs = saved.subs;
      document.body.classList.toggle('nosubs', !S.showSubs);
    }
    rt.subtitlesRuntime.setAppearance({ size: saved.subSize, align: saved.subAlign });
    if (typeof saved.rate === 'number' && Number.isFinite(saved.rate)) {
      S.playbackRate = clamp(saved.rate, 0.25, 4);
      rt.playbackRate = S.playbackRate;
    }
  }

  function beginPlaybackLoop(cfg) {
    requestAnimationFrame(frame);
    if (!V.pptMode && params.has('autoplay')) play();
    fn.exposeBridge(cfg);
    S.playerReady = true;
    changed('playback');
    resolveReady(V.player);
  }

  async function revealPreparedPlayer(cfg) {
    const initialFrame = V.getFrameState();
    const audioWait = new AbortController();
    const audioTimeout = setTimeout(() => audioWait.abort(new Error('Startup audio preparation timed out')), 30000);
    try {
      await Promise.all([
        rt.frameRuntime.prepareStartup(),
        rt.frameRuntime.prepare(initialFrame).then(() => assetsApi.waitFrameAssets(initialFrame, true)),
        S.audioRt.waitForStartup(audioWait.signal),
      ]);
    } finally { clearTimeout(audioTimeout); audioWait.abort(); }
    await rt.loading.waitForPaint();
    syncAssetAvailability();
    rt.loading.finish();
    beginPlaybackLoop(cfg);
  }

  function wireRuntimeInterfaces(cfg, uiCfg, savedPrefs) {
    S.audioRt = rt.factories.createAudioRuntime({
      params, isRecord: RECORD,
      isPlaying: () => S.playing && !S.scrubbing && !S.localeLoading && !S.waitingAssets,
      getNow: () => S.now, getCurrentScene: () => S.current,
      markSeekApplied: target => { S.lastSeekTarget = target; S.lastSeekAt = performance.now(); },
      onSoundUI: fn.syncSoundMenuUI, onAudioBlocked: () => fn.flashOsd(uiText('osdBlocked'), 1800),
      onEnded: () => { render(V.duration - 0.001, 0); pause(); V.emit('onEnded', { duration: V.duration, scene: S.current }); },
      onVisibilitySync: t => render(t, 0), onBgmUnavailable: fn.syncSoundMenuUI,
    });
    if (V.pptMode) { S.showSubs = params.has('subs'); document.body.classList.toggle('nosubs', !S.showSubs); }
    else { applySavedPrefs(savedPrefs); document.body.classList.toggle('nosubs', !S.showSubs); S.audioRt.setRate(S.playbackRate); S.audioRt.initTracks(cfg, uiCfg, savedPrefs); }

    V.seekTo = t => render(t, 0);
    V.seekToAsync = async t => {
      if (!Number.isFinite(t)) throw new TypeError('seek time must be finite');
      render(t, 0);
      const snapshot = V.getFrameState(), release = rt.frameRuntime.hold(snapshot);
      try {
        await Promise.all([assetsApi.waitFrameAssets(snapshot), rt.frameRuntime.prepare(snapshot)]);
        if (snapshot !== V.getFrameState()) throw new DOMException('Frame superseded', 'AbortError');
        return snapshot;
      } finally { release(); }
    };
    V.invalidate = () => { if (!RECORD && V.scenes.length) render(S.now, S.idleSec, false); };
    V.setSubs = setSubs; V.setLang = fn.setLang;
    V.setVolume = v => S.audioRt.setVolume(v); V.getVolume = () => S.audioRt.getState(S.now).volume;
    V.setBgm = on => S.audioRt.setBgm(on); V.setVoice = on => S.audioRt.setVoice(on); V.setMuted = on => S.audioRt.setMuted(on);
    V.enterSandbox = enterSandbox; V.exitSandbox = exitSandbox; V.tryEgg = tryEgg; V.replay = replay;
    rt.playerCtl = {
      play, pause, replay, seek, invalidate: V.invalidate, setRate, setSubs, setLang: fn.setLang,
      setVolume: V.setVolume, getVolume: V.getVolume, setBgm: V.setBgm, setVoice: V.setVoice, setMuted: V.setMuted,
      enterSandbox, exitSandbox, tryEgg, fmtTime, updateUI: fn.updateUI, flashUi: fn.flashUi, flashOsd: fn.flashOsd,
      setOpenMenu: m => fn.setOpenMenu(ui.bar, m), getRate: () => S.playbackRate,
      toggleLoopScene: () => (S.loopScene = !S.loopScene), isDev: DEV, externalControls: S.externalControls, isRecord: RECORD,
    };
  }

  function mountStartChrome(cfg, uiCfg) {
    if (RECORD) { document.body.classList.add('record'); return; }
    if (S.externalControls) {
      if (S.pptRt) S.pptRt.init(null);
      else if (fn.stageInput('shortcuts')) fn.bindKeyboard(null);
    } else if (S.pptRt) fn.buildPptUI(cfg, uiCfg);
    else fn.buildUI(uiCfg);
    fn.bindInteractiveStage(uiCfg);
  }

  function startInitialRender(uiCfg) {
    if (V.pptMode && S.pptRt) {
      S.pptRt.rebuildPages(); fn.refreshCatalog();
      S.pptRt.goToPage(S.pptRt.resolveInitialPageIndex(), { instant: true, force: true });
      return;
    }
    const initPos = resolveInitialTime(uiCfg);
    if (initPos.t > 0) {
      seek(initPos.t);
      if (initPos.resumed) fn.flashOsd(uiText('osdResumed', { time: fmtTime(initPos.t) }), 1200);
    } else render(0, 0);
  }

  V.start = function () {
    if (V.captureVoice && V.voice) V.captureVoice(V.voice);
    if (V.syncDocLangAttrs) V.syncDocLangAttrs();
    V.mountStage();
    const cfg = V.getCfg(), uiCfg = getUiCfg(cfg);
    if (cfg.title) document.title = cfg.title;
    S.stage = document.getElementById('stage');
    rt.subtitlesRuntime.bindSubElements(document.getElementById('subs'));
    V.layout();
    fn.mountHudTicks(uiCfg);
    rt.layersRuntime.mountLayers(S.stage, document.getElementById('subs'));
    wireRuntimeInterfaces(cfg, uiCfg, rt.prefsRuntime ? rt.prefsRuntime.readSaved(uiCfg) : null);
    fn.exposePlayer();
    mountStartChrome(cfg, uiCfg);
    if (!S.unsubFrameProgress && rt.frameRuntime.onProgress) {
      S.unsubFrameProgress = rt.frameRuntime.onProgress(syncLoadingProgress);
    }
    if (rt.loading) { rt.loading.lock(document.getElementById('viewport')); rt.loading.lock(ui.bar); }
    V.emit('onStart', rt.playerCtl);

    fn.fit(); addEventListener('resize', fn.fit);
    S.lastFrameTs = performance.now(); S.ambientOffset = 0; S.idleSec = 0;
    startInitialRender(uiCfg);
    if (rt.loading) return revealPreparedPlayer(cfg);
    beginPlaybackLoop(cfg);
  };

  V.boot = async function () {
    try {
      await fn.ensureDynamicBootAssets();
      if (rt.loading && !V.scenes.length) throw new Error('No scenes to play');
      if (rt.loading?.waitForPaint) await rt.loading.waitForPaint();
      V.mountStage();
      const glEl = document.getElementById('gl');
      if (V.gl && glEl) {
        glEl.classList.remove('is-off');
        try {
          await V.gl.init(glEl, V.getCfg());
          if (V.gl.ready === undefined) V.gl.ready = true;
        } catch { V.gl.ready = false; glEl.classList.add('is-off'); }
      }
      await V.start();
    } catch (error) {
      rt.loading?.fail();
      rejectReady(error);
      throw error;
    }
  };
})(globalThis.V = globalThis.V || {});
