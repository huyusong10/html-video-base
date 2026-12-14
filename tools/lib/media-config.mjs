import { createMediaPolicy } from '../../runtime/base/js/src/media-policy.mjs';
export const { isBgmDisabledCfg, extractRawBgmSrc, resolveRawBgmVol, isBgmUnbakedCfg, resolveBgmPlan, readBgmMeta } = createMediaPolicy();

export function assertSinglePathComponent(value, label) {
  const segment = String(value ?? '');
  if (!segment.replace(/[. ]+$/, '') || /[\/\\\u0000]/.test(segment)) {
    throw new Error('Invalid ' + label + ': "' + segment + '". Use a single name without path separators.');
  }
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
