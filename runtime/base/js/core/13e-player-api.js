/* core/13e-player-api.js · 北向 V.player 能力暴露、__video 调试桥接与目录快照 */
(function (V) {
  V._rt.factories.createPlayerApi = function (ctx) {
    const { S, fn, ui, ptr, sandboxState, RECORD, uiText, changed } = ctx;
    const { clamp } = V.u;
    const rt = V._rt;
    const getUiCfg = rt.ui.getUiCfg;

    function navigationPresentationUrl(mode) {
      if (!S.catalog.ppt || RECORD || !['ppt', 'interactive'].includes(mode)) throw new RangeError('Unavailable mode: ' + mode);
      const url = new URL(location.href);
      for (const key of ['t', 'page', 'autoplay', '_hmr']) url.searchParams.delete(key);
      if (mode === 'ppt') url.searchParams.set('ppt', '1');
      else url.searchParams.delete('ppt');
      const index = S.pptRt ? S.catalog.pages[S.pptRt.getPageNo() - 1]?.sceneIndex : V.scenes.indexOf(S.current);
      if (index > 0) url.searchParams.set('scene', String(index));
      else url.searchParams.delete('scene');
      if (rt.langOverridden) {
        const lang = V.getActiveLang();
        if (lang && V.isSecondaryLocale(lang)) url.searchParams.set('lang', lang);
        else url.searchParams.delete('lang');
      }
      return url;
    }

    // 对外分享的模式链接必须剥离沙箱启动 hash，内部 setMode 跳转仍保留以支持同 iframe 重连。
    function presentationUrl(mode) {
      const url = navigationPresentationUrl(mode);
      return (rt.embedding?.stripUrl(url) || url).href;
    }

    function controlLabel(control) {
      const fallback = control.title || control.label || control.id || '';
      return control.labelKey ? V.t(control.labelKey, fallback, null, -1) : fallback;
    }

    function runAction(id) {
      const action = V.controls.find(control => control.id === id && typeof control.run === 'function');
      if (!action) throw new RangeError('Unknown player action: ' + id);
      return action.run(V);
    }

    function localizedActions() {
      return V.controls.filter(c => c.id && typeof c.run === 'function')
        .map(c => ({ id: c.id, label: controlLabel(c) }));
    }

    function homeUrl(href) {
      if (!href) return null;
      const anchor = document.createElement('a');
      anchor.href = href;
      return anchor.href;
    }

    function refreshCatalog() {
      const cfg = V.getCfg(), uiCfg = getUiCfg(cfg);
      const lang = V.getActiveLang() || V.getBaseLang() || 'zh-CN';
      const locales = V.getAvailableLocales();
      const pages = S.pptRt?.getPages() || [];
      const firstPages = new Map();
      for (const page of pages) {
        const k = page.chapterIndex != null ? page.chapterIndex : page.sceneIndex;
        if (!firstPages.has(k)) firstPages.set(k, page.pageNo);
      }
      const chaps = fn.chaptersList();
      S.catalog = rt.factories.freezePlayerData({
        lang, dir: V.isRtlLang(lang) ? 'rtl' : 'ltr', strings: V.getUiStrings(),
        locales: locales.length ? locales : [{ code: lang, label: lang }],
        chapters: chaps.map((ch, index) => ({ id: ch.id || null, index, sceneIndex: ch.sceneIndex,
          title: ch.title || uiText('sceneFallbackTitle', { n: index + 1 }), start: ch.start,
          duration: ch.duration, lt: ch.lt || 0, page: firstPages.get(index) || null })),
        pages, rates: [...uiCfg.rates], showRate: uiCfg.rate, marks: uiCfg.chapterMarks,
        actions: localizedActions(), ppt: Boolean(cfg.ppt), webFull: uiCfg.webFull,
        homeUrl: homeUrl(cfg.homeUrl), homeLabel: cfg.homeLabel || uiText('home'),
      });
      S.downloads.discover(cfg);
      if (S.capabilities) changed(...Object.keys(S.capabilities.capabilities));
    }

    function navigateChapter(direction) {
      if (S.pptRt) S.pptRt.jumpSceneDelta(direction);
      else fn.jumpChapterDelta(direction);
    }

    function selectChapter(key) {
      const chapter = typeof key === 'string' ? S.catalog.chapters.find(c => c.id === key) : S.catalog.chapters[key];
      if (!chapter || (V.pptMode && !chapter.page)) throw new RangeError('Unavailable chapter: ' + key);
      if (V.pptMode) { S.pptRt.goToPage(chapter.page - 1); return; }
      // 单幕多章（一镜到底）按章节点直接定位；传统分幕沿用 goToScene 入幕 0.02 秒逻辑。
      if (chapter.lt > 0 || S.catalog.chapters.length > V.scenes.length) {
        const target = clamp(chapter.start + 0.02, 0, Math.max(0, V.duration - 0.001));
        if (RECORD) fn.render(target, 0);
        else fn.seek(target, true);
        return;
      }
      goToScene(chapter.sceneIndex ?? chapter.index, { offset: 0.02 });
    }

    function setSubtitleAppearance(patch) {
      const { size, align } = patch;
      if (size !== undefined && !['small', 'medium', 'large'].includes(size)) throw new RangeError('Invalid subtitle size');
      if (align !== undefined && !['left', 'center'].includes(align)) throw new RangeError('Invalid subtitle alignment');
      rt.subtitlesRuntime.setAppearance({ size, align });
      const value = rt.subtitlesRuntime.getAppearance();
      rt.prefsRuntime.writeSaved(getUiCfg(V.getCfg()), { subSize: value.size, subAlign: value.align });
      if (ui.subsMenu) fn.buildSubsMenuSelection(value);
      fn.render(S.now);
      changed('subtitles');
    }

    function playerState() {
      return Object.freeze({
        now: S.now, playing: S.playing && !S.scrubbing && !S.localeLoading,
        ended: S.ended, sceneIndex: V.scenes.indexOf(S.current), mode: V.environment.mode,
        sandbox: sandboxState.active, rate: S.playbackRate, buffering: S.buffering,
        error: S.bufferingError ? uiText(S.bufferingError) : null,
        page: S.pptRt ? S.pptRt.getPageNo() : 0, totalPages: S.pptRt ? S.pptRt.getTotalPages() : 0,
      });
    }

    function goToScene(index, options = {}) {
      const sceneIndex = typeof index === 'string' ? V.scenes.findIndex(sc => sc.id === index) : index;
      const scene = V.scenes[sceneIndex];
      if (!Number.isInteger(sceneIndex) || !scene) throw new RangeError(`Unknown scene: ${index}`);
      const offset = options.offset === undefined ? 0.05 : Number(options.offset);
      if (!Number.isFinite(offset)) throw new TypeError('Scene offset must be finite');
      const target = scene.start + clamp(offset, 0, Math.max(0, scene.duration - 0.001));
      if (options.sandbox && !V.pptMode && !RECORD) fn.tryEgg(target, options.hint || scene.title);
      else if (RECORD) fn.render(target, 0);
      else fn.seek(target, true);
      return playerState();
    }

    function readAudio() {
      const st = S.audioRt.getState(S.now);
      return {
        available: !RECORD && !V.pptMode, volume: st.volume, muted: st.muted,
        hasVoice: st.hasAudio, hasBgm: st.hasBgm, blocked: st.audioBlocked,
        voiceEnabled: st.rawVoiceOn, bgmEnabled: st.rawBgmOn, muteSelected: st.rawMuted,
        voiceAudible: st.hasAudio && st.voiceOn, bgmAudible: st.bgmOn,
      };
    }

    function readPlayback() {
      return {
        available: !RECORD && !V.pptMode, ready: S.playerReady, playRequested: S.playing,
        advancing: S.playing && !S.scrubbing && !S.localeLoading && !S.buffering,
        ended: S.ended, buffering: S.buffering,
        loadingProgress: S.loadingProgress, loadingLabel: S.loadingLabel || null,
        errorCode: S.bufferingError || null, error: S.bufferingError ? uiText(S.bufferingError) : null,
        canRetry: Boolean(S.bufferingError), sandbox: sandboxState.active,
      };
    }

    function setInsets({ reservedBottom: reserved = 0, overlayBottom: overlay = 0 }) {
      if (!S.externalControls) throw new DOMException('Host layout requires external controls', 'InvalidStateError');
      if (![reserved, overlay].every(n => Number.isFinite(n) && n >= 0)) throw new RangeError('Invalid bottom inset');
      S.reservedBottom = reserved;
      S.overlayBottom = overlay;
      fn.fit();
      changed('display');
    }

    function switchPresentation(mode) {
      const url = navigationPresentationUrl(mode).href;
      if (mode === V.environment.mode) return;
      if (!V.pptMode) fn.pause();
      location.href = url;
    }

    function setHostLanguage(code) {
      if (typeof code !== 'string') throw new TypeError('Expected a locale code');
      const entry = S.catalog.locales.find(item => item.code.toLowerCase() === code.toLowerCase());
      if (!entry && V.config.locales !== true) throw new RangeError('Unknown locale: ' + code);
      // 动态语种会拼入课程资源路径，只允许由语言子标签构成的标识。
      if (!/^[a-z\d]+(?:[-_][a-z\d]+)*$/i.test(code)) throw new RangeError('Invalid locale code');
      return fn.setLang(entry?.code || code).then(lang => lang || V.getBaseLang() || 'zh-CN');
    }

    function appendSceneSubtitleCues(scene, sceneIndex, out) {
      // 与 10-subtitles.js 保持单一真相源：存在精细断句 subCues 时优先导出，否则回退到整句 cues。
      const list = Array.isArray(scene.subCues) && scene.subCues.length ? scene.subCues : (scene.cues || []);
      const baseStart = Number(scene.start) || 0;
      for (let i = 0; i < list.length; i++) {
        const cue = list[i];
        if (!cue || !cue.text) continue;
        out.push({
          sceneIndex,
          cueIndex: i,
          start: baseStart + (Number(cue.start) || 0),
          end: baseStart + (Number(cue.end) || 0),
          text: String(cue.text),
          speaker: cue.speaker || null,
        });
      }
    }

    function readSubtitleCues() {
      const out = [];
      for (let i = 0; i < V.scenes.length; i++) {
        appendSceneSubtitleCues(V.scenes[i], i, out);
      }
      return out;
    }

    function capabilityDefinitions() {
      return {
        runtime: {
          read: () => ({
            engineVersion: typeof V.VERSION === 'string' ? V.VERSION : null,
            protocol: 'html-video-player-v1',
            protocolVersion: 1,
            mode: rt.embedding?.mode || 'standard',
          }),
          commands: {},
        },
        playback: { read: readPlayback, commands: {
          play: () => V.player.play(), pause: () => V.player.pause(), replay: () => V.player.replay(),
          retry: fn.retryPlaybackAssets,
        } },
        timeline: { read: () => ({ now: S.now, duration: V.duration, scrubbing: S.scrubbing, canScrub: !RECORD && !V.pptMode && !S.localeLoading }),
          commands: { seek: t => V.player.seek(fn.requireTime(t)), beginScrub: fn.beginScrub, previewScrub: fn.previewScrub, endScrub: fn.endScrub } },
        chapters: { read: () => ({ items: S.catalog.chapters, current: fn.activeChapterAt(S.now)?.index ?? V.scenes.indexOf(S.current), showMarks: S.catalog.marks }),
          commands: { select: selectChapter, next: () => navigateChapter(1), previous: () => navigateChapter(-1),
            search: query => V.search(query), openResult: t => fn.seek(fn.requireTime(t) + 0.02, true) } },
        speed: { read: () => ({ available: S.catalog.showRate && !V.pptMode && !RECORD, rate: S.playbackRate, rates: S.catalog.rates }),
          commands: { setRate: fn.setRate } },
        audio: { read: readAudio, commands: { setVolume: V.setVolume, setMuted: V.setMuted,
          setVoiceEnabled: V.setVoice, setBgmEnabled: V.setBgm, toggleVoice: S.audioRt.toggleVoiceFromMenu,
          toggleBgm: S.audioRt.toggleBgmFromMenu, unlock: S.audioRt.unlockBlockedAudio } },
        subtitles: { read: () => ({ visible: S.showSubs, appearanceAvailable: !V.pptMode, ...rt.subtitlesRuntime.getAppearance() }),
          commands: { setVisible: fn.setSubs, setAppearance: setSubtitleAppearance, getCues: readSubtitleCues } },
        locale: { read: () => ({ code: S.catalog.lang, dir: S.catalog.dir, pending: S.pendingLang, options: S.catalog.locales, strings: S.catalog.strings }),
          commands: { setLanguage: setHostLanguage } },
        presentation: { read: () => ({ mode: V.environment.mode, canSwitch: S.catalog.ppt && !RECORD, pages: S.catalog.pages,
          page: S.pptRt?.getPageNo() || 0 }), commands: { setMode: switchPresentation, getModeLink: presentationUrl, goToPage: p => V.player.goToPage(p),
            next: () => V.player.nextPage(), previous: () => V.player.prevPage() } },
        display: { read: () => ({ external: S.externalControls, reservedBottom: S.reservedBottom, overlayBottom: S.overlayBottom, webFullscreen: S.webFull,
          canWebFullscreen: S.catalog.webFull, fullscreen: fn.isOsFull(), canFullscreen: Boolean(document.fullscreenEnabled || document.webkitFullscreenEnabled) }),
          commands: { setInsets, setFullscreen: fn.setFullscreen, setWebFullscreen: fn.setWebFull } },
        navigation: { read: () => ({ homeUrl: S.catalog.homeUrl, homeLabel: S.catalog.homeLabel }),
          commands: { getDeepLink: t => V.getDeepLink(t) } },
        downloads: { read: S.downloads.read, commands: { start: S.downloads.start, cancel: S.downloads.cancel } },
        actions: { read: () => ({ items: S.catalog.actions }), commands: { run: runAction } },
      };
    }

    function resolveBaseAssetUrl(rel) {
      const tag = document.querySelector('script[src*="base/js/engine.js"]');
      if (tag && tag.src) return new URL(rel, tag.src).toString();
      return `./base/js/${rel}`;
    }

    async function ensureOfflinePackLib() {
      if (globalThis.HtmlVideoOfflinePack) return globalThis.HtmlVideoOfflinePack;
      await fn.loadOptionalScript(resolveBaseAssetUrl('offline-pack.js'));
      if (!globalThis.HtmlVideoOfflinePack) throw new Error('Failed loading offline-pack runtime');
      return globalThis.HtmlVideoOfflinePack;
    }

    function exposePlayer() {
      S.downloads = rt.factories.createPlayerDownloads(ensureOfflinePackLib, () => changed('downloads'));
      refreshCatalog();
      S.capabilities = rt.factories.createPlayerCapabilities(capabilityDefinitions());
      V.player = Object.freeze({
        ...S.capabilities.capabilities,
        play: () => { if (!V.pptMode) fn.play(); return playerState(); },
        pause: () => { fn.pause(); return playerState(); },
        replay: () => { if (S.pptRt) S.pptRt.goToPage(0); else fn.replay(); return playerState(); },
        getState: playerState,
        seek: t => { if (RECORD) fn.render(t, 0); else fn.seek(t, true); return playerState(); },
        goToScene, tryAt: fn.tryEgg, exitSandbox: fn.exitSandbox,
        getPptPages: () => S.pptRt?.getPages() || [],
        goToPage(page, options) {
          if (!S.pptRt) throw new Error('PPT mode is not active');
          if (!Number.isInteger(page) || page < 1 || page > S.pptRt.getTotalPages()) throw new RangeError('Unknown PPT page');
          S.pptRt.goToPage(page - 1, options);
          return playerState();
        },
        nextPage: () => S.pptRt && S.pptRt.stepBy(1),
        prevPage: () => S.pptRt && S.pptRt.stepBy(-1),
      });
    }

    function exposeBridge(cfg) {
      window.__video = {
        get duration() { return V.duration; },
        width: V.stageWidth,
        height: V.stageHeight,
        fps: cfg.fps || 30,
        seek: t => (RECORD ? fn.render(t, 0) : fn.seek(t)),
        seekVisual: t => fn.render(t, 0),
        seekAsync: V.seekToAsync,
        invalidate: () => { if (!RECORD && V.scenes.length) fn.render(S.now, S.idleSec, false); },
        setRate: fn.setRate,
        setSubs: fn.setSubs,
        setLang: fn.setLang,
        getLang: () => V.getActiveLang(),
        pptMode: Boolean(V.pptMode),
        get page() { return S.pptRt ? S.pptRt.getPageNo() : 0; },
        get totalPages() { return S.pptRt ? S.pptRt.getTotalPages() : 0; },
        nextPage: () => (S.pptRt ? S.pptRt.stepBy(1) + 1 : 0),
        prevPage: () => (S.pptRt ? S.pptRt.stepBy(-1) + 1 : 0),
        goToPage: (p, opts) => (S.pptRt ? S.pptRt.goToPage((Number(p) || 1) - 1, opts) + 1 : 0),
        sfx: (k, o) => (V.sfx ? V.sfx(k, o) : false),
        setVolume: v => S.audioRt.setVolume(v),
        getVolume: () => S.audioRt.getState(S.now).volume,
        setBgm: on => S.audioRt.setBgm(on),
        setVoice: on => S.audioRt.setVoice(on),
        setMuted: on => S.audioRt.setMuted(on),
        clearSavedState: V.clearSavedState,
        flashOsd: fn.flashOsd,
        play: fn.play,
        pause: fn.pause,
        replay: fn.replay,
        tryEgg: fn.tryEgg,
        enterSandbox: fn.enterSandbox,
        exitSandbox: fn.exitSandbox,
        search: q => (V.search ? V.search(q) : []),
        openSearch: q => (V.openSearch ? V.openSearch(q) : undefined),
        getDeepLink: t => (V.getDeepLink ? V.getDeepLink(t) : ''),
        resume: V.resume,
        getSyncState: () => {
          const a = S.audioRt.getState(S.now);
          return {
            now: S.now, clock: rt.clock || S.now, alive: rt.clock || S.now, idle: S.idleSec,
            pointer: Object.assign({}, ptr), ended: S.ended, sandbox: sandboxState.active,
            playing: S.playing, playbackRate: S.playbackRate, subsEnabled: S.showSubs,
            sceneIndex: rt.currentSceneIdx || 0, pptMode: Boolean(V.pptMode),
            ...(S.pptRt ? S.pptRt.getState() : {}), lang: V.getActiveLang(),
            audioBlocked: Boolean(a.audioBlocked), volume: a.volume, muted: a.muted,
            hasBgm: a.hasBgm, bgmEnabled: a.bgmOn, voiceEnabled: a.voiceOn,
            audioTime: a.audioTime, drift: a.drift, seeking: a.seeking,
            targetSeekTime: a.targetSeekTime, readyState: a.readyState, audioPaused: a.audioPaused,
          };
        },
        get scenes() { return V.scenes.map(s => ({ title: s.title, start: s.start, duration: s.duration, cues: s.cues })); },
      };
    }

    V.use({
      id: 'builtin-player-catalog',
      onLayout() {
        if (!S.capabilities || S.localeLoading) return;
        S.pptRt?.rebuildPages();
        refreshCatalog();
      },
      onControlsChange() {
        if (!S.capabilities || S.localeLoading) return;
        S.catalog = { ...S.catalog, actions: rt.factories.freezePlayerData(localizedActions()) };
        changed('actions');
      },
    });

    Object.assign(fn, { controlLabel, runAction, refreshCatalog, selectChapter, setSubtitleAppearance, exposePlayer, exposeBridge });
  };
})(globalThis.V = globalThis.V || {});
