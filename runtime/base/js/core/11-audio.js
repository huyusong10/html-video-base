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

  const { clampUnitVolume, isBgmDisabledCfg, extractRawBgmSrc, resolveRawBgmVol, readBgmMeta, isBgmUnbakedCfg } = V._rt.media;

  function resolveBgmTrackSpec(cfg, isRecord) {
    if (isRecord || isBgmDisabledCfg(cfg)) return null;
    if (!isBgmUnbakedCfg(cfg) && isVoiceLocaleMatch() && V.voice.bgmSrc) return { src: V.voice.bgmSrc, volume: 1, baked: true, duck: 0 };
    const src = localizeFallbackMedia(extractRawBgmSrc(cfg), 'bgmSrc');
    const duck = clampUnitVolume(readBgmMeta(cfg).duck, 0.55);
    // HTMLMediaElement.volume 的范围是 0..1，离线混音仍可使用大于 1 的增益。
    return src ? { src, volume: Math.min(1, resolveRawBgmVol(cfg)), baked: false, duck } : null;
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
    let playbackRate = 1, volume = 1, restoreVolume = 1;
    let voiceOn = !params.has('novoice'), bgmOn = !params.has('nobgm'), muted = false;
    let audioBlocked = false, unlockArmed = false, lastUnlockTs = 0;
    const narration = V._rt.factories.createNarration(hooks, {
      rate: () => playbackRate, blocked: () => audioBlocked, dispose: disposeAudioEl, markAudioBlocked,
      unblock() { if (audioBlocked) { audioBlocked = false; hooks.onSoundUI(); } },
      syncMusic: time => music.keepBgmInSync(time),
    });
    const music = V._rt.factories.createMusic(hooks, {
      rate: () => playbackRate, volume: () => volume, resolveRefTime, dispose: disposeAudioEl, markAudioBlocked,
      muted: () => isAllMuted() || !bgmOn,
      voiceActive: () => Boolean(narration.element && voiceOn && !isAllMuted()),
    });

    function isAllMuted() {
      if (muted || volume <= 0.001) return true;
      const activeVoice = narration.element ? voiceOn : (!music.element && voiceOn);
      const activeBgm = Boolean(music.element) && bgmOn;
      return !activeVoice && !activeBgm;
    }

    function syncTrackVolumes() {
      V._rt.masterVolume = volume;
      if (narration.element) { try { narration.element.volume = volume; } catch {} }
      music.syncBgmVolumeAt();
    }

    function ensureActiveTrack() {
      const hasActive = (narration.element ? voiceOn : (!music.element && voiceOn)) || (Boolean(music.element) && bgmOn);
      if (hasActive) return;
      if (narration.element || !music.element) voiceOn = true;
      else bgmOn = true;
    }

    function restoreZeroVolumeIfNeeded() {
      if (volume > 0.001) return;
      volume = restoreVolume >= 0.1 ? restoreVolume : 0.5;
      syncTrackVolumes();
    }

    function resolveRefTime() {
      if (narration.target != null) return narration.target;
      if (narration.element && !narration.element.paused && !audioBlocked && narration.element.readyState >= 1) return narration.element.currentTime;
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

    function uiText(key, vars) {
      return V.uiStr ? V.uiStr(key, vars) : key;
    }

    function resolveSoundBtnSpec() {
      const pct = Math.round(volume * 100);
      if (isAllMuted()) return ['volumeMute', uiText('soundMutedTip')];
      if (audioBlocked) return ['volumeMute', uiText('soundBlockedTip')];
      if (music.element && (!narration.element || !voiceOn) && bgmOn) return ['volumeBgm', uiText('soundBgmOnlyTip', { pct })];
      if (music.element && voiceOn && !bgmOn) return ['volumeVoice', uiText('soundNoBgmTip', { pct })];
      return [volume < 0.5 ? 'volumeLow' : 'volumeOn', uiText('soundOnTip', { pct })];
    }

    function emitAndSync() {
      const allOff = isAllMuted();
      V._rt.allMuted = allOff;
      const voiceActive = Boolean(narration.element || !music.element) && !allOff && voiceOn;
      if (narration.element) narration.element.muted = allOff || !voiceOn;
      music.syncBgmPlaybackNow();
      hooks.onSoundUI();
      V.emit('onSoundChange', {
        volume,
        muted: allOff,
        voiceOn: voiceActive,
        bgmOn: Boolean(music.element) && !allOff && bgmOn,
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

    function startPlayback() {
      if (narration.failed) return;
      audioBlocked = false;
      narration.start();
      music.syncBgmPlaybackNow();
    }

    function pausePlayback() {
      if (narration.element) narration.element.pause();
      if (music.element) music.element.pause();
    }

    function seekTracks(nowVal) {
      music.seek(nowVal);
      narration.seek(nowVal);
    }
    function setRate(rate) {
      playbackRate = rate;
      if (narration.element) narration.element.playbackRate = rate;
      if (music.element) music.element.playbackRate = rate;
    }

    function canUseMasterClock() {
      return Boolean(narration.element && !audioBlocked && !narration.failed);
    }

    function waitForStartup(signal) {
      const readyVoice = narration.element && waitForStartAudio(narration.element, signal, () => narration.target != null);
      const readyBgm = music.element && !music.element.muted && waitForStartAudio(music.element, signal).catch(error => {
        if (signal.aborted) throw error;
      });
      return Promise.all([readyVoice, readyBgm]);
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
      narration.mount(resolveAudioSource(cfg, isRecord));
      if (narration.element) narration.element.muted = isAllMuted() || !voiceOn;
      music.mount(resolveBgmTrackSpec(cfg, isRecord), readBgmMeta(cfg).loop);
      syncTrackVolumes();
      V._rt.allMuted = isAllMuted();
    }

    function initTracks(cfg, uiCfg, savedPrefs) {
      if (uiCfg.bgmDefault === false && !params.has('bgm')) bgmOn = false;
      applySavedSoundPrefs(savedPrefs, cfg);
      mountTracksFromCfg(cfg);
    }

    function reloadTracks(cfg) {
      audioBlocked = false;
      mountTracksFromCfg(cfg);
      hooks.onSoundUI();
    }

    function retry() {
      narration.retry();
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
        hasAudio: Boolean(narration.element),
        hasBgm: Boolean(music.element),
        rawMuted: muted,
        rawVoiceOn: voiceOn,
        rawBgmOn: bgmOn,
        audioBlocked,
        volume,
        muted: allOff,
        voiceOn: Boolean(narration.element || !music.element) && !allOff && voiceOn,
        bgmOn: Boolean(music.element) && !allOff && bgmOn,
        audioTime: narration.element ? narration.element.currentTime : null,
        drift: narration.element && !narration.element.paused && narration.target == null ? Math.abs(narration.element.currentTime - nowVal) : 0,
        seeking: narration.element ? narration.element.seeking : false,
        targetSeekTime: narration.target,
        readyState: narration.element ? narration.element.readyState : 0,
        audioPaused: narration.element ? narration.element.paused : true,
      };
    }

    return {
      initTracks, reloadTracks, startPlayback, pausePlayback, seekTracks, setRate,
      dispose() { narration.mount(null); music.mount(null); },
      setVolume, setBgm, setVoice, setMuted, toggleVoiceFromMenu, toggleBgmFromMenu,
      syncSceneVolume: syncTrackVolumes, consumeRecentUnlock, unlockBlockedAudio,
      isAllMuted, resolveSoundBtnSpec, canUseMasterClock,
      tickMasterClock: narration.tickMasterClock, syncWithWallClock: music.keepBgmInSync,
      hasBgm: () => Boolean(music.element), hasError: () => narration.failed, retry, getState, waitForStartup,
    };
  };
})(globalThis.V = globalThis.V || {});
