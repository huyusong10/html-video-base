/* 进度条和章节列表共用时间边界，控件自行保留上次呈现值。 */
(function (V) {
  V._rt.factories.createProgressControls = function ({ S, fn, uiText }, setOpenMenu) {
    const { clamp, h, toggle } = V.u;
    const { fmtTime } = V._rt.ui;
    const ui = {};

    function mountHudTicks(uiCfg) {
      const hudTrack = document.querySelector('#hud .hud-track');
      if (!hudTrack) return;
      hudTrack.querySelectorAll('.hud-tick').forEach(n => n.remove());
      if (!uiCfg.chapterMarks || V.duration <= 0) return;
      fn.chaptersList().forEach((ch, i) => {
        if (i > 0) hudTrack.appendChild(h('i', { class: 'hud-tick', style: `left:${((ch.start / V.duration) * 100).toFixed(3)}%` }));
      });
    }

    function mountTrackMarks(track, uiCfg) {
      if (!track) return;
      track.querySelectorAll('.mark').forEach(n => n.remove());
      if (!uiCfg.chapterMarks || V.duration <= 0) return;
      const refNode = track.querySelector('.thumb');
      fn.chaptersList().forEach((ch, i) => {
        if (i <= 0) return;
        track.insertBefore(h('i', { class: 'mark', style: `left:${((ch.start / V.duration) * 100).toFixed(3)}%` }), refNode);
      });
    }

    function bindTrackHoverHint(track) {
      if (!track) return;
      const tip = track.querySelector('.track-tip');
      track.addEventListener('pointermove', e => {
        if (!tip || V.duration <= 0) return;
        const rect = track.getBoundingClientRect();
        const ratio = clamp((e.clientX - rect.left) / Math.max(1, rect.width));
        const t = ratio * V.duration, ch = fn.activeChapterAt(t);
        tip.textContent = ch ? `${String(ch.index + 1).padStart(2, '0')} ${ch.title}  ${fmtTime(t)}` : fmtTime(t);
        const half = (tip.offsetWidth || 96) / 2;
        tip.style.left = `${Math.round(clamp(ratio * rect.width, half, Math.max(half, rect.width - half)))}px`;
        tip.classList.add('is-show');
      });
      const hideTip = () => { if (tip) tip.classList.remove('is-show'); };
      track.addEventListener('pointerleave', hideTip);
      track.addEventListener('pointercancel', hideTip);
    }

    function buildChapters(bar) {
      const list = bar.querySelector('.chap-list'), trig = bar.querySelector('.chap-trigger');
      ui.chapLabel = bar.querySelector('.chap-cur-txt');
      if (!list || !trig) return;
      ui.lastChapter = -1;
      list.innerHTML = '';
      ui.chapItems = S.catalog.chapters.map((sc, i) => {
        const item = h('button', { type: 'button', class: 'chap-item' }, h('em', null, String(i + 1).padStart(2, '0')), h('span', { class: 'chap-it-title' }, sc.title), h('small', null, fmtTime(sc.start)));
        item.onclick = e => { e.stopPropagation(); setOpenMenu(bar, ''); fn.selectChapter(i); if (!e.detail) trig.focus(); };
        list.appendChild(item);
        return item;
      });
      trig.onclick = e => { e.stopPropagation(); setOpenMenu(bar, bar.dataset.menu === 'chap' ? '' : 'chap'); };
    }

    function bindScrubber(el) {
      if (!el) return;
      el.addEventListener('pointerdown', e => {
        if (S.scrubbing || S.localeLoading) return;
        e.stopPropagation();
        e.preventDefault();
        const startX = e.clientX;
        let dragged = false;
        const toTime = cx => clamp((cx - el.getBoundingClientRect().left) / Math.max(1, el.getBoundingClientRect().width)) * V.duration;
        const gesture = fn.beginScrub(toTime(e.clientX));
        el.setPointerCapture?.(e.pointerId);
        const listeners = new AbortController(), options = { signal: listeners.signal };
        const up = () => {
          listeners.abort();
          if (el.hasPointerCapture?.(e.pointerId)) el.releasePointerCapture(e.pointerId);
          fn.endScrub(S.now, gesture);
        };
        const onEnd = ev => { if (ev.pointerId === e.pointerId) up(); };
        addEventListener('pointermove', ev => {
          if (ev.pointerId !== e.pointerId || (!dragged && Math.abs(ev.clientX - startX) < 3)) return;
          dragged = true;
          fn.previewScrub(toTime(ev.clientX), gesture);
        }, options);
        addEventListener('pointerup', onEnd, options);
        addEventListener('pointercancel', onEnd, options);
        addEventListener('blur', up, options);
        document.addEventListener('visibilitychange', () => { if (document.hidden) up(); }, options);
      });
    }

    function syncProgressUI() {
      const pct = clamp(S.now / V.duration) * 100 + '%';
      if (ui.lastProgress !== pct) {
        ui.fill.style.width = pct;
        if (ui.thumb) ui.thumb.style.left = pct;
        ui.lastProgress = pct;
      }
      const seconds = Math.min(V.duration, Math.round(S.now));
      if (ui.track && ui.lastTrackTime !== seconds) {
        ui.track.setAttribute('aria-valuenow', String(seconds));
        ui.track.setAttribute('aria-valuetext', fmtTime(S.now));
        ui.lastTrackTime = seconds;
      }
    }


    function mountProgress(bar, uiCfg) {
      const track = bar.querySelector('.track');
      ui.track = track;
      track.setAttribute('aria-valuemax', String(V.duration));
      track.onkeydown = e => {
        if (e.ctrlKey || e.metaKey || e.altKey) return;
        const direction = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 }[e.key];
        if (direction) fn.seekDeltaShortcut(direction * (e.shiftKey ? 1 : 5));
        else if (e.key === 'Home' || e.key === 'End') fn.seek(e.key === 'Home' ? 0 : V.duration, true);
        else return;
        e.preventDefault();
      };
      ui.fill = bar.querySelector('.fill');
      ui.thumb = bar.querySelector('.thumb');
      ui.time = bar.querySelector('.time');
      mountTrackMarks(track, uiCfg);
      bindScrubber(track);
      bindTrackHoverHint(track);
    }

    function refreshProgress(uiCfg) {
      ui.track.setAttribute('aria-label', uiText('progressLabel'));
      ui.track.setAttribute('aria-valuemax', String(V.duration));
      mountTrackMarks(ui.track, uiCfg);
    }

    function syncProgress() {
      if (!ui.fill) return;
      syncProgressUI();
      const time = fmtTime(S.now) + ' / ' + fmtTime(V.duration);
      if (!ui.time.dataset.copied && ui.time.textContent !== time) ui.time.textContent = time;
      const curCh = fn.activeChapterAt(S.now), idx = curCh ? curCh.index : V.scenes.indexOf(S.current);
      const title = curCh ? curCh.title : (S.current && S.current.title);
      const chapter = title ? `${String(idx + 1).padStart(2, '0')} ${title}` : '';
      if (ui.chapLabel && ui.chapLabel.textContent !== chapter) ui.chapLabel.textContent = chapter;
      if (ui.chapItems && ui.lastChapter !== idx) {
        ui.chapItems.forEach((it, i) => toggle(it, 'on', i === idx));
        ui.lastChapter = idx;
      }
    }

    // 外部控制模式不创建底栏，舞台仍需独立绑定顶部进度条的拖动手势。
    return { bindScrubber, mountHudTicks, buildChapters, mountProgress, refreshProgress, syncProgress };
  };
})(globalThis.V);
