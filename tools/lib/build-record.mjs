import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { getSandboxCfg, loadVideoSandbox, probeSceneAnchors } from './sandbox.mjs';
import { spokenInputDigest, spokenInputStatus, voiceLocaleIssue } from './speech-input.mjs';
import { extractRawBgmSrc } from './media-config.mjs';
import { bakedLayoutIssues } from './baked-layout.mjs';
import { outputPath } from './build-files.mjs';

export const BUILD_RECORD = '.html-video-build.json';
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

export function fileDigest(file) {
  if (!fs.existsSync(file)) return null;
  const fd = fs.openSync(file, 'r');
  try {
    const hash = createHash('sha256');
    const buffer = Buffer.allocUnsafe(1024 * 1024);
    let n;
    while ((n = fs.readSync(fd, buffer)) > 0) hash.update(buffer.subarray(0, n));
    return hash.digest('hex');
  } finally { fs.closeSync(fd); }
}

export function readRecords(dir) {
  const file = path.join(dir, BUILD_RECORD);
  if (!fs.existsSync(file)) return [];
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (data.version !== 1 || !Array.isArray(data.tracks)) throw new Error('Invalid build record: ' + file);
  return data.tracks;
}

export function subtitleLanguages(cfg, lang) {
  if (!(cfg.sharedVoice || cfg.voiceLang) || !Array.isArray(cfg.locales)) return [lang];
  const codes = cfg.locales.map(v => typeof v === 'string' ? v : v.code);
  return [...new Set(['', ...codes.filter(code => code && code.toLowerCase() !== (cfg.lang || 'zh-CN').toLowerCase())])];
}

function voiceSettings(V, cfg) {
  return digest([cfg.tts, cfg.voiceLang, cfg.sharedVoice, V.scenes.map(sc => sc.cues.map(cue => {
    const { start, end, text, spoken, speaker, pptSkip, pptAt, ...settings } = cue;
    return settings;
  }))]);
}

function mixInputs(V, cfg, videoDir, clips, paths, languages) {
  const files = clips.filter(c => c.volume > 0).map(c => c.src);
  const effects = V.scenes.map(sc => Array.isArray(sc.sfx) ? sc.sfx : String(sc.sfx));
  const events = [...(cfg.sfx?.events || []), ...effects.filter(Array.isArray).flat()];
  files.push(cfg.sfx?.impact, cfg.sfx?.transition, ...events.map(e => e?.src));
  const bgm = extractRawBgmSrc(cfg);
  if (bgm && bgm !== paths.bgmRel) files.push(bgm);
  const media = [...new Set(files.filter(Boolean))].map(rel => [rel, fileDigest(path.resolve(videoDir, rel))]);
  const translations = languages.filter(Boolean).map(code => fileDigest(path.join(videoDir, 'locales', code + '.js')));
  const settings = ['gap','lead','tail','cps','audioMaster','audioTargetLufs','sfx','bgm','sceneEnergy','audioEncoder','audioBitrate','bgmBitrate'];
  const scenes = V.scenes.map(sc => [sc.id, sc._explicitDuration, sc.lead, sc.hold, sc.lines, sc.bgm, sc.bgmVolume, sc.energy]);
  return digest([paths, settings.map(k => cfg[k]), media, translations, scenes, effects,
    clips.map(c => [c.src,c.volume,c.start,c.trim,c.speed,c.loop])]);
}

export function buildInputs(loaded, lang) {
  const { sandbox, videoDir, timingsRel, audioRel, bgmRel } = loaded;
  const V = sandbox.V, cfg = getSandboxCfg(V);
  const clips = [];
  probeSceneAnchors(sandbox, clips);
  const languages = subtitleLanguages(cfg, lang);
  return {
    spoken: spokenInputDigest(V), settings: voiceSettings(V, cfg),
    provider: cfg.tts?.script ? fileDigest(path.resolve(videoDir, cfg.tts.script)) : null,
    mix: mixInputs(V, cfg, videoDir, clips, { timingsRel, audioRel, bgmRel }, languages),
  };
}

export function recordBuild(stage, records, track, files) {
  const outputs = Object.fromEntries(files.map(rel => [rel, fileDigest(outputPath(stage, rel))]));
  const tracks = records.filter(r => r.lang !== track.lang);
  for (const r of tracks) {
    if (files.some(rel => Object.hasOwn(r.outputs, rel))) throw new Error('Overlapping outputs for independent language tracks');
  }
  tracks.push({ ...track, outputs });
  fs.writeFileSync(path.join(stage, BUILD_RECORD), JSON.stringify({ version: 1, tracks }, null, 2) + '\n');
}

