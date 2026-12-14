/* 音量与音轨菜单独占元素引用，换语言时重新绑定菜单内容。 */
(function (V) {
  V._rt.factories.createSoundMenu = function ({ S, uiText, changed }, { flashOsd, setOpenMenu }) {
    const { clamp, h, toggle } = V.u;
    const { getUiCfg, swapBtnIcon } = V._rt.ui;
    const ui = {};

    function syncVolumeSliderUI(st) {
      const pct = st.muted ? 0 : Math.round(st.volume * 100);
      if (ui.volRange) {
        ui.volRange.value = String(pct);
        ui.volRange.style.setProperty('--vol-pct', pct + '%');
      }
      if (ui.volVal) ui.volVal.textContent = pct + '%';
    }

    function syncSoundLabelsUI(st) {
      if (ui.volRange) ui.volRange.setAttribute('aria-label', uiText('volAria'));
      if (ui.soundVoiceTxt) ui.soundVoiceTxt.textContent = uiText('voiceItem');
      if (ui.soundBgmTxt) ui.soundBgmTxt.textContent = uiText('bgmItem');
      if (ui.soundMuteTxt) ui.soundMuteTxt.textContent = st.hasBgm ? uiText('muteAllItem') : uiText('muteItem');
    }

    function syncSoundMenuUI() {
      if (!S.audioRt) return;
      changed('audio');
      const st = S.audioRt.getState(S.now);
      if (ui.mute) {
        const icons = getUiCfg(V._cfgSnapshot()).icons;
        const [key, label] = S.audioRt.resolveSoundBtnSpec();
        ui.mute.classList.toggle('is-off', st.muted);
        ui.mute.classList.toggle('is-blocked', Boolean(st.audioBlocked && !st.muted));
        ui.mute.dataset.soundMode = key;
        swapBtnIcon(ui.mute, key, icons[key], label);
      }
      syncVolumeSliderUI(st);
      syncSoundLabelsUI(st);
      if (ui.soundVoice) { ui.soundVoice.hidden = !st.hasBgm; toggle(ui.soundVoice, 'on', st.voiceOn); }
      if (ui.soundBgm) { ui.soundBgm.hidden = !st.hasBgm; toggle(ui.soundBgm, 'on', st.bgmOn); }
      if (ui.soundSepBgm) ui.soundSepBgm.hidden = !st.hasBgm;
      if (ui.soundAllMute) toggle(ui.soundAllMute, 'on', st.muted);
    }

    function stepVolumeBy(delta, showOsd = true) {
      if (!S.audioRt) return;
      const cur = S.audioRt.getState(S.now);
      const base = cur.muted && cur.volume <= 0.001 ? 0 : cur.volume;
      const next = Math.round(clamp(base + delta, 0, 1) * 100) / 100;
      S.audioRt.setVolume(next);
      if (!showOsd) return;
      const pct = Math.round(next * 100);
      flashOsd(pct <= 0 ? uiText('osdMutedZero') : uiText('osdVol', { pct }));
    }

    function bindVolumeWheel(el) {
      if (!el || el._wheelBound) return;
      el._wheelBound = true;
      el.addEventListener('wheel', e => {
        if (!e.deltaY) return;
        e.preventDefault();
        e.stopPropagation();
        stepVolumeBy(e.deltaY < 0 ? 0.05 : -0.05, true);
      }, { passive: false });
    }

    function positionSoundMenu(bar) {
      if (!ui.soundMenu || !ui.mute || !bar) return;
      const barRect = bar.getBoundingClientRect(), btnRect = ui.mute.getBoundingClientRect();
      if (!barRect.width || !btnRect.width) return;
      const menuW = ui.soundMenu.offsetWidth || 176;
      const center = btnRect.left - barRect.left + btnRect.width / 2;
      ui.soundMenu.style.left = Math.round(clamp(center - menuW / 2, 8, Math.max(8, barRect.width - menuW - 8))) + 'px';
    }

    function buildSoundMenu(bar) {
      ui.mute?.setAttribute('aria-label', uiText('soundLabel'));
      const menu = bar.querySelector('.sound-menu');
      ui.soundMenu = menu;
      if (!menu) return;
      menu.innerHTML = '';
      ui.volRange = h('input', { class: 'sound-vol-range', type: 'range', min: '0', max: '100', step: '1', value: '100', 'aria-label': uiText('volAria') });
      ui.volVal = h('span', { class: 'sound-vol-val' }, '100%');
      const volRow = h('div', { class: 'sound-vol-row' }, ui.volRange, ui.volVal);
      volRow.onclick = e => e.stopPropagation();
      ui.volRange.oninput = () => V.player.audio.setVolume(Number(ui.volRange.value) / 100);
      ui.soundVoiceTxt = h('span', null, uiText('voiceItem'));
      ui.soundBgmTxt = h('span', null, uiText('bgmItem'));
      ui.soundVoice = h('div', { class: 'sound-item', 'data-sound': 'voice' }, ui.soundVoiceTxt, h('i', null, '✓'));
      ui.soundBgm = h('div', { class: 'sound-item', 'data-sound': 'bgm' }, ui.soundBgmTxt, h('i', null, '✓'));
      ui.soundSepBgm = h('div', { class: 'sound-sep' });
      ui.soundMuteTxt = h('span', null, uiText('muteAllItem'));
      ui.soundAllMute = h('div', { class: 'sound-item', 'data-sound': 'mute' }, ui.soundMuteTxt, h('i', null, '✓'));
      ui.soundVoice.onclick = e => { e.stopPropagation(); V.player.audio.toggleVoice(); };
      ui.soundBgm.onclick = e => { e.stopPropagation(); V.player.audio.toggleBgm(); };
      ui.soundAllMute.onclick = e => { e.stopPropagation(); S.audioRt.setMuted(!S.audioRt.isAllMuted()); };
      menu.append(volRow, h('div', { class: 'sound-sep' }), ui.soundVoice, ui.soundBgm, ui.soundSepBgm, ui.soundAllMute);
      bindVolumeWheel(menu);
      syncSoundMenuUI();
    }


    function mountMute(bar) {
      ui.mute = bar.querySelector('[data-act=mute]');
      bindVolumeWheel(ui.mute);
      ui.mute.onclick = e => {
        e.stopPropagation();
        if (S.audioRt && S.audioRt.consumeRecentUnlock && S.audioRt.consumeRecentUnlock()) {
          flashOsd(uiText('osdVol', { pct: Math.round(S.audioRt.getState(S.now).volume * 100) }));
          return;
        }
        setOpenMenu(bar, bar.dataset.menu === 'sound' ? '' : 'sound');
      };
    }

    return {
      syncSoundMenuUI, buildSoundMenu, stepVolumeBy, bindVolumeWheel, positionSoundMenu, mountMute,
      contains: target => ui.mute?.contains(target) || ui.soundMenu?.contains(target),
      isVolumeRange: target => target === ui.volRange,
    };
  };
})(globalThis.V);
