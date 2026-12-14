import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { resolveRenderScale } from './render-profile.mjs';
export function resolveTimeWindow(scenes, fullDur, hasAudio, opts) {
  if (opts.scene != null) {
    if (!Number.isInteger(opts.scene) || opts.scene < 0 || opts.scene >= scenes.length) {
      throw new Error(`--scene ${opts.scene} out of range (0..${scenes.length - 1})`);
    }
    const sc = scenes[opts.scene];
    return { startSec: sc.start, endSec: sc.start + sc.duration, isSlice: true };
  }
  if (opts.range) {
    const parts = String(opts.range).split(':');
    const [a, b] = parts.map(Number);
    if (parts.length !== 2 || !Number.isFinite(a) || !Number.isFinite(b) || b <= a) {
      throw new Error(`Invalid --range "${opts.range}". Expected format like --range 5:18.5`);
    }
    const startSec = Math.max(0, a), endSec = Math.min(fullDur + 0.5, b);
    if (endSec <= startSec) throw new Error(`--range "${opts.range}" does not overlap the video (0..${fullDur + 0.5}).`);
    return { startSec, endSec, isSlice: true };
  }
  return { startSec: 0, endSec: fullDur + (hasAudio ? 0.4 : 0), isSlice: false };
}

export function buildUncachedChunks(totalFrames, workerCount, tmpDir) {
  fs.mkdirSync(tmpDir, { recursive: true });
  const chunks = [];
  const baseChunk = Math.floor(totalFrames / workerCount);
  const rem = totalFrames % workerCount;
  let cursor = 0;
  for (let w = 0; w < workerCount; w++) {
    const len = baseChunk + (w < rem ? 1 : 0);
    const partPath = path.join(tmpDir, `part-${String(w).padStart(2, '0')}.mp4`);
    chunks.push({ idx: w, f0: cursor, f1: cursor + len, partPath, cached: false });
    cursor += len;
  }
  return chunks;
}

export function buildRenderTasks(misses, workerCount, fps, tmpDir) {
  const totalFrames = misses.reduce((sum, segment) => sum + segment.f1 - segment.f0, 0);
  const targetFrames = Math.max(Math.ceil(fps * 10), Math.ceil(totalFrames / (workerCount * 2)));
  const groups = misses.map(segment => {
    const length = segment.f1 - segment.f0;
    const count = workerCount > 1 ? Math.ceil(length / targetFrames) : 1;
    const parts = Array.from({ length: count }, (_, index) => ({
      ...segment,
      f0: segment.f0 + Math.floor(length * index / count),
      f1: segment.f0 + Math.floor(length * (index + 1) / count),
      partPath: count === 1 ? segment.partPath : path.join(tmpDir, `scene-${segment.idx}-part-${index}.mp4`),
    }));
    return { segment, parts };
  });
  const jobs = groups.flatMap(group => group.parts).sort((a, b) => (b.f1 - b.f0) - (a.f1 - a.f0));
  return { groups, jobs };
}

export function resolveRenderConcurrency(totalFrames, opts, cpuCount = os.availableParallelism?.() || os.cpus().length) {
  const cpuBudget = Math.max(1, cpuCount - 1);
  const maxWorkers = Math.max(1, Math.floor(cpuBudget / 3));
  const frameBudget = Math.max(1, Math.ceil(totalFrames / ((opts.fps || 30) * 10)));
  const rawCap = opts.maxAutoWorkers == null ? 8 : Math.max(1, Math.floor(positiveRenderNumber(opts.maxAutoWorkers, 'render.maxAutoWorkers')));
  const autoCap = opts.hw ? Math.min(rawCap, 4) : rawCap;
  const autoWorkers = Math.min(8, maxWorkers, frameBudget, autoCap);
  const envWorkers = process.env.WORKERS ? Math.max(1, parseInt(process.env.WORKERS, 10) || 1) : null;
  return { workerCount: Math.min(totalFrames, maxWorkers, opts.workers || envWorkers || autoWorkers), cpuBudget };
}

function positiveRenderNumber(value, label) {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) {
    throw new Error(`Invalid ${label}: ${value}. Expected a finite positive number.`);
  }
  return number;
}

function renderDimension(value, label) {
  const number = positiveRenderNumber(value, label);
  if (!Number.isInteger(number) || number % 2 !== 0) {
    throw new Error(`${label} must be a positive even integer for MP4 output (received ${value}).`);
  }
  return number;
}

export function resolveStageSpec(V, cfg, opts = {}) {
  const W = renderDimension(cfg.width ?? 1920, 'Stage width');
  const H = renderDimension(cfg.height ?? 1080, 'Stage height');
  const { scale, outW, outH } = resolveRenderScale(opts, cfg, W, H);
  return {
    W,
    H,
    outW,
    outH,
    scale,
    FPS: positiveRenderNumber(opts.fps ?? (process.env.FPS || (cfg.fps ?? 30)), 'FPS'),
    scenes: V.scenes || [],
    fullDur: positiveRenderNumber(V.totalDuration ?? V.duration ?? 1, 'Video duration'),
    audioBitrate: cfg.audioBitrate || '160k',
  };
}
