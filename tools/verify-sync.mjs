// 语义词锚硬门禁、五维音画同步校验、bakedLayout 固化与外挂字幕 (.vtt/.srt) 同步工具
// 用法：node tools/verify-sync.mjs [video-id ...] [--stamp-baked] [--visual] [--strict] [--lang en]
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { ROOT, listVideoIds, loadVideoSandbox, resolveFfmpeg, probeSceneAnchors, getSandboxCfg, isBgmDisabledCfg, isBgmUnbakedCfg, extractRawBgmSrc, isMainModule } from './lib/paths.mjs';
import { parseCliFlags } from './lib/cli-args.mjs';
import { writeSubtitleFiles } from './lib/subtitles.mjs';
import { writeUtf8FileAtomic } from './lib/file-output.mjs';
import { writePauseReport } from './lib/pause-report.mjs';
import { spokenInputStatus } from './lib/speech-input.mjs';
import { auditVideos } from './audit-visual.mjs';

const round3 = n => Math.round(Number(n) * 1000) / 1000;

function normalizeLegacyLineSegs(lineSegs) {
  if (!Array.isArray(lineSegs)) return [];
  let prev = 0;
  return lineSegs.map(item => {
    if (!Array.isArray(item) || item.length >= 3) return item;
    const end = round3(Number(item[0]) || prev);
    const triple = [round3(prev), end, item[1]];
    prev = end;
    return triple;
  });
}

function resolveVoiceSubCuesGrid(voice) {
  if (Array.isArray(voice.subCues) && voice.subCues.length) return voice.subCues;
  if (!Array.isArray(voice.segs)) return [];
  return voice.segs.map(scSegs => (Array.isArray(scSegs) ? scSegs.map(normalizeLegacyLineSegs) : []));
}

function computeSceneSubCuesGrid(scenes) {
  return scenes.map(sc => {
    let subCursor = 0;
    return sc.cues.map(cue => {
      const lineSubs = [];
      while (subCursor < sc.subCues.length && sc.subCues[subCursor].start < cue.end - 0.01) {
        const s = sc.subCues[subCursor++];
        lineSubs.push([round3(s.start - cue.start), round3(s.end - cue.start), s.text]);
      }
      return lineSubs;
    });
  });
}

function stampSharedVoiceLocaleSubs(videoId, videoDir, V, projectRoot = ROOT) {
  const cfg = getSandboxCfg(V);
  if (!(cfg && (cfg.sharedVoice || cfg.voiceLang) && Array.isArray(cfg.locales))) return;
  const baseLang = String(cfg.lang || 'zh-CN').toLowerCase();
  for (const item of cfg.locales) {
    const code = typeof item === 'string' ? item : item && item.code;
    if (!code || code.toLowerCase() === baseLang) continue;
    const { sandbox } = loadVideoSandbox(projectRoot, videoId, { ignoreBaked: false, requireTimings: false, lang: code });
    writeSubtitleFiles(videoDir, sandbox.V, code);
  }
}

export function stampBakedLayout(videoId, lang = '', projectRoot = ROOT) {
  const { sandbox, videoDir, timingsPath, bgmRel } = loadVideoSandbox(projectRoot, videoId, { ignoreBaked: true, requireTimings: true, lang });
  const V = sandbox.V;
  if (!V.voice) V.voice = {};
  if (lang && !V.voice.lang) V.voice.lang = lang;
  const bakedLayout = {
    ...(lang ? { lang } : {}),
    duration: round3(V.duration),
    scenes: V.scenes.map(sc => ({
      start: round3(sc.start),
      duration: round3(sc.duration),
      cues: sc.cues.map(c => [round3(c.start), round3(c.end)]),
    })),
  };

  V.voice.subCues = computeSceneSubCuesGrid(V.scenes);
  if (!bgmRel && V.voice.bgmSrc) {
    fs.rmSync(path.join(videoDir, V.voice.bgmSrc), { force: true });
  }
  const candBgm = bgmRel ? (V.voice.bgmSrc || bgmRel) : null;
  if (candBgm && fs.existsSync(path.join(videoDir, candBgm))) V.voice.bgmSrc = candBgm;
  else delete V.voice.bgmSrc;
  V.voice.bakedLayout = bakedLayout;

  const out = [
    '/* 配音时长（秒）、词边界字幕分段、30Hz 语音包络与固化时间轴，由构建管线生成并校验。 */',
    'window.V = window.V || {};',
    'V.voice = ' + JSON.stringify(V.voice) + ';',
    'if (V.captureVoice) V.captureVoice(V.voice);',
    '',
  ].join('\n');
  writeUtf8FileAtomic(timingsPath, out);
  writeSubtitleFiles(videoDir, V, lang);
  if (!lang) stampSharedVoiceLocaleSubs(videoId, videoDir, V, projectRoot);
  console.log(`[${videoId}] Stamped bakedLayout & subtitles -> ${path.relative(projectRoot, timingsPath)} (duration=${bakedLayout.duration}s)`);
}

