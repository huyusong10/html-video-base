/* core/13c-player-chrome.js · 控制栏 DOM、自定义按钮/下载入口、章节/倍速/声音/字幕菜单、进度条拖放与 OSD */
(function (V) {
  V._rt.factories.createPlayerChrome = function (ctx) {
    const { S, fn, ui, sandboxState, RECORD, uiText } = ctx;
    const { h, toggle } = V.u;
    const rt = V._rt;
    const { getUiCfg, makeCtrlIcon, swapBtnIcon, fmtRate } = rt.ui;

    const sound = rt.factories.createSoundMenu(ctx, { flashOsd, setOpenMenu });
    const { syncSoundMenuUI, stepVolumeBy, bindVolumeWheel, positionSoundMenu, buildSoundMenu, isVolumeRange } = sound;
    const { bindScrubber, mountHudTicks, buildChapters, mountProgress, refreshProgress, syncProgress } = rt.factories.createProgressControls(ctx, setOpenMenu);

    function buildCustomControlBtn(c, pos, uiCfg) {
      if (typeof c.render === 'function') return c.render(h, V);
      const title = fn.controlLabel(c);
      if (c.icon) {
        const cls = pos === 'right' ? 'ctrl-rbtn ctrl-icon-btn' : 'ctrl-icon-btn';
        return h('button', { class: cls, 'data-custom-ctrl': c.id || '', title, 'aria-label': title }, makeCtrlIcon(uiCfg.icons[c.icon] || c.icon));
      }
      return h('button', { 'data-custom-ctrl': c.id || '', title }, c.labelKey ? title : (c.label || c.id || ''));
    }

    function renderCustomControls(pos, uiCfg) {
      return V.controls.filter(c => (c.position || 'right') === pos).map(c => {
        const btn = buildCustomControlBtn(c, pos, uiCfg);
        if (typeof c.run === 'function') btn.addEventListener('click', () => fn.runAction ? fn.runAction(c.id) : V.player.actions.run(c.id));
        else if (typeof c.onClick === 'function') btn.addEventListener('click', e => c.onClick(e, V));
        c._el = btn;
        return btn;
      });
    }

    function addPptxDownload(bar, cfg, uiCfg) {
      const items = S.downloads.read().items.filter(item => item.id !== 'offline');
      const byMode = new Map(items.map(item => [item.id, item]));
      const modes = [...byMode.keys()];
      if (!modes.length) return;
      const icon = () => makeCtrlIcon(uiCfg.icons.download);
      const label = uiText('downloadPptx');
      const fileAttrs = mode => ({ href: byMode.get(mode).href, download: byMode.get(mode).filename });
      const optionLabel = mode => uiText(mode === 'image' ? 'downloadPptxImage' : 'downloadPptxEditable');
      const fullButton = bar.querySelector('[data-act="full"]');
      if (modes.length === 1) {
        const title = modes[0] === 'image' ? label : `${label}（${optionLabel(modes[0])}）`;
        bar.insertBefore(h('a', { ...fileAttrs(modes[0]), class: 'ctrl-rbtn ctrl-icon-btn ctrl-pptx-download', title, 'aria-label': title }, icon()), fullButton);
        return;
      }
      const trigger = h('button', { type: 'button', class: 'ctrl-rbtn ctrl-icon-btn', 'data-act': 'pptx-menu', title: label, 'aria-label': label, 'aria-expanded': 'false' }, icon());
      trigger.onclick = () => setOpenMenu(bar, bar.dataset.menu === 'pptx' ? '' : 'pptx');
      const links = modes.map(mode => {
        const link = h('a', { ...fileAttrs(mode), class: 'pptx-download-option', 'data-pptx-mode': mode }, optionLabel(mode));
        link.onclick = () => setOpenMenu(bar, '');
        return link;
      });
      bar.insertBefore(h('div', { class: 'pptx-wrap' }, trigger, h('div', { class: 'pptx-menu' }, links)), fullButton);
    }

    function addOfflinePackDownload(bar, uiCfg) {
      if (!S.downloads.read().items.some(item => item.id === 'offline')) return;
      const fullButton = bar.querySelector('[data-act="full"]');
      const btn = h('button', { type: 'button', class: 'ctrl-rbtn ctrl-icon-btn ctrl-offline-download', 'data-act': 'offline-pack' }, makeCtrlIcon(uiCfg.icons.download));
      function sync() {
        const { status, percent } = S.downloads.read();
        const busy = status === 'running';
        btn.title = busy ? uiText('offlinePacking', { pct: percent }) : uiText('downloadOfflinePack');
        btn.setAttribute('aria-label', btn.title);
        if (busy) btn.setAttribute('aria-busy', 'true');
        else btn.removeAttribute('aria-busy');
        btn.style.opacity = busy ? '0.65' : '';
      }
      sync();
      ui.stopDownloadSync = V.player.downloads.subscribe(sync);
      btn.onclick = async e => {
        e.stopPropagation();
        if (S.downloads.read().status === 'running') { S.downloads.cancel(); return; }
        try { await S.downloads.start('offline'); flashOsd(uiText('offlineDone'), 1400); }
        catch (error) {
          if (error.name !== 'AbortError') console.error(error);
          flashOsd(uiText(error.name === 'AbortError' ? 'offlineCancelled' : 'offlineFailed'), 1400);
        }
      };
      bar.insertBefore(btn, fullButton);
    }

    function buildControlsBar(cfg, uiCfg) {
      const homeTitle = cfg.homeLabel || uiText('home');
      const homeLink = !cfg.homeUrl ? null : h('a', { class: 'ctrl-home ctrl-icon-btn', href: cfg.homeUrl, title: homeTitle, 'aria-label': homeTitle }, makeCtrlIcon(uiCfg.icons.home));
      const rateLabel = uiText('rate', { rate: '1.0x' });
      const rateWrap = uiCfg.rate
        ? h('div', { class: 'rate-wrap' },
            h('button', { class: 'ctrl-rbtn ctrl-icon-btn rate-trigger', 'data-act': 'rate', title: rateLabel, 'aria-label': rateLabel }, makeCtrlIcon(uiCfg.icons.rate)),
            h('div', { class: 'rate-menu' }))
        : null;
      const webLabel = uiText('webEnter');
      const pptBtn = cfg.ppt ? h('button', { class: 'ctrl-rbtn ctrl-icon-btn', 'data-act': 'to-ppt', title: uiText('switchToPpt'), 'aria-label': uiText('switchToPpt') }, makeCtrlIcon(uiCfg.icons.pptMode)) : null;
      const webFullBtn = uiCfg.webFull ? h('button', { class: 'ctrl-rbtn ctrl-icon-btn', 'data-act': 'webfull', title: webLabel, 'aria-label': webLabel }, makeCtrlIcon(uiCfg.icons.webEnter)) : null;
      const playLabel = uiText('play'), subsLabel = uiText('subtitles'), fullLabel = uiText('fullEnter');
      return h('div', { id: 'controls', 'data-interactive': '1' },
        homeLink,
        h('button', { class: 'ctrl-icon-btn', 'data-act': 'play', 'data-state': 'paused', 'aria-pressed': 'false', title: playLabel, 'aria-label': playLabel }, makeCtrlIcon(uiCfg.icons.play)),
        ...renderCustomControls('left', uiCfg),
        h('span', { class: 'time' }, '0:00'),
        h('div', { class: 'track', role: 'slider', tabindex: '0', 'aria-label': uiText('progressLabel'), 'aria-valuemin': '0' }, h('div', { class: 'fill' }), h('i', { class: 'thumb' }), h('div', { class: 'track-tip' })),
        h('div', { class: 'chap-wrap' },
          h('button', { class: 'chap-trigger', 'data-act': 'chap', title: uiText('chapTrigger') }, h('span', { class: 'chap-cur-txt' }), h('i', { class: 'chap-caret' }, makeCtrlIcon(uiCfg.icons.chapCaret))),
          h('div', { class: 'chap-menu' }, h('div', { class: 'chap-menu-hd' }, uiText('chapHeader')), h('div', { class: 'chap-list' }))),
        ...renderCustomControls('right', uiCfg),
        rateWrap,
        h('div', { class: 'lang-wrap', hidden: true },
          h('button', { type: 'button', class: 'ctrl-rbtn ctrl-icon-btn lang-trigger', 'data-act': 'lang', 'aria-expanded': 'false' },
            makeCtrlIcon(uiCfg.icons.lang)),
          h('div', { class: 'lang-menu' })),
        h('div', { class: 'subs-wrap' },
          h('button', { class: 'ctrl-rbtn ctrl-icon-btn', 'data-act': 'subs', type: 'button', title: subsLabel, 'aria-label': subsLabel,
            'aria-controls': 'subtitle-settings', 'aria-expanded': 'false' }, makeCtrlIcon(uiCfg.icons.subsOn)),
          h('div', { id: 'subtitle-settings', class: 'subs-menu', role: 'group', inert: true })),
        h('button', { class: 'ctrl-rbtn ctrl-icon-btn', 'data-act': 'mute', title: uiText('soundOnTip', { pct: 100 }), 'aria-label': uiText('soundLabel') }, makeCtrlIcon(uiCfg.icons.volumeOn)),
        h('div', { class: 'sound-menu' }),
        pptBtn, webFullBtn,
        h('button', { class: 'ctrl-rbtn ctrl-icon-btn', 'data-act': 'full', title: fullLabel, 'aria-label': fullLabel }, makeCtrlIcon(uiCfg.icons.fullEnter)));
    }

    function syncStartHint(cfg) {
      if (!ui.startHint) return;
      const hintKey = S.ended ? 'replay' : 'play';
      const label = cfg.startHint || uiText(hintKey);
      swapBtnIcon(ui.startHint, hintKey, getUiCfg(cfg).icons[hintKey], label);
      ui.startHint.hidden = !fn.stageInput('stageClick') && !cfg.startHint;
    }

    function syncBufferingText() {
      if (!ui.bufferingText) return;
      const hasProgress = !S.bufferingError && S.buffering && typeof S.loadingProgress === 'number';
      if (ui.buffering) {
        if (hasProgress) {
          const pct = Math.round(S.loadingProgress * 100);
          ui.buffering.dataset.hasProgress = '1';
          ui.buffering.style.setProperty('--buf-progress', `${pct}%`);
          ui.buffering.style.setProperty('--buf-progress-ratio', String(S.loadingProgress));
        } else {
          delete ui.buffering.dataset.hasProgress;
          ui.buffering.style.removeProperty('--buf-progress');
          ui.buffering.style.removeProperty('--buf-progress-ratio');
        }
      }
      if (S.bufferingError) ui.bufferingText.textContent = uiText(rt.loading ? 'loadingFailed' : S.bufferingError);
      else if (S.buffering) {
        const base = uiText(rt.loading ? 'loading' : 'buffering');
        if (hasProgress) {
          const pct = Math.round(S.loadingProgress * 100);
          ui.bufferingText.textContent = S.loadingLabel ? `${base} ${pct}% (${S.loadingLabel})` : `${base} ${pct}%`;
        } else ui.bufferingText.textContent = base;
      } else ui.bufferingText.textContent = '';
    }

    function scheduleUiHide(ms) {
      if (S.externalControls) return;
      clearTimeout(S.idleTimer);
      S.idleTimer = setTimeout(() => document.body.classList.remove('ui-active'), ms);
    }

    function flashUi(ms = 1500) {
      if (S.externalControls) return;
      // 仅在页面标签不可见时跳过唤醒，防止调试工具失焦导致鼠标移入控制栏无法亮起
      if (document.hidden) return;
      document.body.classList.add('ui-active');
      scheduleUiHide(ms);
    }

    function flashOsd(text, ms = 680) {
      const uiCfg = getUiCfg(V._cfgSnapshot());
      if (RECORD || !uiCfg.osd || !ui.osd || !text) return;
      ui.osd.textContent = text;
      ui.osd.classList.add('is-show');
      clearTimeout(S.osdTimer);
      S.osdTimer = setTimeout(() => { if (ui.osd) ui.osd.classList.remove('is-show'); }, ms);
    }
    V.flashOsd = flashOsd;

    function restoreMenuFocus(bar, menu) {
      const trigger = {
        chap: '.chap-trigger', rate: '.rate-trigger', lang: '.lang-trigger',
        sound: '[data-act=mute]', subs: '[data-act=subs]', pptx: '[data-act=pptx-menu]',
      }[menu];
      if (trigger) bar.querySelector(trigger)?.focus();
    }

    const MENU_OPEN_CLASSES = [['chap', 'chap-open'], ['rate', 'rate-open'], ['lang', 'lang-open'], ['sound', 'sound-open']];

    function syncMenuExpandedAttrs(bar, mode) {
      bar.querySelector('.lang-trigger')?.setAttribute('aria-expanded', String(mode === 'lang'));
      bar.querySelector('[data-act="pptx-menu"]')?.setAttribute('aria-expanded', String(mode === 'pptx'));
      ui.subs?.setAttribute('aria-expanded', String(mode === 'subs'));
      if (ui.subsMenu) ui.subsMenu.inert = mode !== 'subs';
    }

    function setOpenMenu(bar, which, restoreFocus = false) {
      if (!bar) return;
      const prev = bar.dataset.menu || '', mode = which || '';
      if (restoreFocus) restoreMenuFocus(bar, prev);
      if (mode === 'sound') positionSoundMenu(bar);
      bar.dataset.menu = mode;
      bar.classList.toggle('menu-open', Boolean(mode));
      for (const [k, cls] of MENU_OPEN_CLASSES) bar.classList.toggle(cls, mode === k);
      syncMenuExpandedAttrs(bar, mode);
      document.body.classList.toggle('menu-open', Boolean(mode));
      if (prev && !mode) {
        const ae = document.activeElement;
        if (ae && bar.contains(ae) && ae.tagName === 'INPUT') ae.blur();
        scheduleUiHide(getUiCfg(V._cfgSnapshot()).idleHideDelay);
      }
    }

    function syncRateMenuSelection() {
      if (!ui.rateItems) return;
      ui.rateItems.forEach(({ el, rate }) => toggle(el, 'on', Math.abs(rate - S.playbackRate) < 0.01));
    }

    function syncRateBtnUI() {
      if (!ui.rate) return;
      const isNormal = Math.abs(S.playbackRate - 1) < 0.01;
      const txt = fmtRate(S.playbackRate), label = uiText('rate', { rate: txt });
      ui.rate.classList.toggle('on', !isNormal);
      ui.rate.classList.toggle('ctrl-icon-btn', isNormal);
      if (isNormal) { swapBtnIcon(ui.rate, 'rate', getUiCfg(V._cfgSnapshot()).icons.rate, label); return; }
      ui.rate.title = label;
      ui.rate.setAttribute('aria-label', label);
      if (ui.rate._icoKey !== txt) { ui.rate._icoKey = txt; ui.rate.textContent = txt; }
    }

    function buildRateMenu(bar, uiCfg) {
      const menu = bar.querySelector('.rate-menu'), trig = bar.querySelector('.rate-trigger');
      if (!menu || !trig) return;
      menu.innerHTML = '';
      ui.rateItems = uiCfg.rates.map(r => {
        const el = h('button', { type: 'button', class: 'rate-item' }, h('span', null, fmtRate(r)), h('i', null, '✓'));
        el.onclick = e => { e.stopPropagation(); V.player.speed.setRate(r); setOpenMenu(bar, ''); if (!e.detail) trig.focus(); };
        menu.appendChild(el);
        return { el, rate: r };
      });
      syncRateMenuSelection();
      trig.onclick = e => { e.stopPropagation(); setOpenMenu(bar, bar.dataset.menu === 'rate' ? '' : 'rate'); };
    }

    function syncLangTriggerUI(bar, trig, activeEntry) {
      if (!trig) return;
      const langTitle = `${uiText('language')}：${activeEntry.label}`;
      trig.title = langTitle;
      trig.setAttribute('aria-label', langTitle);
      trig.onclick = e => { e.stopPropagation(); setOpenMenu(bar, bar.dataset.menu === 'lang' ? '' : 'lang'); };
    }

    function renderLangMenuItems(bar, menu, trig, locales, active) {
      if (!menu) return;
      menu.innerHTML = '';
      ui.langItems = locales.map(entry => {
        const el = h('button', { type: 'button', class: 'lang-item' + (entry.code.toLowerCase() === active ? ' on' : ''), 'data-lang': entry.code }, h('span', null, entry.label), h('i', null, '✓'));
        el.onclick = e => { e.stopPropagation(); setOpenMenu(bar, ''); fn.setLang(entry.code); if (!e.detail) trig?.focus(); };
        menu.appendChild(el);
        return { el, code: entry.code };
      });
    }

    // 多语言切换复用标准图标按钮尺寸，点击居中弹出语言选项列表
    function buildLangMenu(bar) {
      const wrap = bar?.querySelector('.lang-wrap');
      if (!wrap) return;
      const trig = wrap.querySelector('.lang-trigger'), menu = wrap.querySelector('.lang-menu');
      const locales = V.getAvailableLocales?.() || [];
      if (locales.length <= 1) {
        wrap.hidden = true;
        if (menu) menu.innerHTML = '';
        ui.langItems = [];
        return;
      }
      wrap.hidden = false;
      const active = (V.getActiveLang?.() || V.getBaseLang?.() || '').toLowerCase();
      const activeEntry = locales.find(e => e.code.toLowerCase() === active) || locales[0];
      syncLangTriggerUI(bar, trig, activeEntry);
      renderLangMenuItems(bar, menu, trig, locales, active);
    }

    function bindMenuAutoClose(bar) {
      const wrapSels = ['.chap-wrap', '.rate-wrap', '.lang-wrap', '.pptx-wrap', '.subs-wrap'];
      addEventListener('pointerdown', e => {
        const inMenuWrap = wrapSels.some(sel => bar.querySelector(sel)?.contains(e.target));
        const inSound = sound.contains(e.target);
        if (!inMenuWrap && !inSound) setOpenMenu(bar, '');
      });
    }

    function syncStageHintBtn(icons) {
      if (!ui.startHint) return;
      const hintKey = S.ended ? 'replay' : 'play';
      swapBtnIcon(ui.startHint, hintKey, icons[hintKey], uiText(hintKey));
    }

    function syncPlayBtnUI() {
      if (!ui.play) return;
      const state = S.playing ? 'playing' : (S.ended ? 'ended' : 'paused');
      const key = S.playing ? 'pause' : (S.ended ? 'replay' : 'play');
      const label = uiText(key), icons = getUiCfg(V._cfgSnapshot()).icons;
      syncStageHintBtn(icons);
      if (ui.play.dataset.state === state && ui.play.getAttribute('aria-label') === label && ui.play._playIcon === icons[key]) return;
      ui.play._playIcon = icons[key];
      ui.play.dataset.state = state;
      ui.play.setAttribute('aria-pressed', String(S.playing));
      swapBtnIcon(ui.play, key, icons[key], label);
    }

    function syncSubsBtnUI() {
      if (!ui.subs) return;
      const icons = getUiCfg(V._cfgSnapshot()).icons, key = S.showSubs ? 'subsOn' : 'subsOff';
      ui.subs.classList.toggle('is-off', !S.showSubs);
      ui.subsToggle.checked = S.showSubs;
      swapBtnIcon(ui.subs, key, icons[key], uiText('subtitles'));
    }

    function subtitleItem(input, label) {
      return h('label', { class: 'sound-item' }, input, h('span', null, uiText(label)), h('i', { 'aria-hidden': 'true' }, '✓'));
    }

    function subtitleOptions(key, label, options) {
      const chosen = rt.subtitlesRuntime.getAppearance()[key];
      const fields = options.map(([value, text]) => {
        const input = h('input', { type: 'radio', name: `subtitle-${key}`, value, checked: value === chosen });
        input.onchange = () => fn.setSubtitleAppearance({ [key]: value });
        return subtitleItem(input, text);
      });
      return h('fieldset', null, h('legend', null, uiText(label)), h('div', { class: 'subs-options' }, fields));
    }

    function buildSubsMenu() {
      ui.subsToggle = h('input', { type: 'checkbox', checked: S.showSubs });
      ui.subsToggle.onchange = () => V.player.subtitles.setVisible(ui.subsToggle.checked);
      ui.subsMenu.setAttribute('aria-label', uiText('subtitleSettings'));
      ui.subsMenu.replaceChildren(
        subtitleItem(ui.subsToggle, 'subtitleShow'),
        h('div', { class: 'sound-sep' }),
        subtitleOptions('size', 'subtitleSize', [['small', 'subtitleSmall'], ['medium', 'subtitleMedium'], ['large', 'subtitleLarge']]),
        h('div', { class: 'sound-sep' }),
        subtitleOptions('align', 'subtitleAlign', [['center', 'subtitleCenter'], ['left', 'subtitleLeft']]));
    }

    function buildSubsMenuSelection(value) {
      for (const input of ui.subsMenu.querySelectorAll('input[type="radio"]')) {
        input.checked = input.value === value[input.name.slice('subtitle-'.length)];
      }
    }

    function buildPptUI(cfg, uiCfg) {
      const bar = ui.bar;
      addPptxDownload(bar, cfg, uiCfg);
      addOfflinePackDownload(bar, uiCfg);
      buildLangMenu(bar);
      ui.webfull = bar.querySelector('[data-act=webfull]');
      ui.full = bar.querySelector('[data-act=full]');
      S.pptRt.init(bar);
      if (ui.webfull) ui.webfull.onclick = () => fn.setWebFull(!S.webFull);
      if (ui.full) ui.full.onclick = fn.toggleOsFull;
    }

    function buildUI(uiCfg) {
      const bar = ui.bar;
      mountProgress(bar, uiCfg);
      ui.play = bar.querySelector('[data-act=play]');
      ui.rate = bar.querySelector('[data-act=rate]');
      ui.subs = bar.querySelector('[data-act=subs]');
      ui.subsMenu = bar.querySelector('.subs-menu');
      sound.mountMute(bar);
      ui.toPpt = bar.querySelector('[data-act=to-ppt]');
      ui.webfull = bar.querySelector('[data-act=webfull]');
      ui.full = bar.querySelector('[data-act=full]');

      ui.play.onclick = () => (S.playing ? V.player.playback.pause() : V.player.playback.play());
      buildChapters(bar);
      buildRateMenu(bar, uiCfg);
      buildLangMenu(bar);
      buildSubsMenu();
      ui.subs.onclick = () => setOpenMenu(bar, bar.dataset.menu === 'subs' ? '' : 'subs');
      buildSoundMenu(bar);
      bindMenuAutoClose(bar);

      syncRateBtnUI();
      syncSubsBtnUI();
      syncSoundMenuUI();
      if (ui.toPpt) ui.toPpt.onclick = e => { e.stopPropagation(); V.player.presentation.setMode('ppt'); };
      addOfflinePackDownload(bar, uiCfg);
      if (ui.webfull) ui.webfull.onclick = () => fn.setWebFull(!S.webFull);
      ui.full.onclick = fn.toggleOsFull;
      if (fn.stageInput('shortcuts')) fn.bindKeyboard(bar);
    }

    function updateUI() {
      if (V.pptMode && S.pptRt) { S.pptRt.syncUI(); return; }
      if (!ui.play) return;
      syncProgress();
      syncPlayBtnUI();
      V.controls.forEach(c => { if (typeof c.sync === 'function') c.sync(c._el, V); });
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
      if (ui.toPpt) {
        const pt = uiText('switchToPpt');
        ui.toPpt.title = pt;
        ui.toPpt.setAttribute('aria-label', pt);
      }
    }

    function refreshDownloads(bar, cfg, uiCfg) {
      ui.stopDownloadSync?.();
      for (const el of bar.querySelectorAll('.ctrl-pptx-download,.pptx-wrap,.ctrl-offline-download')) el.remove();
      if (V.pptMode) addPptxDownload(bar, cfg, uiCfg);
      addOfflinePackDownload(bar, uiCfg);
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
      mountHudTicks(uiCfg);
      if (ui.retry) ui.retry.textContent = uiText('retryPlayback');
      syncBufferingText();
      if (sandboxState.txtEl && !sandboxState.active) sandboxState.txtEl.textContent = uiText('sandboxActive');
      if (sandboxState.backEl) sandboxState.backEl.textContent = uiText('sandboxBack');
      syncStartHint(cfg);
      if (RECORD) return;
      const bar = ui.bar;
      if (!bar) return;
      refreshDownloads(bar, cfg, uiCfg);
      refreshActionLabels();
      buildLangMenu(bar);
      if (V.pptMode && S.pptRt) {
        S.pptRt.refreshChrome(cfg, uiCfg);
        syncSubsBtnUI();
        fn.syncFullUI();
        return;
      }
      syncStaticBarLabels(bar, cfg);
      refreshProgress(uiCfg);
      buildRateMenu(bar, uiCfg);
      buildChapters(bar);
      buildSoundMenu(bar);
      buildSubsMenu();
      syncRateBtnUI();
      syncSubsBtnUI();
      fn.syncFullUI();
    }

    function observeChrome(player) {
      // 与宿主使用同一个提交后的快照。等待、取消或回滚时，不能用尚未生效的语言重建菜单。
      let lang = player.locale.getSnapshot().code;
      return player.locale.subscribe(({ code, pending }) => {
        if (pending || code === lang) return;
        lang = code;
        const cfg = V.getCfg();
        refreshLocalizedChrome(cfg, getUiCfg(cfg));
      });
    }

    function syncSpeed() {
      syncRateBtnUI();
      syncRateMenuSelection();
    }

    Object.assign(fn, {
      renderCustomControls, observeChrome, buildControlsBar, syncStartHint,
      syncBufferingText, scheduleUiHide, flashUi, flashOsd, syncSoundMenuUI, stepVolumeBy,
      positionSoundMenu, setOpenMenu, syncSpeed, bindScrubber, mountHudTicks,
      bindMenuAutoClose, isVolumeRange, syncSubsBtnUI, buildSubsMenuSelection, buildPptUI, buildUI, updateUI,
    });
  };
})(globalThis.V = globalThis.V || {});
