// 同一工厂由 Node 直接导入并随引擎组装到浏览器，内部不能引用模块变量。
export function createMediaPolicy() {
  const BUILTIN_BGM_PRESETS = new Set(['ambient', 'chiptune', 'none', '']);

  function isBgmDisabledCfg(cfg) {
    if (!cfg || cfg.bgm === false || cfg.bgm === 'none' || cfg.bgmSrc === false) return true;
    if (cfg.audioSrc === false && cfg.bgm === undefined && !cfg.bgmSrc) return true;
    const b = cfg.bgm;
    if (b && typeof b === 'object') {
      if (b.preset === false || b.preset === 'none') return true;
      if (b.volume !== undefined && Number(b.volume) <= 0) return true;
    }
    return false;
  }

  function extractRawBgmSrc(cfg) {
    if (!cfg) return null;
    if (typeof cfg.bgmSrc === 'string' && cfg.bgmSrc) return cfg.bgmSrc;
    const b = cfg.bgm;
    if (b && typeof b === 'object') return typeof b.src === 'string' && b.src ? b.src : null;
    return typeof b === 'string' && !BUILTIN_BGM_PRESETS.has(b) ? b : null;
  }

  function resolveRawBgmVol(cfg) {
    const b = cfg && cfg.bgm;
    if (b && typeof b === 'object' && b.volume !== undefined) {
      const v = Number(b.volume);
      return Number.isFinite(v) ? Math.max(0, v) : 0.18;
    }
    return cfg && cfg.bgmSrc ? 1 : 0.18;
  }

  function isBgmUnbakedCfg(cfg) {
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
  function resolveBgmPlan(cfg) {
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

  function clampUnitVolume(val, fallback = 1) {
    const n = Number(val);
    return Number.isFinite(n) ? Math.max(0, Math.min(1, n)) : fallback;
  }

  return { clampUnitVolume, isBgmDisabledCfg, extractRawBgmSrc, resolveRawBgmVol, isBgmUnbakedCfg, resolveBgmPlan, readBgmMeta };
}
