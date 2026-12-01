/* core/01-registry.js · 微内核注册表与开放扩展契约（Plugin / Transition / Control / Preset / Layer / Locale） */
(function (V) {
  const rt = (V._rt = V._rt || {});
  rt.factories = rt.factories || {};
  rt.ui = rt.ui || {};

  // 先读取加载前（loading.js、sandbox）可能写入的 V.* 标志，再挂载 _rt 兼容访问器
  function defineRtAlias(prop, key, defaultVal) {
    const hasOwn = Object.prototype.hasOwnProperty.call(V, prop);
    const prev = hasOwn ? V[prop] : undefined;
    if (rt[key] === undefined) {
      rt[key] = prev !== undefined ? prev : (typeof defaultVal === 'function' ? defaultVal() : defaultVal);
    }
    Object.defineProperty(V, prop, {
      get() { return rt[key]; },
      set(val) { rt[key] = val; },
      configurable: true,
    });
  }

  function defineSubAlias(prop, bucket, key) {
    Object.defineProperty(V, prop, {
      get() { return bucket[key]; },
      set(val) { bucket[key] = val; },
      configurable: true,
    });
  }

  const RT_SLOTS = [
    ['_now', 'now'], ['_clock', 'clock'], ['_isPlaying', 'isPlaying'], ['_isRecord', 'isRecord'],
    ['_playbackRate', 'playbackRate', 1], ['_masterVolume', 'masterVolume', 1], ['_allMuted', 'allMuted', false],
    ['_sfxCount', 'sfxCount', 0], ['_renderTick', 'renderTick', 0], ['_inSceneBuild', 'inSceneBuild', false],
    ['_inSceneUpdate', 'inSceneUpdate', false], ['_currentSceneIdx', 'currentSceneIdx', -1],
    ['_videoClips', 'videoClips', () => new Set()], ['_loading', 'loading'], ['_playerCtl', 'playerCtl'],
    ['__activeLang', 'activeLang'], ['__langOverridden', 'langOverridden'],
    ['__ignoreBakedLayout', 'ignoreBakedLayout'], ['__anchorErrors', 'anchorErrors'],
    ['__anchorErrorKeys', 'anchorErrorKeys'], ['_speech', 'speech'], ['_speechKey', 'speechKey'],
    ['_frameRuntime', 'frameRuntime'], ['_layersRuntime', 'layersRuntime'],
    ['_checkpointsRuntime', 'checkpointsRuntime'], ['_subtitlesRuntime', 'subtitlesRuntime'],
    ['_prefsRuntime', 'prefsRuntime'], ['_pptRuntime', 'pptRuntime'],
  ];
  for (const [prop, key, fallback] of RT_SLOTS) defineRtAlias(prop, key, fallback);

  for (const [prop, key] of [
    ['_getUiCfg', 'getUiCfg'], ['_makeCtrlIcon', 'makeCtrlIcon'], ['_swapBtnIcon', 'swapBtnIcon'],
    ['_fmtTime', 'fmtTime'], ['_fmtRate', 'fmtRate'],
  ]) defineSubAlias(prop, rt.ui, key);

  for (const [prop, key] of [
    ['_createSpeech', 'createSpeech'], ['_createAudioRuntime', 'createAudioRuntime'],
    ['_createPptRuntime', 'createPptRuntime'], ['_createPlayerCapabilities', 'createPlayerCapabilities'],
    ['_createPlayerDownloads', 'createPlayerDownloads'], ['_freezePlayerData', 'freezePlayerData'],
  ]) defineSubAlias(prop, rt.factories, key);

  const DEFAULTS = [
    ['scenes', () => []],
    ['layers', () => []],
    ['plugins', () => []],
    ['transitions', () => ({})],
    ['controls', () => []],
    ['presets', () => ({})],
    ['locales', () => ({})],
    ['voices', () => ({})],
    ['subtitles', () => ({})],
    ['customIcons', () => ({})],
    ['config', () => ({})],
    ['c', () => ({})],
    ['checkpointState', () => ({})],
    ['pointer', () => ({ x: 960, y: 540, rawX: 960, rawY: 540, nx: 0, ny: 0, sx: 0, sy: 0, presence: 0, active: false, inside: false, down: false, overUI: false })],
  ];
  for (const [k, make] of DEFAULTS) {
    if (!V[k]) V[k] = make();
  }

  function detectInitialPptMode() {
    if (typeof location === 'undefined' || !location.search) return false;
    const sp = new URLSearchParams(location.search);
    if (sp.get('capture') === 'ppt') return true;
    if (sp.has('record') || sp.has('capture')) return false;
    const raw = (sp.get('ppt') || '').toLowerCase();
    return raw === '1' || raw === 'true' || (sp.get('mode') || '').toLowerCase() === 'ppt';
  }
  if (V.pptMode === undefined) V.pptMode = detectInitialPptMode();
  const startupQuery = typeof location === 'undefined' ? null : new URLSearchParams(location.search);
  const startupRecord = Boolean(startupQuery && (startupQuery.has('record') || startupQuery.has('capture')));
  V.environment = Object.freeze({
    isRecord: startupRecord,
    get pptMode() { return Boolean(V.pptMode); },
    get mode() { return startupRecord ? 'record' : (V.pptMode ? 'ppt' : 'interactive'); },
  });

  function upsertById(list, item) {
    const key = item.id || item.name;
    if (!key) { list.push(item); return item; }
    const idx = list.findIndex(x => (x.id || x.name) === key);
    if (idx >= 0) list[idx] = item;
    else list.push(item);
    return item;
  }

  V.scene = function (def) {
    if (def) V.scenes.push(def);
    return def;
  };

  V.use = function (plugin) {
    if (!plugin) return V;
    const obj = typeof plugin === 'function' ? { setup: plugin } : plugin;
    upsertById(V.plugins, obj);
    const initFn = obj.setup || obj.install;
    if (typeof initFn === 'function') initFn.call(obj, V);
    return V;
  };

  V.transition = function (name, handler) {
    if (!name || !handler) return V;
    V.transitions[name] = typeof handler === 'function'
      ? { mount: box => ({ box }), update: handler }
      : handler;
    return V;
  };

  V.control = function (def) {
    if (def) {
      upsertById(V.controls, def);
      V.emit('onControlsChange', def.id);
    }
    return V;
  };

  V.layer = function (def) {
    if (def && def.id) upsertById(V.layers, def);
    return def;
  };

  V.locale = function (lang, dict) {
    if (lang && dict) {
      V.locales[lang] = dict;
      V._invalidateCfg();
    }
    return V;
  };

  V.subtitle = function (def) {
    if (def) Object.assign(V.subtitles, def);
    return V;
  };

  V.icons = function (dict) {
    if (dict) Object.assign(V.customIcons, dict);
    return V;
  };

  V.preset = function (def, fn) {
    if (typeof def === 'string' && typeof fn === 'function') {
      V.c[def] = fn;
      return V;
    }
    if (!def || !def.name) return V;
    V.presets[def.name] = def;
    V._invalidateCfg();
    if (def.auto) V.activatePreset(def.name);
    return V;
  };

  function injectStylesheet(href) {
    if (typeof document === 'undefined' || !document.head) return;
    if (document.querySelector(`link[data-preset-css="${href}"]`)) return;
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = href;
    link.setAttribute('data-preset-css', href);
    document.head.appendChild(link);
  }

  function applyTokens(tokens) {
    if (typeof document === 'undefined' || !document.documentElement) return;
    const style = document.documentElement.style;
    for (const [k, val] of Object.entries(tokens)) {
      style.setProperty(k.startsWith('--') ? k : `--${k}`, String(val));
    }
  }

  V.activatePreset = function (name) {
    const p = V.presets[name];
    if (!p || p._applied) return;
    p._applied = true;
    V._invalidateCfg();
    if (p.defaults) V.themeDefaults = Object.assign({}, V.themeDefaults || {}, p.defaults);
    if (p.tokens) applyTokens(p.tokens);
    if (Array.isArray(p.stylesheets)) p.stylesheets.forEach(injectStylesheet);
    if (p.transitions) Object.entries(p.transitions).forEach(([k, fn]) => V.transition(k, fn));
    if (Array.isArray(p.layers)) p.layers.forEach(l => V.layer(l));
    if (p.subtitles) V.subtitle(p.subtitles);
    if (p.components) Object.assign(V.c, typeof p.components === 'function' ? p.components(V) : p.components);
    if (typeof p.setup === 'function') p.setup(V);
  };

  V.applyConfiguredPresets = function () {
    const list = V.config && V.config.presets;
    if (Array.isArray(list)) list.forEach(name => V.activatePreset(name));
  };

  const HOOK_ALIASES = {
    onStart: ['onBoot', 'boot', 'start'],
    onBoot: ['boot', 'onStart', 'start'],
    boot: ['onBoot', 'onStart', 'start'],
    onLayout: ['layout'],
    layout: ['onLayout'],
    onRender: ['tick', 'onTick', 'render'],
    onTick: ['tick', 'onRender', 'render'],
    tick: ['onTick', 'onRender', 'render'],
    onSeek: ['seek'],
    seek: ['onSeek'],
    onPlay: ['play'],
    play: ['onPlay'],
    onPause: ['pause'],
    pause: ['onPause'],
    onSceneEnter: ['sceneChange', 'onSceneChange', 'sceneEnter'],
    onSceneChange: ['sceneChange', 'onSceneEnter', 'sceneEnter'],
    sceneChange: ['onSceneChange', 'onSceneEnter', 'sceneEnter'],
    onEnded: ['ended'],
    ended: ['onEnded'],
  };

  function resolvePluginHook(plugin, hook) {
    if (typeof plugin[hook] === 'function') return plugin[hook];
    const alts = HOOK_ALIASES[hook];
    if (!alts) return null;
    for (const k of alts) if (typeof plugin[k] === 'function') return plugin[k];
    return null;
  }

  V.emit = function (hook, payload) {
    for (const p of V.plugins) {
      const fn = resolvePluginHook(p, hook);
      if (fn) fn.call(p, payload, V);
    }
  };

  function extractCfgLocaleCode(item) {
    if (typeof item === 'string') return item;
    return item && item.code ? String(item.code) : '';
  }

  function resolveOptInQueryLang(q) {
    if (!q) return '';
    const low = String(q).toLowerCase();
    const regKeys = V.locales ? Object.keys(V.locales) : [];
    const regHit = regKeys.find(k => k.toLowerCase() === low);
    if (regHit) return regHit;
    const cfgLoc = V.config && V.config.locales;
    if (cfgLoc === true) return /^[a-z\d]+(?:[-_][a-z\d]+)*$/i.test(q) ? q : '';
    if (!Array.isArray(cfgLoc) || !cfgLoc.length) return '';
    for (const item of cfgLoc) {
      const code = extractCfgLocaleCode(item);
      if (code && code.toLowerCase() === low) return code;
    }
    return '';
  }

  V.getActiveLang = function () {
    if (rt.langOverridden) return rt.activeLang || (V.config && V.config.lang) || '';
    if (rt.activeLang) return rt.activeLang;
    if (typeof location !== 'undefined' && location.search) {
      const q = resolveOptInQueryLang(new URLSearchParams(location.search).get('lang'));
      if (q) return q;
    }
    return (V.config && V.config.lang) || '';
  };

  let documentBaseLang;
  function resolveBaseLang() {
    if (V.config && V.config.lang) return String(V.config.lang);
    const docEl = typeof document !== 'undefined' && document.documentElement;
    // 切换语言会改写 <html lang>；课程的原始语种必须在首次读取时保留。
    if (documentBaseLang === undefined && docEl?.getAttribute) documentBaseLang = docEl.getAttribute('lang') || '';
    return documentBaseLang || '';
  }

  function sameLangFamily(a, b) {
    if (!a || !b) return false;
    const na = String(a).toLowerCase(), nb = String(b).toLowerCase();
    if (na === nb) return true;
    if (na.includes('-') && nb.includes('-')) return false;
    return na.split('-')[0] === nb.split('-')[0];
  }

  V.getBaseLang = resolveBaseLang;

  V.isSecondaryLocale = function (lang = V.getActiveLang()) {
    if (!lang) return false;
    const base = resolveBaseLang();
    // 母语也可以登记界面译文，此时仍要使用原始音轨和原始 timings.js。
    if (base && String(lang).toLowerCase() === base.toLowerCase()) return false;
    if (V.locales && V.locales[lang]) return true;
    return base ? !sameLangFamily(lang, base) : true;
  };

  V.isSharedVoice = function (cfg = V.config) {
    return Boolean(cfg && (cfg.sharedVoice || cfg.voiceLang));
  };

  V.registerRenderer = function (spec) {
    if (spec) V.gl = spec;
    return V;
  };

  V.isVoiceLocaleMatch = function (voice = V.voice, lang = V.getActiveLang()) {
    if (!voice) return false;
    if (V.isSharedVoice()) return true;
    if (voice.lang) return lang ? voice.lang === lang : !V.isSecondaryLocale(voice.lang);
    return !V.isSecondaryLocale(lang);
  };

  V.getActiveVoice = function () {
    return V.isVoiceLocaleMatch(V.voice) ? V.voice : null;
  };

  function mergeUiDict(baseUi, nextUi) {
    if (!nextUi) return Object.assign({}, baseUi || {});
    const out = Object.assign({}, baseUi || {}, nextUi);
    if ((baseUi && baseUi.icons) || nextUi.icons) {
      out.icons = Object.assign({}, (baseUi && baseUi.icons) || {}, nextUi.icons || {});
    }
    return out;
  }

  function extractLocaleCfg(loc) {
    const out = Object.assign({}, (loc && loc.config) || {});
    if (loc && loc.title && !out.title) out.title = loc.title;
    if (loc && loc.tts && !out.tts) out.tts = loc.tts;
    return out;
  }

  function mergeTtsDict(a, b) {
    const out = mergeConfigValue(a, b);
    if (isConfigDict(a) && isConfigDict(b)) {
      if (a.speakers || b.speakers) out.speakers = { ...a.speakers, ...b.speakers };
      if (a.pronunciation || b.pronunciation) out.pronunciation = { ...a.pronunciation, ...b.pronunciation };
    }
    return out;
  }

  function isConfigDict(value) {
    return !!value && typeof value === 'object' && !Array.isArray(value);
  }

  function mergeConfigValue(base, next) {
    if (next === undefined) return base;
    return isConfigDict(base) && isConfigDict(next) ? { ...base, ...next } : next;
  }

  function checkPronunciationMap(value, field) {
    if (value !== undefined && !isConfigDict(value)) {
      throw new TypeError(`${field} must be an object mapping terms to readings or false`);
    }
  }

  function readLayerTts(layer) {
    const legacy = layer.pronunciation;
    const nested = layer.tts?.pronunciation;
    checkPronunciationMap(legacy, 'pronunciation');
    checkPronunciationMap(nested, 'tts.pronunciation');
    if (legacy === undefined || layer.tts === false) return layer.tts;
    return { ...layer.tts, pronunciation: { ...legacy, ...nested } };
  }

  function mergeOptionalDict(a, b, c) {
    if (!a && !b && !c) return undefined;
    return Object.assign({}, a || {}, b || {}, c || {});
  }

  let cfgVersion = 0;
  let cfgCache = { key: '', value: null };

  V._invalidateCfg = function () {
    cfgVersion++;
    cfgCache.key = '';
    cfgCache.value = null;
  };

  V.getCfg = function (lang = V.getActiveLang()) {
    V.applyConfiguredPresets();
    const loc = (lang && V.locales[lang]) || null;
    const locCfg = extractLocaleCfg(loc);
    const td = V.themeDefaults || {}, vc = V.config || {};
    const pd = V.projectDefaults || {};
    const layers = [pd, td, vc, locCfg];
    const merged = Object.assign({}, ...layers);
    merged.ui = layers.reduce((base, layer) => mergeUiDict(base, layer.ui), undefined);
    const tts = layers.reduce((base, layer) => mergeTtsDict(base, readLayerTts(layer)), undefined);
    if (tts !== undefined) merged.tts = tts;
    for (const key of ['bgm', 'sfx']) {
      if (merged[key] !== undefined) merged[key] = layers.reduce((base, layer) => mergeConfigValue(base, layer[key]), undefined);
    }
    const texts = mergeOptionalDict(mergeOptionalDict(pd.texts, td.texts), vc.texts, loc && loc.texts);
    if (texts) merged.texts = texts;
    const strings = mergeOptionalDict(mergeOptionalDict(pd.strings, td.strings), vc.strings, loc && loc.strings);
    if (strings) merged.strings = strings;
    return merged;
  };

  // 单渲染 tick 内对只读热路径复用合并结果；renderTick <= 0 时直接重新合并以兼容首帧前与测试动态改写 V.config。
  V._cfgSnapshot = function (lang = V.getActiveLang()) {
    if (!(rt.renderTick > 0)) return V.getCfg(lang);
    const key = `${lang || ''}\0${rt.renderTick}\0${cfgVersion}`;
    if (cfgCache.key === key && cfgCache.value) return cfgCache.value;
    const value = V.getCfg(lang);
    cfgCache = { key, value };
    return value;
  };
})(globalThis.V = globalThis.V || {});
