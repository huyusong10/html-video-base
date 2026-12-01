// 媒体配置与多语种音频路径解析（JS 运行时、export.mjs、render.mjs、mix.py 共享单一真相源）
const BUILTIN_BGM_PRESETS = new Set(['ambient', 'chiptune', 'none', '']);

export function assertSinglePathComponent(value, label) {
  const segment = String(value ?? '');
  if (!segment.replace(/[. ]+$/, '') || /[\/\\\u0000]/.test(segment)) {
    throw new Error('Invalid ' + label + ': "' + segment + '". Use a single name without path separators.');
  }
}

export function isBgmDisabledCfg(cfg) {
  if (!cfg || cfg.bgm === false || cfg.bgm === 'none' || cfg.bgmSrc === false) return true;
  if (cfg.audioSrc === false && cfg.bgm === undefined && !cfg.bgmSrc) return true;
  const b = cfg.bgm;
  if (b && typeof b === 'object') {
    if (b.preset === false || b.preset === 'none') return true;
    if (b.volume !== undefined && Number(b.volume) <= 0) return true;
  }
  return false;
}

export function extractRawBgmSrc(cfg) {
  if (!cfg) return null;
  if (typeof cfg.bgmSrc === 'string' && cfg.bgmSrc) return cfg.bgmSrc;
  const b = cfg.bgm;
  if (b && typeof b === 'object') return typeof b.src === 'string' && b.src ? b.src : null;
  return typeof b === 'string' && !BUILTIN_BGM_PRESETS.has(b) ? b : null;
}

export function resolveRawBgmVol(cfg) {
  const b = cfg && cfg.bgm;
  if (b && typeof b === 'object' && b.volume !== undefined) {
    const v = Number(b.volume);
    return Number.isFinite(v) ? Math.max(0, v) : 0.18;
  }
  return cfg && cfg.bgmSrc ? 1 : 0.18;
}

export function isBgmUnbakedCfg(cfg) {
  const b = cfg && cfg.bgm;
  return Boolean(b && typeof b === 'object' && b.bake === false && extractRawBgmSrc(cfg));
}

function parseFiniteNonNeg(raw, fallback) {
  if (raw === undefined) return fallback;
  const v = Number(raw);
  return Number.isFinite(v) ? Math.max(0, v) : fallback;
}

function readBgmMeta(cfg) {
  const b = cfg && typeof cfg.bgm === 'object' ? cfg.bgm : null;
  const hasDuck = Boolean(b && b.duck !== undefined);
  const hasLoop = Boolean(b && b.loop !== undefined);
  return {
    obj: b,
    duck: hasDuck ? Number(b.duck) : 0.55,
    loop: hasLoop ? Boolean(b.loop) : true,
  };
}

function resolveBgmPresetName(cfg, obj) {
  if (typeof cfg?.bgm === 'string') return cfg.bgm;
  return (obj && obj.preset) || 'ambient';
}

// 解析 BGM 构建/混合计划，与 runtime 11-audio.js 和 tools/mix.py 保持一致语义
export function resolveBgmPlan(cfg) {
  const { obj, duck, loop } = readBgmMeta(cfg);
  if (isBgmDisabledCfg(cfg)) return { mode: 'none', src: null, volume: 0, duck, loop };
  if (isBgmUnbakedCfg(cfg)) return { mode: 'none', src: null, volume: 0, duck: 0, loop };
  const rawSrc = extractRawBgmSrc(cfg);
  if (rawSrc) {
    const defVol = cfg && cfg.bgmSrc ? 1 : 0.18;
    return { mode: 'file', src: rawSrc, volume: parseFiniteNonNeg(obj?.volume, defVol), duck, loop };
  }
  const preset = resolveBgmPresetName(cfg, obj);
  return { mode: preset, src: null, volume: parseFiniteNonNeg(obj?.volume, 0.16), duck, loop };
}

export function localizeMediaRel(rel, lang) {
  if (lang) assertSinglePathComponent(lang, 'language code');
  if (!rel || !lang) return rel;
  return rel.replace(/(\.[a-z0-9]+)$/i, `.${lang}$1`);
}

function isSharedVoiceCfg(cfg) {
  return Boolean(cfg && (cfg.sharedVoice || cfg.voiceLang));
}

function resolveBaseAudioRel(cfg) {
  if (cfg && cfg.audioSrc === false) return null;
  return (cfg && cfg.audioSrc) || 'assets/soundtrack.m4a';
}

function resolveBaseBgmRel(cfg) {
  if (isBgmDisabledCfg(cfg) || isBgmUnbakedCfg(cfg)) return null;
  return (cfg && cfg.bgmSrc) || 'assets/bgm.m4a';
}

export function resolveLangMediaPaths(cfg, lang = '') {
  if (lang) assertSinglePathComponent(lang, 'language code');
  const baseTimings = (cfg && cfg.timingsScript) || 'assets/voice/timings.js';
  const baseAudio = resolveBaseAudioRel(cfg);
  const baseBgm = resolveBaseBgmRel(cfg);
  // 共用单语配音时所有显示语种共享同一份 timings / 音轨，只切换字幕与画布文案。
  if (!lang || isSharedVoiceCfg(cfg)) {
    return { timingsRel: baseTimings, audioRel: baseAudio, bgmRel: baseBgm };
  }
  return {
    timingsRel: baseTimings.replace(/\.js$/i, `.${lang}.js`),
    audioRel: localizeMediaRel(baseAudio, lang),
    bgmRel: localizeMediaRel(baseBgm, lang),
  };
}
