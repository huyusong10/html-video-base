/* 此组件只依赖公开能力，同一份代码也可以直接接收 await V.whenPlayerReady()。 */
export function mountToolbar(root, player, status) {
  const doc = root.ownerDocument;
  const stops = [], labels = [];
  const events = new AbortController();
  let active = true, dragging = false, searchVersion = 0;
  let locale = player.locale.getSnapshot();

  function node(tag, parent = root) {
    const el = doc.createElement(tag);
    parent.append(el);
    return el;
  }
  function listen(el, type, fn) {
    el.addEventListener(type, event => {
      try { Promise.resolve(fn(event)).catch(report); } catch (error) { report(error); }
    }, { signal: events.signal });
  }
  function report(error) {
    if (active && error.name !== 'AbortError') status.textContent = error.message;
  }
  function text(key) { return locale.strings[key] || key; }
  function label(el, key, attr) {
    const update = () => {
      if (attr) el.setAttribute(attr, text(key));
      else el.textContent = text(key);
    };
    labels.push(update);
    update();
  }
  function watch(group, fn) {
    fn(group.getSnapshot());
    stops.push(group.subscribe(() => fn(group.getSnapshot())));
  }
  function button(key, fn, parent = root) {
    const el = node('button', parent);
    el.type = 'button';
    if (key) label(el, key);
    listen(el, 'click', fn);
    return el;
  }
  function field(tag, key, parent) {
    const wrap = node('label', parent);
    label(node('span', wrap), key);
    return node(tag, wrap);
  }
  function select(key, change, parent) {
    const el = field('select', key, parent);
    listen(el, 'change', () => change(el.value));
    return el;
  }
  function options(el, items, selected) {
    el.replaceChildren(...items.map(([value, title]) => new Option(title, value)));
    el.value = selected;
  }
  function check(key, fn, parent) {
    const el = field('input', key, parent);
    el.type = 'checkbox';
    listen(el, 'change', () => fn(el.checked));
    return el;
  }
  function time(t) {
    const seconds = Math.max(0, Math.floor(t));
    return Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
  }

  const play = button(null, () => {
    const st = player.playback.getSnapshot();
    if (st.playRequested) return player.playback.pause();
    return st.ended ? player.playback.replay() : player.playback.play();
  });
  const timeline = node('input');
  timeline.type = 'range';
  timeline.step = 'any';
  timeline.dataset.position = '';
  label(timeline, 'progressLabel', 'aria-label');
  const marks = node('datalist');
  marks.id = 'chapters-' + Math.random().toString(36).slice(2);
  timeline.setAttribute('list', marks.id);
  const timeLabel = node('output');
  timeLabel.dir = 'ltr';
  listen(timeline, 'pointermove', e => {
    const rect = timeline.getBoundingClientRect();
    const fraction = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
    const at = fraction * player.timeline.getSnapshot().duration;
    const chapter = player.chapters.getSnapshot().items.find(item => at < item.start + item.duration);
    timeline.title = [chapter?.title, time(at)].filter(Boolean).join(' · ');
  });
  function endDrag() {
    if (!dragging) return;
    dragging = false;
    return player.timeline.endScrub(timeline.valueAsNumber);
  }
  listen(timeline, 'pointerdown', e => {
    if (dragging) return;
    dragging = true;
    timeline.setPointerCapture(e.pointerId);
    return Promise.resolve(player.timeline.beginScrub(timeline.valueAsNumber)).catch(error => { dragging = false; throw error; });
  });
  listen(timeline, 'input', () => dragging ? player.timeline.previewScrub(timeline.valueAsNumber) : player.timeline.seek(timeline.valueAsNumber));
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) listen(timeline, type, endDrag);
  listen(doc.defaultView, 'blur', endDrag);
  listen(doc, 'visibilitychange', () => { if (doc.hidden) return endDrag(); });

  const chapters = select('chapHeader', value => player.chapters.select(Number(value)));
  const previous = button('previousPage', () => player.presentation.previous());
  const pageLabel = node('output');
  const next = button('nextPage', () => player.presentation.next());
  const rate = select('playbackRate', value => player.speed.setRate(Number(value)));
  const lang = select('language', code => player.locale.setLanguage(code));
  const mode = button(null, () => player.presentation.setMode(player.presentation.getSnapshot().mode === 'ppt' ? 'interactive' : 'ppt'));
  const expand = button(null, () => player.display.setWebFullscreen(!player.display.getSnapshot().webFullscreen));
  const full = button(null, () => player.display.setFullscreen(!player.display.getSnapshot().fullscreen));
  const home = node('a');
  button('shareLink', async () => {
    const link = await player.navigation.getDeepLink();
    const url = new URL(doc.location.href);
    if (url.searchParams.has('course')) { url.searchParams.set('course', link); await navigator.clipboard.writeText(url.href); }
    else await navigator.clipboard.writeText(link);
  });
  const retry = button('retryPlayback', () => player.playback.retry());
  function section(key) {
    const details = node('details');
    label(node('summary', details), key);
    return node('div', details);
  }
  const sound = section('soundLabel');
  const volume = field('input', 'volAria', sound);
  volume.type = 'range'; volume.min = '0'; volume.max = '1'; volume.step = '0.01';
  listen(volume, 'input', () => player.audio.setVolume(volume.valueAsNumber));
  const mute = check('muteItem', on => player.audio.setMuted(on), sound);
  const voice = check('voiceItem', on => player.audio.setVoiceEnabled(on), sound);
  const music = check('bgmItem', on => player.audio.setBgmEnabled(on), sound);
  const unlock = button('soundBlockedTip', () => player.audio.unlock(), sound);

  const subs = section('subtitleSettings');
  const visible = check('subtitleShow', on => player.subtitles.setVisible(on), subs);
  const size = select('subtitleSize', value => player.subtitles.setAppearance({ size: value }), subs);
  const align = select('subtitleAlign', value => player.subtitles.setAppearance({ align: value }), subs);

  const search = section('searchAria');
  const query = node('input', search);
  query.type = 'search';
  label(query, 'searchAria', 'aria-label');
  const results = node('div', search);
  async function searchCourse() {
    const version = ++searchVersion;
    const hits = await player.chapters.search(query.value);
    if (!active || version !== searchVersion) return;
    results.replaceChildren();
    for (const hit of hits) {
      const row = node('button', results);
      row.textContent = hit.text + ' · ' + time(hit.time);
      row.onclick = () => Promise.resolve(player.chapters.openResult(hit.time)).catch(report);
    }
  }
  listen(query, 'input', searchCourse);
  const files = node('div'), actions = node('div');
  const loadProgress = node('progress');
  loadProgress.max = 1;
  loadProgress.hidden = true;

  function updatePlayback(st) {
    play.hidden = !st.available;
    play.textContent = text(st.playRequested ? 'pauseAction' : (st.ended ? 'replayAction' : 'playAction'));
    retry.hidden = !st.canRetry;
    const hasProgress = !st.error && st.buffering && typeof st.loadingProgress === 'number';
    loadProgress.hidden = !hasProgress;
    if (hasProgress) loadProgress.value = st.loadingProgress;
    const pctNote = hasProgress ? ` ${Math.round(st.loadingProgress * 100)}%${st.loadingLabel ? ` (${st.loadingLabel})` : ''}` : '';
    status.textContent = st.error || (st.buffering ? text('buffering') + pctNote : '');
  }
  function updateChapters(st) {
    const ppt = player.presentation.getSnapshot().mode === 'ppt';
    options(chapters, st.items.filter(item => !ppt || item.page).map(item => [item.index, item.title]), st.current);
    const ticks = st.showMarks ? st.items.slice(1).map(item => new Option(item.title, item.start)) : [];
    marks.replaceChildren(...ticks);
  }
  function updatePresentation(st) {
    const ppt = st.mode === 'ppt';
    previous.hidden = next.hidden = pageLabel.hidden = !ppt;
    previous.disabled = st.page <= 1; next.disabled = st.page >= st.pages.length;
    pageLabel.textContent = st.page + ' / ' + st.pages.length;
    timeline.hidden = timeLabel.hidden = ppt;
    mode.hidden = !st.canSwitch;
    mode.textContent = text(ppt ? 'switchToVideo' : 'switchToPpt');
  }
  function updateSubtitles(st) {
    visible.checked = st.visible;
    options(size, ['small','medium','large'].map((v,i) => [v, text(['subtitleSmall','subtitleMedium','subtitleLarge'][i])]), st.size);
    options(align, [['left',text('subtitleLeft')], ['center',text('subtitleCenter')]], st.align);
    size.parentElement.hidden = align.parentElement.hidden = !st.appearanceAvailable;
  }
  function updateDisplay(st) {
    full.disabled = !st.canFullscreen; expand.hidden = !st.canWebFullscreen;
    full.textContent = text(st.fullscreen ? 'leaveFullscreen' : 'enterFullscreen');
    expand.textContent = text(st.webFullscreen ? 'collapsePlayer' : 'expandPlayer');
  }
  const downloadButtons = new Map();
  function updateDownloads(st) {
    for (const [id, el] of downloadButtons) {
      if (!st.items.some(item => item.id === id)) { el.remove(); downloadButtons.delete(id); }
    }
    for (const item of st.items) {
      let el = downloadButtons.get(item.id);
      if (!el) {
        el = node('button', files);
        el.onclick = () => {
          const cancel = item.id === 'offline' && player.downloads.getSnapshot().status === 'running';
          Promise.resolve(cancel ? player.downloads.cancel() : player.downloads.start(item.id)).catch(report);
        };
        downloadButtons.set(item.id, el);
      }
      const busy = item.id === 'offline' && st.status === 'running';
      el.textContent = busy ? text('cancelDownload') + ' ' + st.percent + '%' : item.label;
    }
  }

  watch(player.playback, updatePlayback);
  watch(player.timeline, st => {
    timeline.max = st.duration;
    if (!dragging) timeline.value = st.now;
    timeline.disabled = !st.canScrub;
    timeLabel.textContent = time(st.now) + ' / ' + time(st.duration);
  });
  watch(player.chapters, updateChapters);
  watch(player.speed, st => {
    options(rate, st.rates.map(r => [r, r + '×']), st.rate);
    rate.parentElement.hidden = !st.available;
  });
  watch(player.audio, st => {
    sound.parentElement.hidden = !st.available;
    volume.value = st.volume; mute.checked = st.muted;
    voice.checked = st.voiceEnabled; voice.parentElement.hidden = !st.hasVoice;
    music.checked = st.bgmEnabled; music.parentElement.hidden = !st.hasBgm;
    unlock.hidden = !st.blocked;
  });
  watch(player.subtitles, updateSubtitles);
  watch(player.presentation, updatePresentation);
  watch(player.display, updateDisplay);
  watch(player.navigation, st => {
    const permitted = st.homeUrl && /^https?:\/\//i.test(st.homeUrl);
    home.hidden = !permitted;
    if (permitted) home.href = st.homeUrl;
    else home.removeAttribute('href');
    home.textContent = st.homeLabel;
  });
  watch(player.downloads, updateDownloads);
  watch(player.actions, st => {
    actions.replaceChildren();
    for (const item of st.items) {
      const el = node('button', actions);
      el.textContent = item.label;
      el.onclick = () => Promise.resolve(player.actions.run(item.id)).catch(report);
    }
  });
  watch(player.locale, st => {
    locale = st;
    root.lang = status.lang = st.code;
    root.dir = status.dir = st.dir;
    labels.forEach(update => update());
    options(lang, st.options.map(o => [o.code, o.label]), st.code);
    lang.disabled = Boolean(st.pending); lang.parentElement.hidden = st.options.length < 2;
    updatePlayback(player.playback.getSnapshot());
    updateSubtitles(player.subtitles.getSnapshot());
    updatePresentation(player.presentation.getSnapshot());
    updateDisplay(player.display.getSnapshot());
    updateDownloads(player.downloads.getSnapshot());
    if (query.value) searchCourse().catch(report);
  });

  return () => {
    active = false;
    if (dragging) Promise.resolve(endDrag()).catch(report);
    events.abort();
    stops.forEach(stop => stop());
    root.replaceChildren();
  };
}
