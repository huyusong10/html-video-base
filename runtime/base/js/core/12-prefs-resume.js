/* core/12-prefs-resume.js · 观看偏好（倍速/字幕/声音/配乐）持久化与按需断点续播（默认关闭 resume: false） */
(function (V) {
  if (typeof location === 'undefined') return;

  let lastFlushTs = 0;
  let lastSavedT = null;
  let lastSavedKey = null;
  let boundPageHide = false;

  function storageKeys() {
    const normPath = (location.pathname || '/').replace(/\/index\.html$/i, '/').replace(/\/+$/, '') || '/';
    const lang = V.getActiveLang ? V.getActiveLang() : '';
    const prefix = 'hv:v1:' + normPath;
    const base = V.getBaseLang();
    // 只在 HTML 声明母语的旧课程首次启动时使用无后缀键。切回母语仍写此键，兼读旧的显式语种记录。
    if (!V.config.lang && base && (!lang || lang.toLowerCase() === base.toLowerCase())) return [prefix, prefix + ':' + base];
    return [prefix + (lang ? ':' + lang : '')];
  }

  function canPersist(uiCfg) {
    return !V._rt.isRecord && Boolean(uiCfg && uiCfg.persist !== false);
  }

  function canResume(uiCfg) {
    return canPersist(uiCfg) && Boolean(uiCfg && uiCfg.resume);
  }

  function readSaved(uiCfg) {
    if (!canPersist(uiCfg)) return null;
    try {
      for (const key of storageKeys()) {
        const raw = localStorage.getItem(key);
        if (raw) return JSON.parse(raw);
      }
      return null;
    } catch {
      return null;
    }
  }

  function writeSaved(uiCfg, patch) {
    if (!canPersist(uiCfg)) return;
    try {
      const cur = readSaved(uiCfg) || {};
      localStorage.setItem(storageKeys()[0], JSON.stringify(Object.assign(cur, patch)));
    } catch {}
  }

  function clearSavedState() {
    lastSavedT = null;
    lastSavedKey = null;
    try { storageKeys().forEach(key => localStorage.removeItem(key)); } catch {}
  }

  function resolveSavedResumeTime(params, uiCfg, duration) {
    if (!canResume(uiCfg) || params.has('from0')) return 0;
    const saved = readSaved(uiCfg);
    const t = saved && Number(saved.t);
    if (!Number.isFinite(t)) return 0;
    const minSec = uiCfg.resumeMinSec;
    const maxSec = Math.max(0, duration - 2);
    return t >= minSec && t < maxSec ? t : 0;
  }

  function resolveProgressTimestamp(curNow, isEnded, minSec, duration) {
    if (isEnded || curNow >= duration - 2) return 0;
    return curNow >= minSec ? Math.round(curNow * 10) / 10 : null;
  }

  function flushProgress(curNow, isEnded) {
    const uiCfg = V._rt.ui.getUiCfg ? V._rt.ui.getUiCfg(V.getCfg()) : null;
    if (!canResume(uiCfg) || !V.duration) return;
    const nextT = resolveProgressTimestamp(curNow, isEnded, uiCfg.resumeMinSec, V.duration);
    const [key] = storageKeys();
    if (nextT === null || (nextT === lastSavedT && key === lastSavedKey)) return;
    lastSavedT = nextT;
    lastSavedKey = key;
    writeSaved(uiCfg, { t: nextT });
  }

  V.clearSavedState = clearSavedState;
  V._rt.prefsRuntime = { readSaved, writeSaved, clearSavedState, resolveSavedResumeTime, flushProgress };

  V.use({
    id: 'builtin-prefs-resume',
    onStart(ctl) {
      if (ctl.isRecord || boundPageHide) return;
      boundPageHide = true;
      addEventListener('pagehide', () => flushProgress(V._rt.now || 0, false));
    },
    onRateChange(rate) {
      writeSaved(V._rt.ui.getUiCfg(V.getCfg()), { rate });
    },
    onSoundChange(st) {
      writeSaved(V._rt.ui.getUiCfg(V.getCfg()), {
        volume: st.volume,
        muted: st.rawMuted,
        voice: st.rawVoiceOn,
        bgm: st.rawBgmOn,
      });
    },
    onSubsChange(subs) {
      writeSaved(V._rt.ui.getUiCfg(V.getCfg()), { subs });
    },
    onEnded() {
      const uiCfg = V._rt.ui.getUiCfg(V.getCfg());
      if (!canResume(uiCfg)) return;
      lastSavedT = 0;
      lastSavedKey = storageKeys()[0];
      writeSaved(uiCfg, { t: 0 });
    },
    onRender(st) {
      if (st.isRecord || st.sandbox) return;
      const ts = performance.now();
      if (ts - lastFlushTs < 2500) return;
      lastFlushTs = ts;
      flushProgress(st.now, st.ended);
    },
  });
})(globalThis.V = globalThis.V || {});
