/* core/01b-i18n.js - 多语言界面字典、画布文案翻译 (V.t / x.t)、多语种配音缓存与语种发现 */
(function (V) {
  const UI_ZH = {
    playAction: '播放', pauseAction: '暂停', replayAction: '重播', playbackRate: '倍速', language: '语言',
    previousPage: '上一页', nextPage: '下一页', shareLink: '复制链接', cancelDownload: '取消下载',
    enterFullscreen: '进入全屏', leaveFullscreen: '退出全屏', expandPlayer: '展开播放器', collapsePlayer: '收起播放器',
    buffering: '正在准备播放…',
    loading: '正在加载…',
    loadingFailed: '加载失败',
    narrationFailed: '配音加载失败，请重试',
    visualFailed: '画面加载失败，请重试',
    retryPlayback: '重试',
    progressLabel: '播放进度',
    home: '返回主界面',
    startHint: '▶ 点击画面开始播放',
    play: '播放（空格）',
    pause: '暂停（空格）',
    replay: '重播（空格）',
    rate: '播放倍速（{rate}）',
    chapTrigger: '切换章节 / 搜索台词（/）',
    chapHeader: '章节导航',
    sceneFallbackTitle: '第 {n} 幕',
    searchPlaceholder: '搜索台词或章节 ( / )',
    searchAria: '搜索视频台词或章节',
    searchEmpty: '未找到匹配的台词或章节',
    copyTimeTip: '点击复制当前时间点链接 (?t=)',
    copiedTime: '✓ 已复制 {time}',
    subtitles: '字幕',
    subtitleSettings: '字幕设置',
    subtitleShow: '显示字幕',
    subtitleSize: '字号',
    subtitleSmall: '小',
    subtitleMedium: '中',
    subtitleLarge: '大',
    subtitleAlign: '对齐',
    subtitleLeft: '靠左',
    subtitleCenter: '居中',
    soundLabel: '声音设置',
    soundOnTip: '声音设置 {pct}%（M 静音 / ↑↓ 调节音量）',
    soundMutedTip: '声音设置：已静音（M 取消静音 / ↑↓ 调节音量）',
    soundBlockedTip: '声音待开启：点击开启声音',
    soundBgmOnlyTip: '声音设置：仅背景音乐 {pct}%（M 静音 / B 开关配乐）',
    soundNoBgmTip: '声音设置：已关背景乐 {pct}%（M 静音 / B 恢复配乐）',
    volAria: '音量',
    voiceItem: '解说声音',
    bgmItem: '背景音乐',
    muteAllItem: '全部静音',
    muteItem: '静音',
    osdMuted: '已静音',
    osdMutedZero: '已静音 0%',
    osdVol: '音量 {pct}%',
    osdBlocked: '已静音自动播放，点击开启声音',
    osdBgmOn: '背景音乐已开',
    osdBgmOff: '背景音乐已关',
    osdResumed: '已续播 {time}',
    webEnter: '窗口全屏（W）',
    webExit: '退出窗口全屏（W / Esc）',
    fullEnter: '全屏（F）',
    fullExit: '退出全屏（F / Esc）',
    cpContinue: '继续播放',
    sandboxPrefix: '🎮 彩蛋试玩：',
    sandboxActive: '🎮 彩蛋试玩中',
    sandboxBack: '↩ 返回终章',
    pptPrev: '上一页（← / PageUp）',
    pptNext: '下一页（→ / 空格 / 滚轮）',
    pptPageBadge: '第 {cur}/{total} 页',
    pptChapPage: '第 {p} 页',
    copyPageTip: '点击复制当前页链接 (?ppt=1&page=)',
    copiedPage: '✓ 已复制第 {p} 页',
    switchToPpt: '切换为 PPT 演示',
    downloadPptx: '下载 PPTX',
    downloadPptxImage: '图片版',
    downloadPptxEditable: '可编辑版（混合）',
    downloadOfflinePack: '下载离线包',
    offlinePacking: '正在打包离线包 {pct}%',
    offlineDone: '离线包已开始下载',
    offlineCancelled: '已取消离线打包',
    offlineFailed: '离线打包失败',
    switchToVideo: '切换为视频播放',
  };

  const UI_ZH_TW = {
    playAction: '播放', pauseAction: '暫停', replayAction: '重播', playbackRate: '倍速', language: '語言',
    previousPage: '上一頁', nextPage: '下一頁', shareLink: '複製連結', cancelDownload: '取消下載',
    enterFullscreen: '進入全螢幕', leaveFullscreen: '退出全螢幕', expandPlayer: '展開播放器', collapsePlayer: '收起播放器',
    home: '返回主介面',
    startHint: '▶ 點擊畫面開始播放',
    buffering: '正在準備播放…',
    loading: '正在載入…',
    loadingFailed: '載入失敗',
    narrationFailed: '配音載入失敗，請重試',
    visualFailed: '畫面載入失敗，請重試',
    retryPlayback: '重試',
    progressLabel: '播放進度',
    play: '播放（空白鍵）',
    pause: '暫停（空白鍵）',
    replay: '重播（空白鍵）',
    rate: '播放倍速（{rate}）',
    chapTrigger: '切換章節 / 搜尋台詞（/）',
    chapHeader: '章節導覽',
    sceneFallbackTitle: '第 {n} 幕',
    searchPlaceholder: '搜尋台詞或章節 ( / )',
    searchAria: '搜尋影片台詞或章節',
    searchEmpty: '未找到符合的台詞或章節',
    copyTimeTip: '點擊複製目前時間點連結 (?t=)',
    copiedTime: '✓ 已複製 {time}',
    subtitles: '字幕',
    subtitleSettings: '字幕設定',
    subtitleSize: '字級',
    subtitleSmall: '小',
    subtitleMedium: '中',
    subtitleLarge: '大',
    subtitleAlign: '對齊',
    subtitleLeft: '靠左',
    subtitleCenter: '置中',
    soundLabel: '聲音設定',
    soundOnTip: '聲音設定 {pct}%（M 靜音 / ↑↓ 調節音量）',
    soundMutedTip: '聲音設定：已靜音（M 取消靜音 / ↑↓ 調節音量）',
    soundBlockedTip: '聲音待開啟：點擊開啟聲音',
    soundBgmOnlyTip: '聲音設定：僅背景音樂 {pct}%（M 靜音 / B 開關配樂）',
    soundNoBgmTip: '聲音設定：已關背景樂 {pct}%（M 靜音 / B 恢復配樂）',
    volAria: '音量',
    voiceItem: '解說聲音',
    bgmItem: '背景音樂',
    muteAllItem: '全部靜音',
    muteItem: '靜音',
    osdMuted: '已靜音',
    osdMutedZero: '已靜音 0%',
    osdVol: '音量 {pct}%',
    osdBlocked: '已靜音自動播放，點擊開啟聲音',
    osdBgmOn: '背景音樂已開',
    osdBgmOff: '背景音樂已關',
    osdResumed: '已續播 {time}',
    webEnter: '視窗全螢幕（W）',
    webExit: '退出視窗全螢幕（W / Esc）',
    fullEnter: '全螢幕（F）',
    fullExit: '退出全螢幕（F / Esc）',
    cpContinue: '繼續播放',
    sandboxPrefix: '🎮 互動試玩：',
    sandboxActive: '🎮 互動試玩中',
    sandboxBack: '↩ 返回終章',
    pptPrev: '上一頁（← / PageUp）',
    pptNext: '下一頁（→ / 空白鍵 / 滾輪）',
    pptPageBadge: '第 {cur}/{total} 頁',
    pptChapPage: '第 {p} 頁',
    copyPageTip: '點擊複製目前頁連結 (?ppt=1&page=)',
    copiedPage: '✓ 已複製第 {p} 頁',
    switchToPpt: '切換為 PPT 簡報',
    downloadPptx: '下載 PPTX',
    downloadPptxImage: '圖片版',
    downloadPptxEditable: '可編輯版（混合）',
    downloadOfflinePack: '下載離線包',
    offlinePacking: '正在打包離線包 {pct}%',
    offlineDone: '離線包已開始下載',
    offlineCancelled: '已取消離線打包',
    offlineFailed: '離線打包失敗',
    switchToVideo: '切換為影片播放',
  };

  const UI_EN = {
    playAction: 'Play', pauseAction: 'Pause', replayAction: 'Replay', playbackRate: 'Speed', language: 'Language',
    previousPage: 'Previous page', nextPage: 'Next page', shareLink: 'Copy link', cancelDownload: 'Cancel download',
    enterFullscreen: 'Enter fullscreen', leaveFullscreen: 'Exit fullscreen', expandPlayer: 'Expand player', collapsePlayer: 'Collapse player',
    home: 'Back to Home',
    startHint: '▶ Click to play',
    buffering: 'Preparing playback…',
    loading: 'Loading…',
    loadingFailed: 'Loading failed',
    narrationFailed: 'Narration failed to load. Please retry.',
    visualFailed: 'Visuals failed to load. Please retry.',
    retryPlayback: 'Retry',
    progressLabel: 'Playback position',
    play: 'Play (Space)',
    pause: 'Pause (Space)',
    replay: 'Replay (Space)',
    rate: 'Playback Speed ({rate})',
    chapTrigger: 'Chapters / Search (/)',
    chapHeader: 'CHAPTERS',
    sceneFallbackTitle: 'Scene {n}',
    searchPlaceholder: 'Search transcript or chapters ( / )',
    searchAria: 'Search transcript or chapters',
    searchEmpty: 'No matching lines or chapters',
    copyTimeTip: 'Click to copy link at current time (?t=)',
    copiedTime: '✓ Copied {time}',
    subtitles: 'Subtitles',
    subtitleSettings: 'Subtitle settings',
    subtitleShow: 'Show subtitles',
    subtitleSize: 'Font size',
    subtitleSmall: 'Small',
    subtitleMedium: 'Medium',
    subtitleLarge: 'Large',
    subtitleAlign: 'Alignment',
    subtitleLeft: 'Left',
    subtitleCenter: 'Center',
    soundLabel: 'Sound Settings',
    soundOnTip: 'Sound {pct}% (M Mute / ↑↓ Volume)',
    soundMutedTip: 'Muted (M Unmute / ↑↓ Volume)',
    soundBlockedTip: 'Autoplay muted: Click to enable sound',
    soundBgmOnlyTip: 'BGM Only {pct}% (M Mute / B Toggle BGM)',
    soundNoBgmTip: 'BGM Off {pct}% (M Mute / B Restore BGM)',
    volAria: 'Volume',
    voiceItem: 'Narration',
    bgmItem: 'Music (BGM)',
    muteAllItem: 'Mute All',
    muteItem: 'Mute',
    osdMuted: 'Muted',
    osdMutedZero: 'Muted 0%',
    osdVol: 'Volume {pct}%',
    osdBlocked: 'Autoplay muted, click for sound',
    osdBgmOn: 'BGM On',
    osdBgmOff: 'BGM Off',
    osdResumed: 'Resumed {time}',
    webEnter: 'Window Fullscreen (W)',
    webExit: 'Exit Window Fullscreen (W / Esc)',
    fullEnter: 'Fullscreen (F)',
    fullExit: 'Exit Fullscreen (F / Esc)',
    cpContinue: 'Continue',
    sandboxPrefix: '🎮 Interactive: ',
    sandboxActive: '🎮 Interactive Mode',
    sandboxBack: '↩ Back to Finale',
    pptPrev: 'Previous Slide (← / PageUp)',
    pptNext: 'Next Slide (→ / Space / Wheel)',
    pptPageBadge: 'Slide {cur}/{total}',
    pptChapPage: 'P.{p}',
    copyPageTip: 'Click to copy slide link (?ppt=1&page=)',
    copiedPage: '✓ Copied Slide {p}',
    switchToPpt: 'Switch to Slide Deck',
    downloadPptx: 'Download PPTX',
    downloadPptxImage: 'Image slides',
    downloadPptxEditable: 'Editable slides (hybrid)',
    downloadOfflinePack: 'Download offline pack',
    offlinePacking: 'Packing offline bundle {pct}%',
    offlineDone: 'Offline bundle download started',
    offlineCancelled: 'Offline download cancelled',
    offlineFailed: 'Offline download failed',
    switchToVideo: 'Switch to Video Mode',
  };

  const NATIVE_LANG_LABELS = {
    zh: '中文', 'zh-cn': '简体中文', 'zh-hans': '简体中文',
    'zh-tw': '繁體中文', 'zh-hk': '繁體中文', 'zh-hant': '繁體中文',
    en: 'English', 'en-us': 'English', 'en-gb': 'English (UK)',
    ja: '日本語', ko: '한국어', fr: 'Français', de: 'Deutsch',
    es: 'Español', pt: 'Português', ru: 'Русский', ar: 'العربية',
  };

  function interpolateVars(tpl, vars) {
    const str = String(tpl == null ? '' : tpl);
    if (!vars) return str;
    return str.replace(/\{(\w+)\}/g, (_m, k) => (vars[k] !== undefined ? String(vars[k]) : ''));
  }

  function pickBuiltInUiTable(lang) {
    const low = String(lang || '').toLowerCase();
    if (/^zh[-_](?:tw|hk|mo|hant)(?:$|[-_])/.test(low)) return UI_ZH_TW;
    if (!low || /^zh(?:$|[-_])/.test(low)) return UI_ZH;
    return UI_EN;
  }

  function resolveCustomUiStr(lang, key) {
    const loc = lang && V.locales ? V.locales[lang] : null;
    if (loc && loc.uiStrings && loc.uiStrings[key] !== undefined) return loc.uiStrings[key];
    const cfgUi = V.config && V.config.uiStrings;
    return cfgUi ? cfgUi[key] : undefined;
  }

  V.uiStr = function (key, vars) {
    const lang = V.getActiveLang ? V.getActiveLang() : '';
    const custom = resolveCustomUiStr(lang, key);
    if (custom !== undefined) return interpolateVars(custom, vars);
    const effLang = lang || (V.getBaseLang ? V.getBaseLang() : '') || 'zh-CN';
    const table = pickBuiltInUiTable(effLang);
    return interpolateVars(table[key] || UI_ZH[key] || key, vars);
  };

  // 返回未插值的模板，宿主可以用自己的框架绘制控件并复用课程译文。
  V.getUiStrings = function () {
    const lang = V.getActiveLang() || V.getBaseLang();
    return { ...UI_ZH, ...pickBuiltInUiTable(lang), ...V.config.uiStrings, ...V.locales[lang]?.uiStrings };
  };

  function resolveSceneLocDict(lang, sceneIdx) {
    const scenes = lang && V.locales && V.locales[lang] && V.locales[lang].scenes;
    if (!scenes || sceneIdx == null || sceneIdx < 0) return null;
    const sc = V.scenes && V.scenes[sceneIdx];
    return (sc && sc.id && scenes[sc.id]) || scenes[sceneIdx] || null;
  }

  function lookupDictKey(obj, key) {
    if (!obj) return undefined;
    if (obj.texts && obj.texts[key] !== undefined) return obj.texts[key];
    return obj.strings ? obj.strings[key] : undefined;
  }

  function lookupTranslatedEntry(lang, sceneIdx, key) {
    const scHit = lookupDictKey(resolveSceneLocDict(lang, sceneIdx), key);
    if (scHit !== undefined) return scHit;
    const cfg = V.getCfg ? V.getCfg() : (V.config || {});
    return lookupDictKey(cfg, key);
  }

  V.t = function (key, fallback, vars, sceneIdx) {
    const lang = V.getActiveLang ? V.getActiveLang() : '';
    const idx = sceneIdx === undefined ? V._rt.currentSceneIdx : sceneIdx;
    const val = lookupTranslatedEntry(lang, idx, key);
    if (val !== undefined) return interpolateVars(val, vars);
    return interpolateVars(fallback !== undefined ? fallback : key, vars);
  };

  function hasActiveTextLocalization(root) {
    if (root._i18nTouched) return true;
    const lang = V.getActiveLang ? V.getActiveLang() : '';
    if (lang && V.locales && V.locales[lang]) return true;
    if (V.isSecondaryLocale && V.isSecondaryLocale(lang)) return true;
    const vc = V.config || {};
    return Boolean(vc.texts || vc.strings);
  }

  function localizeKeyedElements(root, sceneIdx) {
    for (const el of root.querySelectorAll('[data-i18n]')) {
      const key = el.getAttribute('data-i18n');
      if (!key) continue;
      if (el._i18nOrig === undefined) el._i18nOrig = el.textContent;
      el.textContent = V.t(key, el._i18nOrig, null, sceneIdx);
    }
  }

  function shouldSkipTextNodeParent(parent) {
    if (!parent) return false;
    const tag = parent.tagName;
    return tag === 'SCRIPT' || tag === 'STYLE' || parent.hasAttribute('data-i18n');
  }

  function applyLiteralTextNode(node, lang, sceneIdx) {
    if (shouldSkipTextNodeParent(node.parentElement)) return;
    if (node._i18nOrig === undefined) node._i18nOrig = node.nodeValue || '';
    const orig = node._i18nOrig;
    const trimmed = orig.trim();
    if (!trimmed) return;
    const hit = lookupTranslatedEntry(lang, sceneIdx, trimmed);
    if (hit === undefined) {
      if (node.nodeValue !== orig) node.nodeValue = orig;
      return;
    }
    const at = orig.indexOf(trimmed);
    node.nodeValue = orig.slice(0, at) + String(hit) + orig.slice(at + trimmed.length);
  }

  function localizeLiteralTextNodes(root, lang, sceneIdx) {
    if (typeof document === 'undefined' || !document.createTreeWalker) return;
    const walker = document.createTreeWalker(root, 4);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      applyLiteralTextNode(n, lang, sceneIdx);
    }
  }

  V.localizeDom = function (root, sceneIdx) {
    if (!root || !root.querySelectorAll || !hasActiveTextLocalization(root)) return;
    root._i18nTouched = true;
    const idx = sceneIdx === undefined ? V._rt.currentSceneIdx : sceneIdx;
    const lang = V.getActiveLang ? V.getActiveLang() : '';
    localizeKeyedElements(root, idx);
    localizeLiteralTextNodes(root, lang, idx);
  };

  V.captureVoice = function (voiceObj = V.voice) {
    if (!voiceObj || typeof voiceObj !== 'object') return;
    const key = voiceObj.lang || (V.getBaseLang && V.getBaseLang()) || '_base';
    V.voices[key] = voiceObj;
    if (!voiceObj.lang) V.voices._base = voiceObj;
  };

  V.activateCachedVoice = function (lang) {
    V.captureVoice(V.voice);
    if (V.isSharedVoice && V.isSharedVoice()) {
      V.voice = V.voices._base || V.voice || null;
      return Boolean(V.voice);
    }
    const isSec = V.isSecondaryLocale ? V.isSecondaryLocale(lang) : Boolean(lang);
    if (!isSec) {
      const baseKey = (V.getBaseLang && V.getBaseLang()) || '_base';
      V.voice = V.voices[baseKey] || V.voices._base || (V.isVoiceLocaleMatch(V.voice) ? V.voice : null);
      return Boolean(V.voice);
    }
    V.voice = V.voices[lang] || (V.isVoiceLocaleMatch(V.voice) ? V.voice : null);
    return Boolean(V.voice);
  };

  function resolveLocaleLabel(code, explicitLabel) {
    if (explicitLabel) return String(explicitLabel);
    const loc = V.locales && V.locales[code];
    if (loc && loc.label) return String(loc.label);
    return NATIVE_LANG_LABELS[String(code || '').toLowerCase()] || String(code);
  }

  function resolveLocaleShortLabel(code, raw) {
    if (raw && typeof raw === 'object' && raw.shortLabel) return String(raw.shortLabel);
    const loc = V.locales && V.locales[code];
    return loc && loc.shortLabel ? String(loc.shortLabel) : undefined;
  }

  function normalizeLocaleEntry(raw) {
    if (!raw) return null;
    if (typeof raw === 'string') return { code: raw, label: resolveLocaleLabel(raw), shortLabel: resolveLocaleShortLabel(raw) };
    if (raw.code) {
      const code = String(raw.code);
      return { code, label: resolveLocaleLabel(code, raw.label || raw.name), shortLabel: resolveLocaleShortLabel(code, raw) };
    }
    return null;
  }

  V.getAvailableLocales = function () {
    const out = [], seen = new Set();
    const push = entry => {
      if (!entry || !entry.code) return;
      const k = entry.code.toLowerCase();
      if (seen.has(k)) return;
      seen.add(k);
      out.push(entry);
    };
    const baseCode = (V.getBaseLang && V.getBaseLang()) || 'zh-CN';
    const cfgList = (V.config && Array.isArray(V.config.locales)) ? V.config.locales : [];
    const regKeys = Object.keys(V.locales || {});
    if (cfgList.length || regKeys.length) {
      const base = cfgList.find(item => String(item?.code || item).toLowerCase() === baseCode.toLowerCase());
      push(normalizeLocaleEntry(base || baseCode));
    }
    cfgList.forEach(item => push(normalizeLocaleEntry(item)));
    regKeys.forEach(code => push(normalizeLocaleEntry(code)));
    return out;
  };

  V.isRtlLang = function (lang = V.getActiveLang()) {
    const loc = lang && V.locales && V.locales[lang];
    if (loc && loc.dir) return loc.dir === 'rtl';
    return /^(ar|he|fa|ur)\b/i.test(String(lang || ''));
  };

  V.syncDocLangAttrs = function () {
    if (typeof document === 'undefined' || !document.documentElement) return;
    const lang = (V.getActiveLang && V.getActiveLang()) || (V.getBaseLang && V.getBaseLang()) || 'zh-CN';
    document.documentElement.setAttribute('lang', lang);
    document.documentElement.setAttribute('dir', V.isRtlLang(lang) ? 'rtl' : 'ltr');
  };
})(globalThis.V = globalThis.V || {});