function checkSingleLineTextAndWords(si, li, cue, dur, lSubs, lWords, speech, errors) {
  if (!lSubs.length && !lWords.length) {
    errors.push(`S${si}L${li}: Missing both subCues and words in timings.js`);
  }
  if (lSubs.length) {
    const subText = lSubs.map(x => x[2]).join('');
    if (speech.key(cue.text) !== speech.key(subText)) {
      errors.push(`S${si}L${li}: Subtitle text mismatch:\n    scene: ${cue.text}\n    sub  : ${subText}`);
    }
    const subEnd = lSubs[lSubs.length - 1][1];
    if (Math.abs(subEnd - dur) > 0.15) errors.push(`S${si}L${li}: Last subCue end (${subEnd}s) != voice duration (${dur}s)`);
  }
  if (lWords.length) {
    const wordText = lWords.map(x => x[1]).join('');
    const expected = speech.key(cue.spoken), actual = speech.key(wordText);
    if (actual !== expected && speech.key(speech.speak(wordText)) !== expected) {
      errors.push(`S${si}L${li}: Word-boundary text mismatch:\n    expected: ${expected}\n    actual  : ${actual}`);
    }
    const lastWordStart = lWords[lWords.length - 1][0];
    if (lastWordStart > dur || dur - lastWordStart > 1.8) {
      errors.push(`S${si}L${li}: Last word start (${lastWordStart}s) out of range for duration (${dur}s)`);
    }
  }
}

function verifySceneLinesTimings(sc, si, sDurs, sSubs, sWords, speech, errors) {
  let count = 0;
  for (let li = 0; li < sc.cues.length; li++) {
    count++;
    const lSubs = (sSubs && sSubs[li]) || [];
    const lWords = (sWords && sWords[li]) || [];
    checkSingleLineTextAndWords(si, li, sc.cues[li], sDurs[li], lSubs, lWords, speech, errors);
  }
  return count;
}

function verifyScenesAndTimings(V, voice, errors) {
  const durs = voice.durations || [], words = voice.words || [];
  const sharedSecondary = Boolean(V.isSharedVoice && V.isSharedVoice() && V.isSecondaryLocale && V.isSecondaryLocale());
  const subs = sharedSecondary ? computeSceneSubCuesGrid(V.scenes) : resolveVoiceSubCuesGrid(voice);
  if (V.scenes.length !== durs.length) {
    errors.push(`Scene count mismatch: scenes=${V.scenes.length}, timings.durations=${durs.length}`);
  }
  let totalLines = 0;
  for (let si = 0; si < V.scenes.length; si++) {
    const sc = V.scenes[si], sDurs = durs[si] || [];
    if (sc.cues.length !== sDurs.length) {
      errors.push(`Scene ${si} (${sc.title}) line count mismatch: scene=${sc.cues.length}, timings=${sDurs.length}`);
      continue;
    }
    totalLines += verifySceneLinesTimings(sc, si, sDurs, subs[si], words[si], V._speech, errors);
  }
  return totalLines;
}

