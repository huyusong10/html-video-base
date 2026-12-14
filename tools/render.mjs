// 无头视频导出引擎：多进程分片并行渲染 + 按幕 SHA-256 内容哈希增量缓存 + 受控 <video>/静态图解码等待
// 用法：html-video render [video-id] [output.mp4] [--workers 4] [--scene 0] [--range 5:15] [--fps 30] [--res 4k] [--scale 2] [--encoder auto|libx264|h264_nvenc|h264_qsv] [--quality 18] [--preset medium] [--lang en] [--no-cache]
import fs from 'node:fs';
import path from 'node:path';
import {
  ROOT, listVideoIds, loadVideoSandbox,
  resolveFfmpeg, getSandboxCfg,
  isBgmDisabledCfg, extractRawBgmSrc, localizeMediaRel, isMainModule,
} from './lib/paths.mjs';
import { resolveRawBgmVol, readBgmMeta, isBgmUnbakedCfg } from './lib/media-config.mjs';
import { parseCliFlags } from './lib/cli-args.mjs';
import { resolveEncoderProfile } from './lib/render-profile.mjs';

import { lockCourses } from './lib/build-files.mjs';
import { checkDelivery } from './lib/build-record.mjs';
import { assertSinglePathComponent } from './lib/media-config.mjs';
import { withVideoBrowser, loadRecordPage, captureLayout } from './lib/record-page.mjs';
import { installFrameReuseProbe } from './lib/frame-reuse.mjs';
import { buildCachedSceneSegments, sceneCacheRisk } from './lib/render-cache.mjs';
import { resolveRenderConcurrency, resolveTimeWindow, resolveStageSpec, buildUncachedChunks, buildRenderTasks } from './lib/render-plan.mjs';
import { renderSegmentToMp4, mergeRenderParts, stitchSegmentsAndAudio } from './lib/render-encode.mjs';
export { stripSceneCalls } from './lib/render-cache.mjs';
export { installFrameReuseProbe, buildCachedSceneSegments, resolveRenderConcurrency, resolveTimeWindow, resolveStageSpec, buildRenderTasks };

const RENDER_CLI_SPEC = {
  workers: { type: 'string' },
  scene: { type: 'string' },
  range: { type: 'string' },
  fps: { type: 'string' },
  lang: { type: 'string' },
  scale: { type: 'string' },
  res: { type: 'string' },
  encoder: { type: 'string' },
  codec: { type: 'string' },
  quality: { type: 'string' },
  crf: { type: 'string' },
  preset: { type: 'string' },
  'no-cache': { type: 'boolean' },
  'no-frame-reuse': { type: 'boolean' },
  'no-bgm': { type: 'boolean' },
};

function parseSceneArg(raw) {
  if (raw == null) return null;
  return raw.trim() ? Number(raw) : NaN;
}

function parseRenderArgs(rawArgv) {
  const { values, positionals } = parseCliFlags(rawArgv, RENDER_CLI_SPEC);
  return {
    opts: {
      workers: values.workers != null ? Math.max(1, parseInt(values.workers, 10) || 1) : null,
      scene: parseSceneArg(values.scene),
      range: values.range || null,
      fps: values.fps != null ? Number(values.fps) : null,
      lang: values.lang || '',
      scale: values.scale || null,
      res: values.res || null,
      encoder: values.encoder || values.codec || null,
      quality: values.quality || values.crf || null,
      preset: values.preset || null,
      noCache: Boolean(values['no-cache']),
      noFrameReuse: Boolean(values['no-frame-reuse']),
      noBgm: Boolean(values['no-bgm']),
    },
    pos: positionals,
  };
}

function findRawBgmPath(videoDir, cfg, lang) {
  const rawBase = extractRawBgmSrc(cfg);
  if (!rawBase) return null;
  if (lang) {
    const locPath = path.join(videoDir, localizeMediaRel(rawBase, lang));
    if (fs.existsSync(locPath)) return locPath;
  }
  const basePath = path.join(videoDir, rawBase);
  return fs.existsSync(basePath) ? basePath : null;
}

function resolveBgmForRender(videoDir, voice, cfg, bgmRelDefault, noBgm, lang) {
  const bgmLoop = readBgmMeta(cfg).loop;
  if (noBgm || isBgmDisabledCfg(cfg)) return { bgmPath: null, hasBgm: false, bgmVolume: 1, bgmLoop };
  const stemRel = !isBgmUnbakedCfg(cfg) && (voice.bgmSrc || bgmRelDefault);
  if (stemRel && fs.existsSync(path.join(videoDir, stemRel))) {
    return { bgmPath: path.join(videoDir, stemRel), hasBgm: true, bgmVolume: 1, bgmLoop };
  }
  const rawPath = findRawBgmPath(videoDir, cfg, lang);
  return { bgmPath: rawPath, hasBgm: Boolean(rawPath), bgmVolume: resolveRawBgmVol(cfg), bgmLoop };
}