function assertTrack(root, id, track) {
  const loaded = loadVideoSandbox(root, id, { ignoreBaked: true, lang: track.lang });
  const inputs = buildInputs(loaded, track.lang);
  // 离线交付可以不带合成脚本，脚本存在时才核对其内容。
  if (!inputs.provider) inputs.provider = track.inputs.provider;
  if (digest(inputs) !== digest(track.inputs)) throw new Error('Stale media inputs for ' + id + '/' + (track.lang || 'base') + '. Run html-video build.');
  for (const [rel, expected] of Object.entries(track.outputs)) {
    if (fileDigest(outputPath(loaded.videoDir, rel)) !== expected) throw new Error('Stale or missing artifact: ' + rel);
  }
  return loaded;
}

function assertLegacy(loaded, label) {
  const { sandbox: { V, diagnostics }, timingsPath, timingsRel, videoDir, audioRel } = loaded;
  const failed = diagnostics.find(item => item.script === timingsRel);
  if (failed) throw new Error('Invalid legacy timings: ' + label + '/' + timingsRel + ' / ' + failed.error);
  if (!V.voice) {
    // 脚手架预置空时序脚本，首次配音前允许导出草稿。旧音轨仍在时不能用占位脚本放行。
    if (fs.existsSync(timingsPath) && audioRel && fs.existsSync(path.resolve(videoDir, audioRel))) {
      throw new Error('Invalid legacy timings: ' + label + '/' + timingsRel);
    }
    return;
  }
  const mismatch = voiceLocaleIssue(V, V.voice);
  if (mismatch) throw new Error(label + ' / ' + mismatch);
  if (spokenInputStatus(V, V.voice) === 'changed') throw new Error('Stale spoken input: ' + label);
  const baked = V.voice.bakedLayout;
  if (baked) {
    const issues = bakedLayoutIssues(V, baked);
    if (issues.length) throw new Error('Stale legacy timeline: ' + label + ' / ' + issues[0]);
  }
  console.warn('[' + label + '] Legacy media without build record. Artifact hashes unverified.');
}

// 整课打包还会携带未迁移的旧语种。用实际时序文件补全清单，不能仅从已构建语种反推交付范围。
function deliveredLanguages(base) {
  const V = base.sandbox.V, codes = new Set();
  if (V.isSharedVoice()) return codes;
  const cfg = getSandboxCfg(V);
  const dir = path.dirname(base.timingsPath);
  if (fs.existsSync(dir)) {
    const prefix = path.basename(base.timingsPath, '.js') + '.';
    for (const file of fs.readdirSync(dir)) {
      if (!file.startsWith(prefix) || !file.endsWith('.js')) continue;
      const code = file.slice(prefix.length, -3);
      if (/^[a-z0-9]+(?:[-_][a-z0-9]+)*$/i.test(code)) codes.add(code);
    }
  }
  for (const entry of Array.isArray(cfg.locales) ? cfg.locales : []) {
    const code = typeof entry === 'string' ? entry : entry.code;
    if (code && V.isSecondaryLocale(code)) codes.add(code);
  }
  return codes;
}

function checkUnrecorded(root, id, lang) {
  const loaded = loadVideoSandbox(root, id, { lang, ignoreBaked: true });
  assertLegacy(loaded, id + '/' + (lang || 'base'));
  return loaded;
}

export function checkRecordedTrack(root, id, lang, tracks = readRecords(path.join(root, 'videos', id))) {
  const track = tracks.find(t => t.shared || t.lang === lang);
  if (track) return assertTrack(root, id, track);
}

export function checkDelivery(root, id, lang) {
  const dir = path.join(root, 'videos', id);
  const tracks = readRecords(dir);
  // 纯视觉静态包无需执行课程脚本，保留旧课件直接打包的能力。
  if (!tracks.length && !fs.existsSync(path.join(dir, 'assets/voice'))) {
    const config = path.join(dir, 'video.config.js');
    if (!fs.existsSync(config) || !/timingsScript/.test(fs.readFileSync(config, 'utf8'))) return;
  }
  if (lang !== undefined) {
    if (!checkRecordedTrack(root, id, lang, tracks)) checkUnrecorded(root, id, lang);
    return;
  }
  const checked = new Map();
  for (const track of tracks) checked.set(track.lang, assertTrack(root, id, track));
  const base = checked.get('') ?? checkUnrecorded(root, id, '');
  for (const code of deliveredLanguages(base)) {
    if (!checked.has(code)) checkUnrecorded(root, id, code);
  }
}
