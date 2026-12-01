/* core/13b-player-locale.js · 运行时多语种资源按需加载、逻辑进度映射与无损热切换 */
(function (V) {
  V._rt.factories.createPlayerLocale = function (ctx) {
    const { S, fn, ui, sandboxState, RECORD, uiText, changed } = ctx;
    const { clamp } = V.u;
    const rt = V._rt;
    const getUiCfg = rt.ui.getUiCfg;

    function loadOptionalScript(src) {
      return new Promise(resolve => {
        const s = document.createElement('script');
        s.src = src;
        s.onload = () => resolve(true);
        s.onerror = () => { s.remove(); resolve(false); };
        document.head.appendChild(s);
      });
    }

    function clearStaleVoiceIfNeeded() {
      if (V.voice && V.isVoiceLocaleMatch && !V.isVoiceLocaleMatch(V.voice)) {
        V.voice = null;
      }
    }

    function hasLocaleResources(lang) {
      if (!lang || (V.isSecondaryLocale && !V.isSecondaryLocale(lang))) return true;
      if (V.locales && V.locales[lang]) return true;
      if (V.voices && V.voices[lang]) return true;
      return Boolean(V.voice && V.voice.lang === lang);
    }

    function finalizeLocaleFallback(lang, fallbackLang) {
      if (hasLocaleResources(lang)) {
        clearStaleVoiceIfNeeded();
        return true;
      }
      const fb = fallbackLang !== undefined ? fallbackLang : ((V.getBaseLang && V.getBaseLang()) || '');
      rt.langOverridden = true;
      rt.activeLang = fb;
      if (V.activateCachedVoice) V.activateCachedVoice(fb);
      return false;
    }

    function shouldProbeLocalePack(lang) {
      if (!lang || V.locales[lang]) return false;
      if (V.isSecondaryLocale && V.isSecondaryLocale(lang)) return true;
      const base = V.getBaseLang ? V.getBaseLang() : '';
      return Boolean(!base || lang.toLowerCase() !== base.toLowerCase());
    }

    async function loadBootLocaleTimings(cfg, lang) {
      if (V.isSharedVoice && V.isSharedVoice()) return;
      if (!lang || (V.isSecondaryLocale && !V.isSecondaryLocale(lang))) return;
      const baseTimings = cfg.timingsScript || 'assets/voice/timings.js';
      const langTimings = baseTimings.replace(/\.js$/i, `.${lang}.js`);
      if (langTimings === baseTimings) return;
      const ok = await loadOptionalScript(langTimings);
      if (ok && V.captureVoice) V.captureVoice(V.voice);
      else finalizeLocaleFallback(lang);
    }

    async function ensureDynamicBootAssets() {
      if (V.captureVoice && V.voice) V.captureVoice(V.voice);
      const cfg = V.getCfg();
      if (V.scenes.length === 0 && Array.isArray(cfg.sceneScripts)) {
        for (const rel of cfg.sceneScripts) await loadOptionalScript(rel);
      }
      const lang = V.getActiveLang();
      if (shouldProbeLocalePack(lang)) await loadOptionalScript(`locales/${lang}.js`);
      await loadBootLocaleTimings(cfg, lang);
    }

    function captureCuePos(cues, lt, scDur) {
      const last = cues[cues.length - 1];
      if (lt > last.end) {
        return { mode: 'tail', li: cues.length - 1, frac: clamp((lt - last.end) / Math.max(0.05, scDur - last.end), 0, 1) };
      }
      const li = Math.max(0, cues.findIndex(c => lt <= c.end));
      const c = cues[li];
      if (lt < c.start) {
        const prevEnd = li > 0 ? cues[li - 1].end : 0;
        return { mode: 'gap', li, frac: clamp((lt - prevEnd) / Math.max(0.05, c.start - prevEnd), 0, 1) };
      }
      return { mode: 'cue', li, frac: clamp((lt - c.start) / Math.max(0.05, c.end - c.start), 0, 1) };
    }

    function captureLogicalPos() {
      const si = Math.max(0, V.scenes.indexOf(S.current));
      const sc = V.scenes[si];
      if (!sc) return { si: 0, mode: 'scene', li: 0, frac: 0 };
      const lt = clamp(S.now - sc.start, 0, sc.duration);
      if (!sc.cues || !sc.cues.length) {
        return { si, mode: 'scene', li: 0, frac: clamp(lt / Math.max(0.1, sc.duration), 0, 1) };
      }
      return Object.assign({ si }, captureCuePos(sc.cues, lt, sc.duration));
    }

    function resolveMappedCueLt(cues, scDur, pos) {
      const li = clamp(pos.li, 0, cues.length - 1);
      const c = cues[li];
      if (pos.mode === 'tail') {
        const last = cues[cues.length - 1];
        return last.end + pos.frac * Math.max(0, scDur - last.end);
      }
      if (pos.mode === 'gap') {
        const prevEnd = li > 0 ? cues[li - 1].end : 0;
        return prevEnd + pos.frac * Math.max(0, c.start - prevEnd);
      }
      return c.start + pos.frac * Math.max(0, c.end - c.start);
    }

    function resolveMappedPos(pos) {
      if (!V.scenes.length) return 0;
      const sc = V.scenes[clamp(pos.si, 0, V.scenes.length - 1)];
      if (!sc) return 0;
      if (pos.mode === 'scene' || !sc.cues || !sc.cues.length) {
        return sc.start + pos.frac * sc.duration;
      }
      return sc.start + resolveMappedCueLt(sc.cues, sc.duration, pos);
    }

    async function fetchLocaleTimingsForTarget(target, secondary) {
      const baseTimings = V.getCfg(target).timingsScript || 'assets/voice/timings.js';
      const path = secondary ? baseTimings.replace(/\.js$/i, `.${target}.js`) : baseTimings;
      const previous = V.voice;
      try {
        const ok = await loadOptionalScript(path);
        const voice = ok && V.isVoiceLocaleMatch(V.voice, target) ? V.voice : null;
        if (voice) V.captureVoice(voice);
        return voice || V.locales[target] || !secondary ? { voice } : null;
      } finally {
        // 旧配音脚本通过 V.voice 交付数据；在语种和新时间轴一起提交之前恢复正在使用的配音。
        V.voice = previous;
      }
    }

    async function prepareLocale(target) {
      if (shouldProbeLocalePack(target)) await loadOptionalScript(`locales/${target}.js`);
      if (V.isSharedVoice && V.isSharedVoice()) {
        return { voice: V.voices._base || V.voice || null, sharedVoice: true };
      }
      const secondary = V.isSecondaryLocale(target);
      const cached = V.voices[target] || (!secondary && V.voices._base);
      if (cached) return { voice: cached };
      return fetchLocaleTimingsForTarget(target, secondary);
    }

    function syncStaticBarLabels(bar, cfg) {
      const home = bar.querySelector('.ctrl-home');
      if (home) {
        home.href = cfg.homeUrl || '';
        const ht = cfg.homeLabel || uiText('home');
        home.title = ht;
        home.setAttribute('aria-label', ht);
      }
      const chapTrig = bar.querySelector('.chap-trigger');
      if (chapTrig) chapTrig.title = uiText('chapTrigger');
      const chapHd = bar.querySelector('.chap-menu-hd');
      if (chapHd) chapHd.textContent = uiText('chapHeader');
      if (ui.mute) ui.mute.setAttribute('aria-label', uiText('soundLabel'));
      if (ui.toPpt) {
        const pt = uiText('switchToPpt');
        ui.toPpt.title = pt;
        ui.toPpt.setAttribute('aria-label', pt);
      }
    }

    function refreshDownloads(bar, cfg, uiCfg) {
      ui.stopDownloadSync?.();
      for (const el of bar.querySelectorAll('.ctrl-pptx-download,.pptx-wrap,.ctrl-offline-download')) el.remove();
      if (V.pptMode) fn.addPptxDownload(bar, cfg, uiCfg);
      fn.addOfflinePackDownload(bar, uiCfg);
    }

    function refreshActionLabels() {
      for (const c of V.controls) {
        if (!c._el || !c.labelKey) continue;
        const label = fn.controlLabel(c);
        c._el.title = label;
        c._el.setAttribute('aria-label', label);
        if (!c.icon && !c.render) c._el.textContent = label;
      }
    }

    function refreshLocalizedChrome(cfg, uiCfg) {
      if (ui.retry) ui.retry.textContent = uiText('retryPlayback');
      fn.syncBufferingText();
      if (sandboxState.txtEl && !sandboxState.active) sandboxState.txtEl.textContent = uiText('sandboxActive');
      if (sandboxState.backEl) sandboxState.backEl.textContent = uiText('sandboxBack');
      fn.syncStartHint(cfg);
      if (RECORD) return;
      const bar = ui.bar;
      if (!bar) return;
      refreshDownloads(bar, cfg, uiCfg);
      refreshActionLabels();
      fn.buildLangMenu(bar);
      if (V.pptMode && S.pptRt) {
        S.pptRt.refreshChrome(cfg, uiCfg);
        fn.syncSubsBtnUI();
        fn.syncFullUI();
        return;
      }
      syncStaticBarLabels(bar, cfg);
      ui.track.setAttribute('aria-label', uiText('progressLabel'));
      ui.track.setAttribute('aria-valuemax', String(V.duration));
      fn.mountTrackMarks(bar.querySelector('.track'), uiCfg);
      fn.buildRateMenu(bar, uiCfg);
      fn.buildChapters(bar);
      fn.buildSoundMenu(bar);
      fn.buildSubsMenu();
      fn.syncRateBtnUI();
      fn.syncSubsBtnUI();
      fn.syncFullUI();
    }

    function resolveTargetLangCode(nextLang) {
      const trimmed = String(nextLang || '').trim();
      if (trimmed) return trimmed;
      return (V.getBaseLang && V.getBaseLang()) || '';
    }

    function keepSceneAliveOnLocale(shared) {
      if (!shared || !S.current || !S.current.root) return false;
      return Boolean(S.current.keepAliveOnLocale || typeof S.current.onLocaleChange === 'function');
    }

    function syncReloadedLocaleStage(pos, keepRoot) {
      if (keepRoot) {
        if (V.localizeDom) V.localizeDom(S.current.root, V.scenes.indexOf(S.current));
        if (typeof S.current.onLocaleChange === 'function') S.current.onLocaleChange(V.getActiveLang(), S.current.ctx);
        fn.render(S.now, S.idleSec, false);
        return;
      }
      S.lastSeekTarget = -1;
      fn.seek(resolveMappedPos(pos), true);
    }

    function applyPostLocaleReload(pos, target, shared = false) {
      if (V.syncDocLangAttrs) V.syncDocLangAttrs();
      const keepRoot = keepSceneAliveOnLocale(shared);
      if (!keepRoot) {
        if (S.current && S.current.root) S.current.root.remove();
        S.current = null;
      }
      V.layout();
      if (V.pptMode && S.pptRt) S.pptRt.rebuildPages();
      const cfg = V.getCfg(), uiCfg = getUiCfg(cfg);
      if (cfg.title) document.title = cfg.title;
      fn.mountHudTicks(uiCfg);
      if (S.audioRt && !V.pptMode && !shared) S.audioRt.reloadTracks(cfg);
      fn.refreshCatalog();
      refreshLocalizedChrome(cfg, uiCfg);
      syncReloadedLocaleStage(pos, keepRoot);
      V.emit('onLocaleChange', { lang: V.getActiveLang(), duration: V.duration });
      const hit = V.getAvailableLocales ? V.getAvailableLocales().find(x => x.code.toLowerCase() === target.toLowerCase()) : null;
      if (hit) fn.flashOsd(hit.label);
    }

    function pauseMediaForLocaleSwitch(shared) {
      if (shared) return;
      if (S.audioRt) S.audioRt.pausePlayback();
      for (const clip of rt.videoClips) if (clip.pause) clip.pause();
    }

    async function applyLang(nextLang) {
      const target = resolveTargetLangCode(nextLang);
      const prevLang = V.getActiveLang();
      if (target === prevLang) return prevLang;
      const shared = Boolean(V.isSharedVoice && V.isSharedVoice());
      // 等待资源时保留用户的播放意图；共用单语配音时仅切换字幕与画布文案，不打断播放中的音频。
      if (!shared) fn.endScrub();
      S.localeLoading = true;
      S.pendingLang = target;
      changed('locale', 'playback', 'timeline');
      try {
        pauseMediaForLocaleSwitch(shared);
        V.captureVoice(V.voice);
        const prepared = await prepareLocale(target);
        if (!prepared) return prevLang;
        const pos = captureLogicalPos();
        rt.langOverridden = true;
        rt.activeLang = target;
        V.voice = prepared.voice;
        if (!shared) V.resetCheckpoints();
        applyPostLocaleReload(pos, V.getActiveLang(), Boolean(prepared.sharedVoice));
        return V.getActiveLang();
      } finally {
        S.localeLoading = false;
        S.pendingLang = null;
        S.lastTs = performance.now();
        if (!shared && S.playing && S.audioRt && !S.waitingAssets) S.audioRt.startPlayback();
        fn.syncPlaybackFrame();
        changed('locale', 'playback', 'timeline');
      }
    }

    function setLang(nextLang) {
      const pending = S.localeSwitch.then(() => applyLang(nextLang));
      S.localeSwitch = pending.catch(() => {});
      return pending;
    }

    Object.assign(fn, { loadOptionalScript, setLang, ensureDynamicBootAssets, refreshLocalizedChrome });
  };
})(globalThis.V = globalThis.V || {});