function resolveAudioFile(videoDir, sandbox, cfg, audioRelDefault, bgmRelDefault, opts) {
  const voice = sandbox.V.voice || {};
  const audioRel = cfg.audioSrc === false ? '' : (voice.src || audioRelDefault || 'assets/soundtrack.m4a');
  const audioPath = audioRel ? path.join(videoDir, audioRel) : null;
  const bgmInfo = resolveBgmForRender(videoDir, voice, cfg, bgmRelDefault, opts.noBgm, opts.lang);
  return {
    audioPath,
    hasAudio: Boolean(audioPath && fs.existsSync(audioPath)),
    ...bgmInfo,
  };
}

function buildRenderSuffix(opts) {
  let suffix = opts.lang ? `.${opts.lang}` : '';
  if (opts.scene != null && !Number.isNaN(opts.scene)) return `${suffix}-s${String(opts.scene).padStart(2, '0')}`;
  if (opts.range) return `${suffix}-range`;
  return suffix;
}

function resolveOutAndAudio(videoId, videoDir, sandbox, cfg, opts, pos, audioRelDefault, bgmRelDefault) {
  const audioInfo = resolveAudioFile(videoDir, sandbox, cfg, audioRelDefault, bgmRelDefault, opts);
  const firstIsMp4 = pos.length === 1 && /\.mp4$/i.test(pos[0]);
  const suffix = buildRenderSuffix(opts);
  const baseName = cfg.outputName || `${videoId}.mp4`;
  const defaultOutName = suffix ? baseName.replace(/\.mp4$/i, `${suffix}.mp4`) : baseName;
  const outPath = firstIsMp4 ? path.resolve(pos[0]) : path.resolve(pos[1] || path.join(ROOT, defaultOutName));
  return { outPath, ...audioInfo };
}

async function openRenderPage(browser, origin, layout, fps, videoId, W, H, lang, scale = 1) {
  const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: scale });
  await page.addInitScript(installFrameReuseProbe);
  await loadRecordPage(page, origin, videoId, lang, layout, fps);
  return page;
}

async function renderMissingSegments({ layout, misses, workerCount, cpuBudget, tmpDir, videoId, W, H, scale = 1, fps, lang, startSec, ffmpegBin, tStartWall, reuseFrames, encodeSpec }) {
  if (!misses.length) return;
  const totalMissFrames = misses.reduce((a, s) => a + (s.f1 - s.f0), 0);
  const { groups, jobs } = buildRenderTasks(misses, workerCount, fps, tmpDir);
  const poolSize = Math.min(jobs.length, workerCount);
  // 每个任务为浏览器渲染和 JPEG 解码各留一份 CPU 预算，其余分给编码器。
  const encoderThreads = Math.max(1, Math.floor(cpuBudget / poolSize) - 2);
  const queue = jobs.slice();
  fs.mkdirSync(tmpDir, { recursive: true });
  console.log(`  Parallel render: ${poolSize} workers, ${encoderThreads} encoder threads/worker, ${jobs.length} chunks (${misses.length} uncached segments, CPU budget ${cpuBudget})`);
  let doneFrames = 0;
  let reusedFrames = 0;


  const onFrame = reused => {
    doneFrames++;
    if (reused) reusedFrames++;
    if (doneFrames % Math.max(1, fps * 2) === 0 || doneFrames === totalMissFrames) {
      const elapsed = Math.max(0.1, (Date.now() - tStartWall) / 1000);
      const pct = ((doneFrames / totalMissFrames) * 100).toFixed(1);
      const reusePct = Math.round((reusedFrames / doneFrames) * 100);
      process.stdout.write(`\r  frame ${doneFrames}/${totalMissFrames} (${pct}% · ${(doneFrames / elapsed).toFixed(1)} fps · ${reusePct}% reused)`);
    }
  };

  await withVideoBrowser(async ({ browser, server }) => {
    let firstError = null;
    await Promise.all(Array.from({ length: poolSize }, async () => {
      let page;
      try {
        page = await openRenderPage(browser, server.origin, layout, fps, videoId, W, H, lang, scale);
        while (queue.length > 0 && !firstError) {
          const seg = queue.shift();
          if (seg) await renderSegmentToMp4(page, ffmpegBin, fps, encoderThreads, startSec, seg, reuseFrames, onFrame, encodeSpec);
        }
      } catch (error) {
        if (!firstError) {
          firstError = error;
          await browser.close().catch(() => {});
        }
      } finally {
        await page?.close().catch(() => {});
      }
    }));
    if (firstError) throw firstError;
    await mergeRenderParts(groups, ffmpegBin, tmpDir);
    process.stdout.write('\n');
  });
}

export function resolveTargetVideoId(pos, defaultVideo = listVideoIds()[0] || 'starter') {
  const firstIsMp4 = pos.length === 1 && /\.mp4$/i.test(pos[0]);
  return firstIsMp4 ? defaultVideo : (pos[0] || defaultVideo);
}

export function resolveRenderTarget(rawArgv, defaultVideo = listVideoIds()[0] || 'starter', baseDir = ROOT) {
  const { opts, pos } = parseRenderArgs(rawArgv);
  const firstIsMp4 = pos.length === 1 && /\.mp4$/i.test(pos[0]);
  const videoId = resolveTargetVideoId(pos, defaultVideo);
  const outPath = firstIsMp4 ? path.resolve(baseDir, pos[0]) : path.resolve(baseDir, pos[1] || `${videoId}.mp4`);
  return { opts, pos, videoId, outPath };
}

