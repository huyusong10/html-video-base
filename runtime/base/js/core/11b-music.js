/* 配乐轨独立处理循环、防漂移、淡入淡出和讲解闪避。 */
(function (V) {
  const { clampUnitVolume } = V._rt.media;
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


  V._rt.factories.createMusic = function (hooks, controls) {
    let bgmAudio = null, bgmPlayPending = false, lastBgmSeekTs = 0;
    let bgmBaseVolume = 1, bgmLoop = true, bgmIsBaked = false, bgmDuckDepth = 0;

    function computeEffectiveBgmVol(refT) {
      if (bgmIsBaked) return clampUnitVolume(bgmBaseVolume * controls.volume(), 1);
      const t = refT != null ? refT : controls.resolveRefTime();
      const sc = hooks.getCurrentScene ? hooks.getCurrentScene() : null;
      const scFactor = resolveSceneBgmFactor(sc);
      const voiceActive = controls.voiceActive();
      const envFactor = computeLiveBgmEnvelope(t, sc, bgmDuckDepth, voiceActive);
      return clampUnitVolume(bgmBaseVolume * controls.volume() * scFactor * envFactor, 1);
    }

    function syncBgmVolumeAt(refT) {
      if (!bgmAudio) return;
      const nextVol = computeEffectiveBgmVol(refT);
      if (Math.abs(bgmAudio.volume - nextVol) > 0.002) {
        try { bgmAudio.volume = nextVol; } catch {}
      }
    }

    function handleBgmPlayErr(err) {
      bgmPlayPending = false;
      if (err && err.name === 'NotAllowedError') controls.markAudioBlocked();
    }

    function safePlayBgm() {
      if (!bgmAudio || !hooks.isPlaying() || bgmAudio.muted || !bgmAudio.paused || bgmPlayPending) return;
      bgmPlayPending = true;
      bgmAudio.playbackRate = controls.rate();
      const owner = bgmAudio;
      const p = owner.play();
      if (p && typeof p.then === 'function') {
        p.then(() => { if (bgmAudio === owner) bgmPlayPending = false; })
          .catch(err => { if (bgmAudio === owner) handleBgmPlayErr(err); });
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
      bgmAudio.muted = controls.muted();
      bgmAudio.playbackRate = controls.rate();
      if (!hooks.isPlaying() || bgmAudio.muted) { bgmAudio.pause(); return; }
      const refT = controls.resolveRefTime();
      if (bgmAudio.readyState >= 1 && !alignBgmToTime(refT, 0.18)) return;
      syncBgmVolumeAt(refT);
      safePlayBgm();
    }

    function keepBgmInSync(masterTime) {
      if (!bgmAudio || controls.muted() || bgmAudio.seeking) return;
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
      el.muted = controls.muted();
      el.addEventListener('loadedmetadata', () => {
        if (bgmAudio !== el) return;
        el._errRetried = false;
        el.playbackRate = controls.rate();
        el.loop = bgmLoop;
        const target = resolveBgmTarget(el, controls.resolveRefTime(), bgmLoop);
        if (target.time > 0.05) { try { el.currentTime = target.time; } catch {} }
        syncBgmVolumeAt(controls.resolveRefTime());
        if (hooks.isPlaying() && !el.muted && el.paused && !target.ended) safePlayBgm();
      });
      el.addEventListener('error', () => handleBgmAudioError(el));
      el.src = spec.src;
      el.load();
      return el;
    }


    function mount(bgmSpec, loop) {
      const previous = bgmAudio;
      bgmAudio = null;
      controls.dispose(previous);
      bgmLoop = loop;
      lastBgmSeekTs = 0;
      bgmPlayPending = false;
      bgmBaseVolume = bgmSpec ? bgmSpec.volume : 1;
      bgmIsBaked = Boolean(bgmSpec && bgmSpec.baked);
      bgmDuckDepth = bgmSpec ? bgmSpec.duck : 0;
      bgmAudio = bgmSpec ? createBgmAudio(bgmSpec) : null;
    }

    return {
      get element() { return bgmAudio; },
      mount, syncBgmVolumeAt, syncBgmPlaybackNow, keepBgmInSync,
      seek(time) { alignBgmToTime(time, 0.02); syncBgmVolumeAt(time); },
    };
  };
})(globalThis.V);