function verifyBakedLayoutMatch(V, voice, videoId, errors) {
  const b = voice.bakedLayout;
  if (!b) {
    errors.push(`Missing V.voice.bakedLayout in timings.js (run "html-video verify ${videoId} --stamp-baked")`);
    return;
  }
  if (Math.abs(b.duration - V.duration) > 0.01) {
    errors.push(`bakedLayout.duration (${b.duration}s) != dynamic V.duration (${V.duration.toFixed(3)}s). Re-build audio!`);
  }
  if (!Array.isArray(b.scenes) || b.scenes.length !== V.scenes.length) {
    errors.push('bakedLayout.scenes length mismatch');
    return;
  }
  for (let si = 0; si < V.scenes.length; si++) {
    const sc = V.scenes[si], bSc = b.scenes[si];
    if (Math.abs(sc.start - bSc.start) > 0.01 || Math.abs(sc.duration - bSc.duration) > 0.01) {
      errors.push(`Scene ${si} drifted from bakedLayout`);
    }
    for (let li = 0; li < sc.cues.length; li++) {
      const c = sc.cues[li], bc = bSc.cues && bSc.cues[li];
      if (!bc || Math.abs(c.start - bc[0]) > 0.01 || Math.abs(c.end - bc[1]) > 0.01) {
        errors.push(`S${si}L${li} cue drifted from bakedLayout`);
      }
    }
  }
}

function collectAbsSfxTimes(V, sc, si, globalEvents) {
  let rawSfx = [];
  try {
    rawSfx = typeof sc.sfx === 'function' ? sc.sfx(V.makeCtx ? V.makeCtx(sc, si) : null) : (sc.sfx || []);
  } catch {}
  const list = Array.isArray(rawSfx) ? rawSfx : [];
  return [
    ...list.map(ev => sc.start + Number((ev && ev.at) ?? -999)),
    ...globalEvents.map(ev => Number((ev && ev.at) ?? -999)),
  ].filter(Number.isFinite);
}

function rmsInSampleWindow(samples, sr, t0, t1) {
  const i0 = Math.max(0, Math.floor(t0 * sr));
  const i1 = Math.min(samples.length, Math.floor(t1 * sr));
  if (i1 <= i0) return 0;
  let sum = 0;
  for (let i = i0; i < i1; i++) sum += samples[i] * samples[i];
  return Math.sqrt(sum / (i1 - i0));
}

function verifyDecodedWaveform(V, cfg, samples, sr, videoId, totalLines, errors) {
  const actualDur = samples.length / sr;
  const durDiff = Math.abs(actualDur - V.duration);
  if (durDiff > 0.08) {
    errors.push(`Physical soundtrack duration (${actualDur.toFixed(3)}s) differs from V.duration (${V.duration.toFixed(3)}s)`);
  }
  const globalEvents = Array.isArray(cfg.sfx && cfg.sfx.events) ? cfg.sfx.events : [];
  for (let si = 0; si < V.scenes.length; si++) {
    const sc = V.scenes[si];
    const absSfx = collectAbsSfxTimes(V, sc, si, globalEvents);
    for (let li = 0; li < sc.cues.length; li++) {
      const absStart = sc.start + sc.cues[li].start, absEnd = sc.start + sc.cues[li].end;
      const rmsVoice = rmsInSampleWindow(samples, sr, absStart, absEnd);
      const rmsGap = rmsInSampleWindow(samples, sr, absEnd + 0.05, Math.min(actualDur, absEnd + 0.22));
      const hasGapSfx = absSfx.some(ts => ts >= absEnd - 0.12 && ts <= absEnd + 0.28);
      if (rmsVoice < 0.08) errors.push(`S${si}L${li}: Voice RMS too low (${rmsVoice.toFixed(3)})`);
      else if (!hasGapSfx && rmsGap > 0 && rmsVoice < rmsGap * 1.8) {
        errors.push(`S${si}L${li}: Voice/Gap RMS contrast too low (voice=${rmsVoice.toFixed(3)}, gap=${rmsGap.toFixed(3)})`);
      }
    }
  }
  console.log(`[${videoId}] Audio verified: V.duration=${V.duration.toFixed(3)}s, m4a=${actualDur.toFixed(3)}s (diff=${durDiff.toFixed(4)}s), scenes=${V.scenes.length}, lines=${totalLines}`);
}