function describeRenderAudio(hasAudio, hasBgm) {
  if (hasAudio) return hasBgm ? ' + audio+bgm' : ' + audio';
  return hasBgm ? ' + bgm' : ' (silent)';
}

function formatRenderSize(W, H, outW, outH, scale) {
  return scale === 1 ? `${W}x${H}` : `${outW}x${outH} (${W}x${H}@${scale}x)`;
}

async function runRenderCli() {
  const { opts, pos } = parseRenderArgs(process.argv.slice(2));
  const VIDEO_ID = resolveTargetVideoId(pos);
  assertSinglePathComponent(VIDEO_ID, 'video id');
  const release = lockCourses([path.join(ROOT, 'videos', VIDEO_ID)]);
  try {
    checkDelivery(ROOT, VIDEO_ID, opts.lang);
    await renderCourse(VIDEO_ID, opts, pos);
  } finally { release(); }
}

function allowSceneCache(videoDir, scenes, cfg, opts, isSlice) {
  if (opts.noCache || isSlice || !scenes.length) return false;
  const risk = sceneCacheRisk(videoDir, scenes, cfg);
  if (risk) console.log('  Scene cache disabled: ' + risk);
  return !risk;
}

async function renderCourse(VIDEO_ID, opts, pos) {
  const { sandbox, videoDir, audioRel, bgmRel } = loadVideoSandbox(ROOT, VIDEO_ID, { ignoreBaked: false, requireTimings: false, lang: opts.lang });
  const cfg = getSandboxCfg(sandbox.V);
  const { W, H, outW, outH, scale, FPS, scenes, fullDur, audioBitrate } = resolveStageSpec(sandbox.V, cfg, opts);

  const media = resolveOutAndAudio(VIDEO_ID, videoDir, sandbox, cfg, opts, pos, audioRel, bgmRel);
  const { startSec, endSec, isSlice } = resolveTimeWindow(scenes, fullDur, media.hasAudio || media.hasBgm, opts);
  const renderDur = Math.max(1 / FPS, endSec - startSec);
  const totalFrames = Math.max(1, Math.ceil(renderDur * FPS));
  if (!Number.isSafeInteger(totalFrames)) throw new Error('Render frame count exceeds the supported integer range. Reduce the FPS or selected duration.');

  const tmpDir = path.join(ROOT, '.runtime', `render-${VIDEO_ID}-${process.pid}`);
  const ffmpegBin = resolveFfmpeg(ROOT);
  const encodeSpec = resolveEncoderProfile(opts, cfg, ffmpegBin);
  const { workerCount, cpuBudget } = resolveRenderConcurrency(totalFrames, { ...opts, fps: FPS, hw: encodeSpec.hw, maxAutoWorkers: cfg.render?.maxAutoWorkers });
  const renderSpec = { scale, outW, outH, encoder: encodeSpec.encoder, quality: encodeSpec.quality, preset: encodeSpec.preset };
  const tStartWall = Date.now();

  try {
    const useSceneCache = allowSceneCache(videoDir, scenes, cfg, opts, isSlice);
    const segments = useSceneCache
      ? buildCachedSceneSegments(sandbox.V, cfg, VIDEO_ID, videoDir, totalFrames, W, H, FPS, opts.lang, media.outPath, renderSpec)
      : buildUncachedChunks(totalFrames, workerCount, tmpDir);
    const misses = segments.filter(s => !s.cached);
    if (useSceneCache && segments.length) {
      console.log('  Cache dependencies: ' + segments[0].cacheScope + '; misses: ' + (misses.map(s => s.idx).join(',') || 'none'));
    }
    const cacheInfo = useSceneCache ? ` [cache ${segments.length - misses.length}/${segments.length} scenes hit]` : '';

    console.log(
      `Rendering [${VIDEO_ID}] ${formatRenderSize(W, H, outW, outH, scale)} @ ${FPS}fps [${encodeSpec.encoder}] · ${totalFrames} frames ` +
      `(${startSec.toFixed(2)}s..${endSec.toFixed(2)}s)${cacheInfo}${describeRenderAudio(media.hasAudio, media.hasBgm)} -> ${media.outPath}`
    );

    await renderMissingSegments({
      layout: captureLayout(sandbox.V), misses, workerCount, cpuBudget, tmpDir, videoId: VIDEO_ID, W, H, scale, fps: FPS, lang: opts.lang,
      startSec, ffmpegBin, tStartWall, reuseFrames: !opts.noFrameReuse, encodeSpec,
    });

    await stitchSegmentsAndAudio({
      segments, tmpDir, ffmpegBin, ...media,
      audioBitrate, isSlice, startSec, renderDur,
    });

    console.log(`Done in ${((Date.now() - tStartWall) / 1000).toFixed(1)}s: ${media.outPath}`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

if (isMainModule(import.meta.url)) await runRenderCli();
