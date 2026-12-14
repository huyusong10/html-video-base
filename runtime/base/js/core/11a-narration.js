/* 讲解轨持有主时钟、待应用寻道和卡顿恢复。切换轨道后旧元素与异步回调失效。 */
(function (V) {
  V._rt.factories.createNarration = function (hooks, controls) {
    let audio = null, masterSource = null, audioFailed = false;
    let playPending = false, playPendingTs = 0, targetSeekTime = null;
    let lastAudioSample = -1, lastAudioMoveTs = 0, lastRecoverTs = 0;

    function safePlayAudio() {
      if (!audio || !hooks.isPlaying() || !audio.paused) return;
      const nowTs = performance.now();
      if (playPending && nowTs - playPendingTs < 1500) return;
      playPending = true;
      playPendingTs = nowTs;
      audio.playbackRate = controls.rate();
      const owner = audio;
      const p = owner.play();
      if (p && typeof p.then === 'function') {
        p.then(() => {
          if (audio !== owner) return;
          playPending = false;
          lastAudioMoveTs = performance.now();
          controls.unblock();
        }).catch(err => {
          if (audio !== owner) return;
          playPending = false;
          if (err && err.name === 'NotAllowedError') controls.markAudioBlocked();
        });
      } else {
        playPending = false;
      }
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

    function seek(nowVal) {
      if (!audio) return;
      lastAudioMoveTs = performance.now();
      if (audio.readyState >= 1) {
        try { audio.currentTime = nowVal; targetSeekTime = null; } catch { targetSeekTime = nowVal; }
      } else {
        targetSeekTime = nowVal;
      }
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
      if (!audio || controls.blocked() || nowTs - lastRecoverTs < 2200) return;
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
        if (cur != null) controls.syncMusic(cur);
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
      if (!hooks.isRecord) hooks.onSoundUI();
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
        el.playbackRate = controls.rate();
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


    function mount(src, target = null) {
      const previous = audio;
      audio = null;
      controls.dispose(previous);
      masterSource = src;
      audioFailed = playPending = false;
      lastAudioSample = -1;
      lastAudioMoveTs = lastRecoverTs = 0;
      targetSeekTime = target;
      if (src) audio = createMasterAudio(src);
    }

    return {
      get element() { return audio; },
      get target() { return targetSeekTime; },
      get failed() { return audioFailed; },
      mount, seek, tickMasterClock,
      retry() { if (audioFailed && masterSource) mount(masterSource, hooks.getNow()); },
      start() {
        if (audio?.readyState >= 1) syncAudioBeforePlay();
        // 元数据未到时由当前元素已注册的 loadedmetadata 处理，避免旧元素触发新轨播放。
      },
    };
  };
})(globalThis.V);
