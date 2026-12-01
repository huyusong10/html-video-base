/* core/11-audio.js · 解说干声与背景音乐双轨独立加载、寻道防漂移同步与声音状态机 */
(function (V) {
  if (typeof location === 'undefined') return;

  function isVoiceLocaleMatch() {
    return V.isVoiceLocaleMatch ? V.isVoiceLocaleMatch() : Boolean(V.voice);
  }

  function hasExplicitLocaleMedia(lang, key) {
    const loc = (V.locales && V.locales[lang]) || null;
    if (!loc) return false;
    if (loc[key] !== undefined) return true;
    return Boolean(loc.config && loc.config[key] !== undefined);
  }

  function localizeFallbackMedia(src, key = 'audioSrc') {
    if (!src) return null;
    if (V.isSharedVoice && V.isSharedVoice()) return src;
    const lang = typeof V.getActiveLang === 'function' ? V.getActiveLang() : '';
    const isSec = V.isSecondaryLocale ? V.isSecondaryLocale(lang) : false;
    if (!isSec || hasExplicitLocaleMedia(lang, key)) return src;
    return key === 'audioSrc' ? null : src;
  }

  function resolveAudioSource(cfg, isRecord) {
    if (cfg.audioSrc === false || isRecord) return null;
    if (isVoiceLocaleMatch() && V.voice.src) return V.voice.src;
    return localizeFallbackMedia(cfg.audioSrc, 'audioSrc') || null;
  }

  function isBgmDisabledInCfg(cfg) {
    if (!cfg || cfg.bgm === false || cfg.bgm === 'none' || cfg.bgmSrc === false) return true;
    if (cfg.audioSrc === false && cfg.bgm === undefined && !cfg.bgmSrc) return true;
    const b = cfg.bgm;
    if (b && typeof b === 'object') {
      if (b.preset === false || b.preset === 'none') return true;
      if (b.volume !== undefined && Number(b.volume) <= 0) return true;
    }
    return false;
  }

  function extractRawBgmSrc(cfg) {
    if (cfg.bgmSrc) return cfg.bgmSrc;
    if (cfg.bgm && typeof cfg.bgm === 'object' && cfg.bgm.src) return cfg.bgm.src;
    if (typeof cfg.bgm === 'string' && cfg.bgm !== 'ambient' && cfg.bgm !== 'chiptune') return cfg.bgm;
    return null;
  }

  function resolveRawBgmVolume(cfg) {
    const b = cfg.bgm;
    if (b && typeof b === 'object' && b.volume !== undefined) {
      const v = Number(b.volume);
      return Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0.18;
    }
    return cfg.bgmSrc ? 1 : 0.18;
  }

  function resolveBgmTrackSpec(cfg, isRecord) {
    if (isRecord || isBgmDisabledInCfg(cfg)) return null;
    if (isVoiceLocaleMatch() && V.voice.bgmSrc) return { src: V.voice.bgmSrc, volume: 1, baked: true, duck: 0 };
    const src = localizeFallbackMedia(extractRawBgmSrc(cfg), 'bgmSrc');
    const duck = cfg.bgm && typeof cfg.bgm === 'object' && cfg.bgm.duck !== undefined
      ? clampUnitVolume(cfg.bgm.duck, 0.55) : 0.55;
    return src ? { src, volume: resolveRawBgmVolume(cfg), baked: false, duck } : null;
  }

  function cueVoicePresenceAt(cue, lt) {
    if (lt >= cue.start && lt <= cue.end) return 1;
    if (lt >= cue.start - 0.15 && lt < cue.start) return (lt - (cue.start - 0.15)) / 0.15;
    if (lt > cue.end && lt <= cue.end + 0.25) return 1 - (lt - cue.end) / 0.25;
    return 0;
  }

  function computeCueVoicePresence(sc, t) {
    if (!sc || !Array.isArray(sc.cues) || !sc.cues.length) return 0;
    const lt = t - (sc.start || 0);
    let peak = 0;
    for (let i = 0; i < sc.cues.length; i++) {
      const p = cueVoicePresenceAt(sc.cues[i], lt);
      if (p > peak) peak = p;
      if (peak >= 1) return 1;
    }
    return peak;
  }

  function computeLiveBgmEnvelope(t, sc, duckDepth, voiceActive) {
    const dur = Number(V.duration) || 0;
    const fadeIn = dur > 3 ? Math.min(1, Math.max(0, t) / 1.5) : 1;
    const fadeOut = dur > 4 ? Math.min(1, Math.max(0, dur - t) / 3.0) : 1;
    const duck = voiceActive && duckDepth > 0 ? 1 - duckDepth * computeCueVoicePresence(sc, t) : 1;
    return clampUnitVolume(fadeIn * fadeOut * duck, 1);
  }

  function resolveSceneBgmFactor(sc) {
    if (!sc) return 1;
    const spec = sc.bgm !== undefined ? sc.bgm : sc.bgmVolume;
    if (spec === undefined || spec === null || spec === true) return 1;
    if (spec === false || spec === 'none') return 0;
    if (typeof spec === 'number') return clampUnitVolume(spec, 1);
    if (typeof spec === 'object' && spec.volume !== undefined) return clampUnitVolume(spec.volume, 1);
    return 1;
  }

  function resolveBgmTarget(el, refT, loopOn) {
    const t = Math.max(0, refT || 0);
    const dur = Number.isFinite(el.duration) && el.duration > 0 ? el.duration : null;
    if (!dur) return { time: t, dur: null, ended: false };
    if (loopOn) return { time: t % dur, dur, ended: false };
    if (t >= dur - 0.02) return { time: Math.max(0, dur - 0.01), dur, ended: true };
    return { time: t, dur, ended: false };
  }

  function computeBgmDrift(cur, target, dur, loopOn) {
    const diff = Math.abs(cur - target);
    return dur && loopOn ? Math.min(diff, Math.max(0, dur - diff)) : diff;
  }

  function clampUnitVolume(val, fallback = 1) {
    const n = Number(val);
    return Number.isFinite(n) ? Math.max(0, Math.min(1, n)) : fallback;
  }

  function hasStartAudio(track) {
    return !track.seeking && (track.readyState >= 3 ||
      (track.readyState >= 2 && track.currentTime >= track.duration - 0.02));
  }

  function waitForStartAudio(track, signal, seekPending = () => false) {
    return new Promise((resolve, reject) => {
      const events = ['loadedmetadata', 'canplay', 'seeked', 'error'];
      function finish(error) {
        for (const event of events) track.removeEventListener(event, check);
        signal.removeEventListener('abort', cancel);
        if (error) reject(error);
        else resolve();
      }
      const cancel = () => finish(signal.reason);
      function check() {
        if (track.error) finish(new Error(`Startup audio failed: ${track.currentSrc || track.src}`));
        else if (!seekPending() && hasStartAudio(track)) finish();
      }
      if (signal.aborted) { cancel(); return; }
      for (const event of events) track.addEventListener(event, check);
      signal.addEventListener('abort', cancel, { once: true });
      check();
    });
  }

  V._rt.factories.createAudioRuntime = function (hooks) {
    const { params, isRecord } = hooks;
    let audio = null, bgmAudio = null, playbackRate = 1, bgmLoop = true, bgmIsBaked = false, bgmDuckDepth = 0;
    let volume = 1, restoreVolume = 1, bgmBaseVolume = 1;
    let voiceOn = !params.has('novoice'), bgmOn = !params.has('nobgm'), muted = false;
    let audioBlocked = false, unlockArmed = false, lastUnlockTs = 0;
    let playPending = false, playPendingTs = 0, bgmPlayPending = false, targetSeekTime = null;
    let lastAudioSample = -1, lastAudioMoveTs = 0, lastRecoverTs = 0, lastBgmSeekTs = 0;
    let audioFailed = false, masterSource = null;

    function isAllMuted() {
      if (muted || volume <= 0.001) return true;
      const activeVoice = audio ? voiceOn : (!bgmAudio && voiceOn);
      const activeBgm = Boolean(bgmAudio) && bgmOn;
      return !activeVoice && !activeBgm;
    }

    function computeEffectiveBgmVol(refT) {
      if (bgmIsBaked) return clampUnitVolume(bgmBaseVolume * volume, 1);
      const t = refT != null ? refT : resolveRefTime();
      const sc = hooks.getCurrentScene ? hooks.getCurrentScene() : null;
      const scFactor = resolveSceneBgmFactor(sc);
      const voiceActive = Boolean(audio && voiceOn && !isAllMuted());
      const envFactor = computeLiveBgmEnvelope(t, sc, bgmDuckDepth, voiceActive);
      return clampUnitVolume(bgmBaseVolume * volume * scFactor * envFactor, 1);
    }

    function syncBgmVolumeAt(refT) {
      if (!bgmAudio) return;
      const nextVol = computeEffectiveBgmVol(refT);
      if (Math.abs(bgmAudio.volume - nextVol) > 0.002) {
        try { bgmAudio.volume = nextVol; } catch {}
      }
    }

    function syncTrackVolumes() {
      V._rt.masterVolume = volume;
      if (audio) { try { audio.volume = volume; } catch {} }
      if (bgmAudio) { try { bgmAudio.volume = computeEffectiveBgmVol(); } catch {} }
    }

    function ensureActiveTrack() {
      const hasActive = (audio ? voiceOn : (!bgmAudio && voiceOn)) || (Boolean(bgmAudio) && bgmOn);
      if (hasActive) return;
      if (audio || !bgmAudio) voiceOn = true;
      else bgmOn = true;
    }

    function restoreZeroVolumeIfNeeded() {
      if (volume > 0.001) return;
      volume = restoreVolume >= 0.1 ? restoreVolume : 0.5;
      syncTrackVolumes();
    }

    function resolveRefTime() {
      if (targetSeekTime != null) return targetSeekTime;
      if (audio && !audio.paused && !audioBlocked && audio.readyState >= 1) return audio.currentTime;
      return hooks.getNow();
    }

    function unlockBlockedAudio() {
      unlockArmed = false;
      document.removeEventListener('pointerdown', unlockBlockedAudio, true);
      document.removeEventListener('keydown', unlockBlockedAudio, true);
      if (!audioBlocked) return false;
      audioBlocked = false;
      lastUnlockTs = performance.now();
      hooks.onSoundUI();
      if (hooks.isPlaying()) startPlayback();
      return true;
    }

    function armBlockedUnlock() {
      if (unlockArmed) return;
      unlockArmed = true;
      document.addEventListener('pointerdown', unlockBlockedAudio, true);
      document.addEventListener('keydown', unlockBlockedAudio, true);
    }

    function markAudioBlocked() {
      const wasBlocked = audioBlocked;
      audioBlocked = true;
      armBlockedUnlock();
      hooks.onSoundUI();
      if (!wasBlocked && hooks.onAudioBlocked) hooks.onAudioBlocked();
    }

    function safePlayAudio() {
      if (!audio || !hooks.isPlaying() || !audio.paused) return;
      const nowTs = performance.now();
      if (playPending && nowTs - playPendingTs < 1500) return;
      playPending = true;
      playPendingTs = nowTs;
      audio.playbackRate = playbackRate;
      const p = audio.play();
      if (p && typeof p.then === 'function') {
        p.then(() => {
          playPending = false;
          lastAudioMoveTs = performance.now();
          if (audioBlocked) { audioBlocked = false; hooks.onSoundUI(); }
        }).catch(err => {
          playPending = false;
          if (err && err.name === 'NotAllowedError') markAudioBlocked();
        });
      } else {
        playPending = false;
      }
    }

    function handleBgmPlayErr(err) {
      bgmPlayPending = false;
      if (err && err.name === 'NotAllowedError') markAudioBlocked();
    }

    function safePlayBgm() {
      if (!bgmAudio || !hooks.isPlaying() || bgmAudio.muted || !bgmAudio.paused || bgmPlayPending) return;
      bgmPlayPending = true;
      bgmAudio.playbackRate = playbackRate;
      const p = bgmAudio.play();
      if (p && typeof p.then === 'function') {
        p.then(() => { bgmPlayPending = false; }).catch(handleBgmPlayErr);
      } else {
        bgmPlayPending = false;
      }
    }

    function alignBgmToTime(refT, tol) {
      if (!bgmAudio || bgmAudio.readyState < 1) return false;
      const target = resolveBgmTarget(bgmAudio, refT, bgmLoop);
      if (target.ended) {
        if (!bgmAudio.paused) bgmAudio.pause();
        return false;
      }
      if (computeBgmDrift(bgmAudio.currentTime, target.time, target.dur, bgmLoop) > tol) {
        try { bgmAudio.currentTime = target.time; } catch {}
      }
      return true;
    }

    function syncBgmPlaybackNow() {
      if (!bgmAudio) return;
      bgmAudio.muted = isAllMuted() || !bgmOn;
      bgmAudio.playbackRate = playbackRate;
      if (!hooks.isPlaying() || bgmAudio.muted) { bgmAudio.pause(); return; }
      const refT = resolveRefTime();
      if (bgmAudio.readyState >= 1 && !alignBgmToTime(refT, 0.18)) return;
      syncBgmVolumeAt(refT);
      safePlayBgm();
    }

    function keepBgmInSync(masterTime) {
      if (!bgmAudio || isAllMuted() || !bgmOn || bgmAudio.seeking) return;
      const target = resolveBgmTarget(bgmAudio, masterTime, bgmLoop);
      if (target.ended) {
        if (!bgmAudio.paused) bgmAudio.pause();
        return;
      }
      syncBgmVolumeAt(masterTime);
      if (bgmAudio.paused) { safePlayBgm(); return; }
      const nowTs = performance.now();
      if (bgmAudio.readyState >= 2 && nowTs - lastBgmSeekTs > 1200 && computeBgmDrift(bgmAudio.currentTime, target.time, target.dur, bgmLoop) > 0.32) {
        lastBgmSeekTs = nowTs;
        try { bgmAudio.currentTime = target.time; } catch {}
      }
    }

    function uiText(key, vars) {
      return V.uiStr ? V.uiStr(key, vars) : key;
    }

    function resolveSoundBtnSpec() {
      const pct = Math.round(volume * 100);
      if (isAllMuted()) return ['volumeMute', uiText('soundMutedTip')];
      if (audioBlocked) return ['volumeMute', uiText('soundBlockedTip')];
      if (bgmAudio && (!audio || !voiceOn) && bgmOn) return ['volumeBgm', uiText('soundBgmOnlyTip', { pct })];
      if (bgmAudio && voiceOn && !bgmOn) return ['volumeVoice', uiText('soundNoBgmTip', { pct })];
      return [volume < 0.5 ? 'volumeLow' : 'volumeOn', uiText('soundOnTip', { pct })];
    }

    function emitAndSync() {
      const allOff = isAllMuted();
      V._rt.allMuted = allOff;
      const voiceActive = Boolean(audio || !bgmAudio) && !allOff && voiceOn;
      if (audio) audio.muted = allOff || !voiceOn;
      syncBgmPlaybackNow();
      hooks.onSoundUI();
      V.emit('onSoundChange', {
        volume,
        muted: allOff,
        voiceOn: voiceActive,
        bgmOn: Boolean(bgmAudio) && !allOff && bgmOn,
        rawMuted: muted,
        rawVoiceOn: voiceOn,
        rawBgmOn: bgmOn,
      });
    }

    function setVolume(nextVol) {
      volume = Math.round(clampUnitVolume(nextVol, volume) * 100) / 100;
      if (volume > 0.001) {
        if (volume >= 0.1) restoreVolume = volume;
        if (muted) muted = false;
        ensureActiveTrack();
      }
      syncTrackVolumes();
      emitAndSync();
    }

    function setBgm(on) {
      bgmOn = Boolean(on);
      if (bgmOn) { muted = false; restoreZeroVolumeIfNeeded(); }
      emitAndSync();
    }

    function setVoice(on) {
      voiceOn = Boolean(on);
      if (voiceOn) { muted = false; restoreZeroVolumeIfNeeded(); }
      emitAndSync();
    }

    function setMuted(nextMuted) {
      muted = Boolean(nextMuted);
      if (!muted) {
        restoreZeroVolumeIfNeeded();
        ensureActiveTrack();
      }
      emitAndSync();
    }

    function toggleVoiceFromMenu() {
      if (isAllMuted()) { muted = false; voiceOn = true; bgmOn = false; restoreZeroVolumeIfNeeded(); emitAndSync(); }
      else setVoice(!voiceOn);
    }

    function toggleBgmFromMenu() {
      if (isAllMuted()) { muted = false; voiceOn = false; bgmOn = true; restoreZeroVolumeIfNeeded(); emitAndSync(); }
      else setBgm(!bgmOn);
    }

    function syncAudioBeforePlay() {
      if (!audio) return;
      const target = targetSeekTime != null ? targetSeekTime : hooks.getNow();
      if (Math.abs(audio.currentTime - target) > 0.15) {
        try { audio.currentTime = target; targetSeekTime = null; hooks.markSeekApplied(target); }
        catch { targetSeekTime = target; }
      } else {
        targetSeekTime = null;
      }
      safePlayAudio();
    }

    function startPlayback() {
      if (audioFailed) return;
      if (bgmAudio && bgmAudio.error) bgmAudio = null;
      audioBlocked = false;
      if (audio) {
        if (audio.readyState >= 1) syncAudioBeforePlay();
        else audio.addEventListener('loadedmetadata', syncAudioBeforePlay, { once: true });
      }
      syncBgmPlaybackNow();
    }

    function pausePlayback() {
      if (audio) audio.pause();
      if (bgmAudio) bgmAudio.pause();
    }

    function seekTracks(nowVal) {
      alignBgmToTime(nowVal, 0.02);
      syncBgmVolumeAt(nowVal);
      if (!audio) return;
      lastAudioMoveTs = performance.now();
      if (audio.readyState >= 1) {
        try { audio.currentTime = nowVal; targetSeekTime = null; } catch { targetSeekTime = nowVal; }
      } else {
        targetSeekTime = nowVal;
      }
    }

    function setRate(rate) {
      playbackRate = rate;
      if (audio) audio.playbackRate = rate;
      if (bgmAudio) bgmAudio.playbackRate = rate;
    }

    function canUseMasterClock() {
      return Boolean(audio && !audioBlocked && !audioFailed);
    }

    function waitForStartup(signal) {
      const narration = audio && waitForStartAudio(audio, signal, () => targetSeekTime != null);
      const music = bgmAudio && !bgmAudio.muted && waitForStartAudio(bgmAudio, signal).catch(error => {
        if (signal.aborted) throw error;
      });
      return Promise.all([narration, music]);
    }

    function tryApplyPendingSeek() {
      if (targetSeekTime == null || !audio || audio.readyState < 1 || audio.seeking) return;
      const t = targetSeekTime;
      try {
        audio.currentTime = t;
        targetSeekTime = null;
        lastAudioMoveTs = performance.now();
        hooks.markSeekApplied(t);
      } catch {}
    }

    function recoverStalledAudio(nowTs) {
      if (!audio || audioBlocked || nowTs - lastRecoverTs < 2200) return;
      lastRecoverTs = nowTs;
      const refT = hooks.getNow();
      playPending = false;
      if (audio.readyState === 0 || audio.error) {
        targetSeekTime = refT;
        try { audio.load(); } catch {}
        return;
      }
      try { audio.currentTime = refT; } catch {}
      safePlayAudio();
    }

    function observeMasterProgress(nowTs) {
      const cur = audio.currentTime;
      if (Math.abs(cur - lastAudioSample) > 0.0005) {
        lastAudioSample = cur;
        lastAudioMoveTs = nowTs;
        return cur;
      }
      if (lastAudioMoveTs <= 0) lastAudioMoveTs = nowTs;
      if (nowTs - lastAudioMoveTs < 700) return cur;
      recoverStalledAudio(nowTs);
      return null;
    }

    function tickMasterClock() {
      const nowTs = performance.now();
      tryApplyPendingSeek();
      if (targetSeekTime == null && !audio.paused && !audio.seeking && audio.readyState >= 2) {
        const cur = observeMasterProgress(nowTs);
        if (cur != null) keepBgmInSync(cur);
        return cur;
      }
      if (audio.paused && audio.readyState >= 1 && !audio.seeking) safePlayAudio();
      else if (!audio.seeking && nowTs - lastAudioMoveTs > 1400) recoverStalledAudio(nowTs);
      return null;
    }

    let visBound = false;
    function bindVisibilitySyncOnce() {
      if (visBound || typeof document === 'undefined') return;
      visBound = true;
      document.addEventListener('visibilitychange', () => {
        if (document.hidden || !hooks.isPlaying() || !audio || audio.paused) return;
        if (!audio.seeking && targetSeekTime == null && audio.readyState >= 2) hooks.onVisibilitySync(audio.currentTime);
      });
    }

    function handleMasterAudioError(el) {
      if (audio !== el) return;
      if (!el._errRetried && hooks.isPlaying()) {
        el._errRetried = true;
        targetSeekTime = hooks.getNow();
        playPending = false;
        try { el.load(); } catch {}
        return;
      }
      audioFailed = true;
      el.pause();
      if (!isRecord) hooks.onSoundUI();
    }

    function createMasterAudio(src) {
      masterSource = src;
      audioFailed = false;
      bindVisibilitySyncOnce();
      const el = new Audio();
      el.preload = 'auto';
      el.addEventListener('loadedmetadata', () => {
        if (audio !== el) return;
        el._errRetried = false;
        el.playbackRate = playbackRate;
        const nowVal = hooks.getNow();
        const target = targetSeekTime != null ? targetSeekTime : (nowVal > 0.05 ? nowVal : null);
        if (target != null) {
          try { el.currentTime = target; targetSeekTime = null; hooks.markSeekApplied(target); } catch {}
        }
        lastAudioMoveTs = performance.now();
        if (hooks.isPlaying() && el.paused) safePlayAudio();
      });
      el.addEventListener('seeked', () => {
        if (audio !== el) return;
        lastAudioMoveTs = performance.now();
        if (hooks.isPlaying() && el.paused) safePlayAudio();
      });
      el.addEventListener('canplay', () => {
        if (audio !== el) return;
        tryApplyPendingSeek();
        if (hooks.isPlaying() && el.paused && !el.seeking) safePlayAudio();
      });
      el.addEventListener('stalled', () => { if (audio === el && hooks.isPlaying()) recoverStalledAudio(performance.now()); });
      el.addEventListener('ended', () => { if (audio === el && hooks.isPlaying() && targetSeekTime == null) hooks.onEnded(); });
      el.addEventListener('error', () => handleMasterAudioError(el));
      el.src = src;
      el.load();
      return el;
    }

    function handleBgmAudioError(el) {
      if (bgmAudio !== el) return;
      if (!el._errRetried && hooks.isPlaying()) {
        el._errRetried = true;
        bgmPlayPending = false;
        try { el.load(); } catch {}
        return;
      }
      bgmAudio = null;
      hooks.onBgmUnavailable();
      hooks.onSoundUI();
    }

    function createBgmAudio(spec) {
      const el = new Audio();
      el.preload = 'auto';
      el.loop = bgmLoop;
      el.volume = spec.volume;
      el.muted = isAllMuted() || !bgmOn;
      el.addEventListener('loadedmetadata', () => {
        if (bgmAudio !== el) return;
        el._errRetried = false;
        el.playbackRate = playbackRate;
        el.loop = bgmLoop;
        const target = resolveBgmTarget(el, resolveRefTime(), bgmLoop);
        if (target.time > 0.05) { try { el.currentTime = target.time; } catch {} }
        syncBgmVolumeAt(resolveRefTime());
        if (hooks.isPlaying() && !el.muted && el.paused && !target.ended) safePlayBgm();
      });
      el.addEventListener('error', () => handleBgmAudioError(el));
      el.src = spec.src;
      el.load();
      return el;
    }

    function applySavedPrefsDict(savedPrefs) {
      if (!savedPrefs) return;
      if (typeof savedPrefs.volume === 'number') volume = clampUnitVolume(savedPrefs.volume, volume);
      if (typeof savedPrefs.muted === 'boolean') muted = savedPrefs.muted;
      if (typeof savedPrefs.voice === 'boolean' && !params.has('novoice')) voiceOn = savedPrefs.voice;
      if (typeof savedPrefs.bgm === 'boolean' && !params.has('nobgm') && !params.has('bgm')) bgmOn = savedPrefs.bgm;
    }

    function applySavedSoundPrefs(savedPrefs, cfg) {
      if (cfg && cfg.volume !== undefined) volume = clampUnitVolume(cfg.volume, 1);
      applySavedPrefsDict(savedPrefs);
      if (params.has('volume')) volume = clampUnitVolume(params.get('volume'), volume);
      if (params.has('muted')) muted = params.get('muted') !== '0' && params.get('muted') !== 'false';
      if (volume >= 0.1) restoreVolume = volume;
      V._rt.masterVolume = volume;
    }

    function disposeAudioEl(el) {
      if (!el) return;
      try { el.pause(); el.removeAttribute('src'); el.load(); } catch {}
    }

    function mountTracksFromCfg(cfg) {
      bgmLoop = !(cfg.bgm && typeof cfg.bgm === 'object' && cfg.bgm.loop === false);
      const audioSrc = resolveAudioSource(cfg, isRecord);
      audio = audioSrc ? createMasterAudio(audioSrc) : null;
      if (audio) audio.muted = isAllMuted() || !voiceOn;
      const bgmSpec = resolveBgmTrackSpec(cfg, isRecord);
      bgmBaseVolume = bgmSpec ? bgmSpec.volume : 1;
      bgmIsBaked = Boolean(bgmSpec && bgmSpec.baked);
      bgmDuckDepth = bgmSpec ? bgmSpec.duck : 0;
      bgmAudio = bgmSpec ? createBgmAudio(bgmSpec) : null;
      syncTrackVolumes();
      V._rt.allMuted = isAllMuted();
    }

    function initTracks(cfg, uiCfg, savedPrefs) {
      if (uiCfg.bgmDefault === false && !params.has('bgm')) bgmOn = false;
      applySavedSoundPrefs(savedPrefs, cfg);
      mountTracksFromCfg(cfg);
    }

    function reloadTracks(cfg) {
      audioFailed = false;
      masterSource = null;
      playPending = false;
      bgmPlayPending = false;
      targetSeekTime = null;
      disposeAudioEl(audio);
      disposeAudioEl(bgmAudio);
      audio = null;
      bgmAudio = null;
      mountTracksFromCfg(cfg);
      hooks.onSoundUI();
    }

    function retry() {
      if (!audioFailed || !masterSource) return;
      disposeAudioEl(audio);
      playPending = false;
      targetSeekTime = hooks.getNow();
      audio = createMasterAudio(masterSource);
      syncTrackVolumes();
    }

    function consumeRecentUnlock() {
      if (audioBlocked) return unlockBlockedAudio();
      if (lastUnlockTs > 0 && performance.now() - lastUnlockTs < 450) {
        lastUnlockTs = 0;
        return true;
      }
      return false;
    }

    function getState(nowVal) {
      const allOff = isAllMuted();
      return {
        hasAudio: Boolean(audio),
        hasBgm: Boolean(bgmAudio),
        rawMuted: muted,
        rawVoiceOn: voiceOn,
        rawBgmOn: bgmOn,
        audioBlocked,
        volume,
        muted: allOff,
        voiceOn: Boolean(audio || !bgmAudio) && !allOff && voiceOn,
        bgmOn: Boolean(bgmAudio) && !allOff && bgmOn,
        audioTime: audio ? audio.currentTime : null,
        drift: audio && !audio.paused && targetSeekTime == null ? Math.abs(audio.currentTime - nowVal) : 0,
        seeking: audio ? audio.seeking : false,
        targetSeekTime,
        readyState: audio ? audio.readyState : 0,
        audioPaused: audio ? audio.paused : true,
      };
    }

    return {
      initTracks, reloadTracks, startPlayback, pausePlayback, seekTracks, setRate,
      setVolume, setBgm, setVoice, setMuted, toggleVoiceFromMenu, toggleBgmFromMenu,
      syncSceneVolume: syncTrackVolumes, consumeRecentUnlock, unlockBlockedAudio,
      isAllMuted, resolveSoundBtnSpec, canUseMasterClock,
      tickMasterClock, syncWithWallClock: keepBgmInSync,
      hasBgm: () => Boolean(bgmAudio), hasError: () => audioFailed, retry, getState, waitForStartup,
    };
  };
})(globalThis.V = globalThis.V || {});