function verifyBgmStem(videoDir, V, cfg, voice, ffmpegBin, errors) {
  if (isBgmDisabledCfg(cfg)) return;
  if (isBgmUnbakedCfg(cfg) && !voice.bgmSrc) {
    const sharedBgm = path.join(videoDir, extractRawBgmSrc(cfg));
    if (!fs.existsSync(sharedBgm)) errors.push(`Missing shared unbaked BGM file: ${sharedBgm}`);
    return;
  }
  if (!voice.bgmSrc) return;
  const bgmPath = path.join(videoDir, voice.bgmSrc);
  if (!fs.existsSync(bgmPath)) { errors.push(`Missing physical BGM stem: ${bgmPath}`); return; }
  const sr = 8000;
  const dec = spawnSync(ffmpegBin, ['-v', 'error', '-i', bgmPath, '-f', 'f32le', '-ac', '1', '-ar', String(sr), '-'], { maxBuffer: 60 * 1024 * 1024 });
  if (dec.status !== 0 || !dec.stdout || !dec.stdout.byteLength) {
    errors.push(`Failed to decode BGM stem ${bgmPath} via ffmpeg`);
    return;
  }
  const bgmDur = Math.floor(dec.stdout.byteLength / 4) / sr;
  if (Math.abs(bgmDur - V.duration) > 0.12) {
    errors.push(`Physical BGM duration (${bgmDur.toFixed(3)}s) differs from V.duration (${V.duration.toFixed(3)}s)`);
  }
}

function verifyPhysicalAudio(videoId, videoDir, V, cfg, voice, audioRelFallback, ffmpegBin, totalLines, errors) {
  if (cfg.audioSrc === false || voice.src === false) {
    verifyBgmStem(videoDir, V, cfg, voice, ffmpegBin, errors);
    return;
  }
  const audioPath = path.join(videoDir, voice.src || audioRelFallback || 'assets/soundtrack.m4a');
  if (!fs.existsSync(audioPath)) { errors.push(`Missing physical audio file: ${audioPath}`); return; }
  const sr = 16000;
  const dec = spawnSync(ffmpegBin, ['-v', 'error', '-i', audioPath, '-f', 'f32le', '-ac', '1', '-ar', String(sr), '-'], { maxBuffer: 120 * 1024 * 1024 });
  if (dec.status !== 0 || !dec.stdout || !dec.stdout.byteLength) {
    errors.push(`Failed to decode ${audioPath} via ffmpeg`);
    return;
  }
  const samples = new Float32Array(dec.stdout.buffer, dec.stdout.byteOffset, Math.floor(dec.stdout.byteLength / 4));
  verifyDecodedWaveform(V, cfg, samples, sr, videoId, totalLines, errors);
  verifyBgmStem(videoDir, V, cfg, voice, ffmpegBin, errors);
}

function isVoiceFreeVerified(videoId, videoDir, V, cfg, bgmRel, totalSceneLines, errors) {
  if (cfg.audioSrc !== false || totalSceneLines > 0 || V.voice) return false;
  if (!bgmRel) {
    if (!errors.length) console.log(`[${videoId}] Pure-visual mode verified: V.duration=${V.duration.toFixed(3)}s, scenes=${V.scenes.length}`);
    return true;
  }
  const rawBgm = !isBgmDisabledCfg(cfg) && extractRawBgmSrc(cfg);
  if (rawBgm && fs.existsSync(path.join(videoDir, rawBgm))) {
    if (!errors.length) console.log(`[${videoId}] Pure-visual + external BGM verified: V.duration=${V.duration.toFixed(3)}s, bgm=${rawBgm}`);
    return true;
  }
  return false;
}

