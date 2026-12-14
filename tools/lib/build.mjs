import fs from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { ROOT, TOOLS_DIR, resolvePython } from './env-probe.mjs';
import { getSandboxCfg, loadVideoSandbox } from './sandbox.mjs';
import { assertSinglePathComponent, extractRawBgmSrc } from './media-config.mjs';
import { verifySpokenTimings } from '../verify-sync.mjs';
import { lockCourses, publishMedia } from './build-files.mjs';
import { BUILD_RECORD, buildInputs, readRecords, recordBuild, subtitleLanguages } from './build-record.mjs';

function validateConfig(cfg, dir, env) {
  const numeric = { audioTargetLufs: cfg.audioTargetLufs, speed: env.TTS_SPEED ?? cfg.tts?.speed,
    gap: cfg.gap, lead: cfg.lead, tail: cfg.tail, volume: cfg.bgm?.volume, duck: cfg.bgm?.duck };
  for (const [key, value] of Object.entries(numeric)) {
    if (value !== undefined && (value === null || value === '' || !Number.isFinite(Number(value)))) {
      throw new Error('Invalid ' + key + ': ' + value);
    }
  }
  if (Number(numeric.speed) <= 0) throw new Error('Invalid TTS speed');
  const src = extractRawBgmSrc(cfg);
  if (src && !fs.existsSync(path.resolve(dir, src))) throw new Error('Missing BGM source: ' + src);
}

function synthesisOverrides(env) {
  // 只保存覆盖参数的摘要，防止离线重混在不同语音配置之间误用干声。
  const keys = ['TTS_PROVIDER', 'TTS_VOICE', 'TTS_MODEL', 'TTS_SPEED', 'TTS_BASE_URL'];
  return createHash('sha256').update(JSON.stringify(keys.map(k => env[k] || process.env[k] || ''))).digest('hex');
}

function assertMixReady(loaded, previous, input, overrides) {
  const { sandbox, timingsPath, timingsRel } = loaded;
  if (!fs.existsSync(timingsPath) || !sandbox.V.voice) throw new Error('Missing timings (' + timingsRel + '). Run build first.');
  const errors = [];
  verifySpokenTimings(sandbox.V, errors);
  if (previous && previous.overrides !== overrides) errors.push('TTS overrides changed');
  if (previous && previous.inputs.settings !== input.settings) errors.push('Voice configuration changed');
  if (input.provider && previous && previous.inputs.provider !== input.provider) errors.push('TTS provider changed');
  if (errors.length) throw new Error('Spoken lines no longer match timings. Run "html-video build" instead of "mix".\n' + errors.join('\n'));
}

function outputList(loaded, cfg, lang, previous) {
  const { timingsRel, audioRel, bgmRel } = loaded;
  const files = [timingsRel, audioRel, bgmRel].filter(Boolean);
  const reserved = ['index.html', 'video.config.js', ...(cfg.sceneScripts || [])].map(rel => path.resolve(loaded.videoDir, rel));
  if (files.some(rel => reserved.includes(path.resolve(loaded.videoDir, rel)))) throw new Error('Media output overlaps course source');
  for (const code of subtitleLanguages(cfg, lang)) {
    if (code) assertSinglePathComponent(code, 'language code');
    for (const ext of ['srt', 'vtt']) files.push('assets/subtitles' + (code ? '.' + code : '') + '.' + ext);
  }
  // 只清理上次成功提交拥有的产物，不能删除改为原始配乐的作者文件。
  const old = Object.keys(previous?.outputs || {}).filter(rel => !files.includes(rel) && rel !== extractRawBgmSrc(cfg));
  return { files, old };
}