export function verifySpokenTimings(V, errors) {
  const voice = V.voice || {};
  const status = spokenInputStatus(V, voice);
  const hasUnrecordedOverride = status === 'unrecorded' && V.scenes.some(scene =>
    scene.lines.some((line, index) => line.speechText !== undefined && V._speech.speak(line.text) !== scene.cues[index].spoken));
  if (status === 'changed' || hasUnrecordedOverride) {
    errors.push('Spoken input differs from the recorded audio or has not been recorded. Run the build command; an offline mix cannot update speech.');
  }
  return verifyScenesAndTimings(V, voice, errors);
}

export function verifyVideo(videoId, ffmpegBin, lang = '', projectRoot = ROOT) {
  const errors = [];
  const { sandbox: dynamicSb, videoDir, audioRel, bgmRel } = loadVideoSandbox(projectRoot, videoId, { ignoreBaked: true, requireTimings: false, lang });
  const { sandbox: runtimeSb } = loadVideoSandbox(projectRoot, videoId, { ignoreBaked: false, requireTimings: false, lang });
  const V = dynamicSb.V;
  const cfg = getSandboxCfg(V);
  if (runtimeSb.V.config.pauseReport === true) {
    const report = writePauseReport(projectRoot, videoId, lang, runtimeSb.V);
    console.log(`[${videoId}] Pause report -> ${path.relative(projectRoot, report)}`);
  }

  for (const ae of probeSceneAnchors(dynamicSb)) errors.push(`Broken anchor: ${ae}`);

  const totalSceneLines = V.scenes.reduce((acc, sc) => acc + (sc.lines ? sc.lines.length : 0), 0);
  if (isVoiceFreeVerified(videoId, videoDir, V, cfg, bgmRel, totalSceneLines, errors)) return errors;
  if (!V.voice) {
    errors.push(`Missing timings file for '${videoId}'. Run "html-video build ${videoId}".`);
    return errors;
  }

  const totalLines = verifySpokenTimings(V, errors);
  verifyBakedLayoutMatch(V, V.voice, videoId, errors);
  if (Math.abs(runtimeSb.V.duration - V.duration) > 0.01) {
    errors.push(`Runtime V.duration (${runtimeSb.V.duration}) != dynamic V.duration (${V.duration})`);
  }
  verifyPhysicalAudio(videoId, videoDir, V, cfg, V.voice, audioRel, ffmpegBin, totalLines, errors);
  return errors;
}

function parseVerifyCliArgs(rawInput) {
  const { values, positionals } = parseCliFlags(rawInput, {
    lang: { type: 'string' },
    'stamp-baked': { type: 'boolean' },
    visual: { type: 'boolean' },
    strict: { type: 'boolean' },
  });
  return {
    stampFlag: Boolean(values['stamp-baked']),
    visualFlag: Boolean(values.visual),
    strictFlag: Boolean(values.strict),
    lang: values.lang || '',
    targetVideos: positionals.length ? positionals : listVideoIds(),
  };
}

async function runVerifyCli() {
  const opts = parseVerifyCliArgs(process.argv.slice(2));
  if (!opts.targetVideos.length) { console.log('No videos found under videos/.'); return; }
  const ffmpegBin = resolveFfmpeg(ROOT);
  let hasError = false;

  for (const v of opts.targetVideos) {
    if (opts.stampFlag) stampBakedLayout(v, opts.lang);
    const errs = verifyVideo(v, ffmpegBin, opts.lang);
    if (errs.length) {
      hasError = true;
      console.error(`\n❌ [${v}] SYNC VERIFICATION FAILED (${errs.length} issue(s)):`);
      for (const e of errs) console.error(`  - ${e}`);
    } else {
      console.log(`✅ [${v}] All audio-visual sync checks PASSED.`);
    }
  }

  if (opts.visualFlag) {
    const { errors: vErrs } = await auditVideos(opts.targetVideos, { strict: opts.strictFlag, lang: opts.lang });
    if (vErrs > 0) hasError = true;
  }
  if (hasError) process.exit(1);
}

if (isMainModule(import.meta.url)) await runVerifyCli();