function prepare(target, mix) {
  const { videoId, videoDir, ttsEnv } = target;
  const read = lang => loadVideoSandbox(ROOT, videoId, { ignoreBaked: true, lang });
  let lang = target.lang;
  let loaded = read(lang);
  const shared = loaded.sandbox.V.isSharedVoice();
  // 共用配音由基础台词提供朗读输入，显示语言只增加外挂字幕。
  if (lang && shared) { lang = ''; loaded = read(lang); }
  const cfg = getSandboxCfg(loaded.sandbox.V);
  validateConfig(cfg, videoDir, ttsEnv);
  const records = readRecords(videoDir);
  const previous = records.find(r => r.lang === lang);
  const inputs = buildInputs(loaded, lang);
  const overrides = synthesisOverrides(ttsEnv);
  if (mix) assertMixReady(loaded, previous, inputs, overrides);
  if (mix && loaded.audioRel && loaded.sandbox.V.voice.src && loaded.audioRel !== loaded.sandbox.V.voice.src) {
    throw new Error('Narration path changed. Run html-video build.');
  }
  const { files, old } = outputList(loaded, cfg, lang, previous);
  const recheck = () => {
    if (JSON.stringify(inputs) !== JSON.stringify(buildInputs(read(lang), lang))) throw new Error('Course inputs changed during build');
  };
  return { ...target, loaded, lang, records, inputs, previous, files, old, shared, recheck, mix, overrides };
}

function verificationArgs(videoId, locale, media, flags) {
  const verify = [videoId, ...locale];
  if (media) verify.push('--stamp-baked');
  if (flags.visual) verify.push('--visual');
  if (flags.strict) verify.push('--strict');
  return verify;
}

function generate(spec, job, run) {
  const { work, stage, map } = job;
  const { videoId, lang, ttsEnv, flags, loaded, mix } = spec;
  const { audioRel, bgmRel, timingsPath, timingsRel, sandbox } = loaded;
  const lines = path.join(work, 'lines.json'), cues = path.join(work, 'cues.json');
  const voiceDir = path.join(work, 'voice'), timing = path.join(stage, timingsRel);
  const env = { ...ttsEnv, VIDEO_LANG: lang, HTML_VIDEO_CANDIDATES: map, VOICE_CACHE_ONLY: mix ? '1' : '0' };
  const locale = lang ? ['--lang', lang] : [];
  const step = (bin, file, args, label) => run(bin, [path.join(TOOLS_DIR, file), ...args], '[' + videoId + '/' + (lang || 'base') + '] ' + label, env);
  const timeline = () => step(process.execPath, 'export.mjs', [videoId, lines, cues, ...locale], 'Exporting timeline');
  const media = audioRel || bgmRel || sandbox.V.scenes.some(sc => sc.lines.length);
  const py = media && resolvePython(ROOT, true);
  fs.mkdirSync(path.dirname(timing), { recursive: true });
  if (mix) fs.copyFileSync(timingsPath, timing);
  timeline();
  if (media) {
    step(py, 'voice.py', [lines, voiceDir, timing], mix ? 'Restoring dry clips' : 'Synthesizing speech');
    if (!mix) timeline();
  }
  if (audioRel || bgmRel) {
    const out = rel => rel ? path.join(stage, rel) : '';
    step(py, 'mix.py', [cues, voiceDir, out(audioRel), out(bgmRel)], 'Mixing audio');
  }
  step(process.execPath, 'verify-sync.mjs', verificationArgs(videoId, locale, media, flags), 'Verifying candidate media');
}

export function buildCourse(target, mix, run) {
  const { videoId, videoDir } = target;
  assertSinglePathComponent(videoId, 'video id');
  const release = lockCourses([videoDir]);
  try {
    const spec = prepare(target, mix);
    const { records, inputs, lang, shared, files, old, previous } = spec;
    publishMedia(videoDir, [...files, ...old, BUILD_RECORD], job => {
      generate(spec, job, run);
      spec.recheck();
      if (mix && !inputs.provider && previous) inputs.provider = previous.inputs.provider;
      recordBuild(job.stage, records, { lang, shared, inputs, overrides: spec.overrides }, files);
    });
    console.log((mix ? 'Offline remix' : 'Build') + ' complete for ' + videoId + '.');
  } finally { release(); }
}
