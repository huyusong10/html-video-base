// 渲染分辨率预设、编码器配置解析与并行切片调度单测
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { resolveEncoderProfile, resolveRenderScale } from '../../tools/lib/render-profile.mjs';
import { buildRenderTasks, resolveRenderConcurrency, resolveRenderTarget } from '../../tools/render.mjs';
import { parseStoryboardArgs } from '../../tools/storyboard.mjs';

test('render scale presets and validation', () => {
  assert.deepEqual(resolveRenderScale({}, {}, 1920, 1080), { scale: 1, outW: 1920, outH: 1080 });
  assert.deepEqual(resolveRenderScale({ scale: '2' }, {}, 1920, 1080), { scale: 2, outW: 3840, outH: 2160 });
  assert.deepEqual(resolveRenderScale({ res: '4k' }, {}, 1920, 1080), { scale: 2, outW: 3840, outH: 2160 });
  assert.deepEqual(resolveRenderScale({ res: '2k' }, {}, 1920, 1080), { scale: 2560 / 1920, outW: 2560, outH: 1440 });
  assert.deepEqual(resolveRenderScale({ res: '720p' }, {}, 1920, 1080), { scale: 1280 / 1920, outW: 1280, outH: 720 });
  assert.deepEqual(resolveRenderScale({ res: '3840x2160' }, {}, 1920, 1080), { scale: 2, outW: 3840, outH: 2160 });
  assert.deepEqual(resolveRenderScale({ res: '4k' }, {}, 1080, 1920), { scale: 2, outW: 2160, outH: 3840 });
  assert.deepEqual(resolveRenderScale({}, { render: { res: '4k' } }, 1920, 1080), { scale: 2, outW: 3840, outH: 2160 });

  assert.throws(() => resolveRenderScale({ scale: 2, res: '4k' }, {}, 1920, 1080), /not both/i);
  assert.throws(() => resolveRenderScale({ res: '1920x1200' }, {}, 1920, 1080), /aspect ratio/i);
  assert.throws(() => resolveRenderScale({ res: '1921x1080' }, {}, 1920, 1080), /even integers/i);
  assert.throws(() => resolveRenderScale({ res: 'unknown' }, {}, 1920, 1080), /Invalid --res/i);
  assert.throws(() => resolveRenderScale({ scale: '0' }, {}, 1920, 1080), /Invalid render scale/i);
  assert.throws(() => resolveRenderScale({ scale: '1.001' }, {}, 1920, 1080), /exact positive even integers/i);
});

test('encoder profile resolution and auto fallback probing', () => {
  const sw = resolveEncoderProfile({}, {}, 'ffmpeg');
  assert.equal(sw.encoder, 'libx264');
  assert.equal(sw.hw, false);
  assert.deepEqual(sw.buildArgs(8), ['-c:v', 'libx264', '-threads', '8', '-preset', 'medium', '-crf', '18', '-pix_fmt', 'yuv420p']);

  const hevc = resolveEncoderProfile({ encoder: 'hevc', quality: '22', preset: 'slow' }, {}, 'ffmpeg');
  assert.equal(hevc.encoder, 'libx265');
  assert.ok(hevc.buildArgs(4).includes('hvc1'));
  assert.ok(hevc.buildArgs(4).includes('22'));

  const nvenc = resolveEncoderProfile({ encoder: 'h264_nvenc' }, {}, 'ffmpeg');
  assert.equal(nvenc.hw, true);
  assert.deepEqual(nvenc.buildArgs(8), ['-c:v', 'h264_nvenc', '-preset', 'p5', '-rc', 'vbr', '-cq', '19', '-b:v', '0', '-pix_fmt', 'yuv420p']);

  const qsv = resolveEncoderProfile({ encoder: 'qsv' }, {}, 'ffmpeg');
  assert.equal(qsv.encoder, 'h264_qsv');
  assert.equal(qsv.hw, true);
  assert.deepEqual(qsv.buildArgs(8), ['-c:v', 'h264_qsv', '-preset', 'medium', '-global_quality', '20', '-pix_fmt', 'nv12']);

  const amf = resolveEncoderProfile({ encoder: 'amf' }, {}, 'ffmpeg');
  assert.equal(amf.encoder, 'h264_amf');
  assert.equal(amf.hw, true);
  assert.deepEqual(amf.buildArgs(8), ['-c:v', 'h264_amf', '-quality', 'quality', '-rc', 'cqp', '-qp_i', '19', '-qp_p', '19', '-pix_fmt', 'yuv420p']);

  const seen = [];
  const autoQsv = resolveEncoderProfile({ encoder: 'auto' }, {}, 'ffmpeg', (_bin, name) => {
    seen.push(name);
    return name === 'h264_qsv';
  });
  assert.equal(autoQsv.encoder, 'h264_qsv');
  assert.deepEqual(seen, ['h264_nvenc', 'h264_qsv']);

  const autoFallback = resolveEncoderProfile({ encoder: 'auto:hevc' }, {}, 'ffmpeg', (_bin, name) => name === 'libx265');
  assert.equal(autoFallback.encoder, 'libx265');
  assert.equal(autoFallback.hw, false);

  assert.throws(() => resolveEncoderProfile({ encoder: 'bad_codec' }, {}, 'ffmpeg'), /Unsupported video encoder/i);
  assert.throws(() => resolveEncoderProfile({ quality: '99' }, {}, 'ffmpeg'), /Invalid render quality/i);
});

test('render worker concurrency and balanced task chunking', () => {
  const original = process.env.WORKERS;
  delete process.env.WORKERS;
  try {
    assert.deepEqual(resolveRenderConcurrency(600, {}, 32), { workerCount: 2, cpuBudget: 31 });
    assert.equal(resolveRenderConcurrency(2400, {}, 32).workerCount, 8);
    assert.equal(resolveRenderConcurrency(120, {}, 32).workerCount, 1);
    assert.equal(resolveRenderConcurrency(2400, { maxAutoWorkers: 2 }, 32).workerCount, 2);
    assert.equal(resolveRenderConcurrency(2400, { maxAutoWorkers: 2, workers: 4 }, 32).workerCount, 4);
    assert.equal(resolveRenderConcurrency(60, {}, 32).workerCount, 1);
    assert.equal(resolveRenderConcurrency(600, { workers: 100 }, 8).workerCount, 2);
    assert.equal(resolveRenderConcurrency(600, { workers: 8 }, 1).workerCount, 1);
    process.env.WORKERS = '3';
    assert.equal(resolveRenderConcurrency(600, {}, 32).workerCount, 3);
    assert.equal(resolveRenderConcurrency(600, { workers: 2 }, 32).workerCount, 2);
  } finally {
    if (original === undefined) delete process.env.WORKERS;
    else process.env.WORKERS = original;
  }

  const segments = [
    { idx: 0, f0: 3, f1: 1003, partPath: '/cache/long.mp4' },
    { idx: 1, f0: 1003, f1: 1009, partPath: '/cache/short.mp4' },
  ];
  const { groups, jobs } = buildRenderTasks(segments, 4, 1, '/temporary');
  assert.ok(groups[0].parts.length > 4);
  for (const { segment, parts } of groups) {
    assert.equal(parts[0].f0, segment.f0);
    assert.equal(parts.at(-1).f1, segment.f1);
    parts.slice(1).forEach((part, i) => assert.equal(part.f0, parts[i].f1));
  }
  assert.equal(groups[1].parts[0].partPath, segments[1].partPath);
  assert.equal(jobs.at(-1).idx, 1);
  assert.deepEqual(buildRenderTasks(segments, 1, 1, '/temporary').jobs.map(job => job.partPath), segments.map(segment => segment.partPath));
  assert.deepEqual(buildRenderTasks([], 4, 30, '/temporary').jobs, []);
});

test('render and storyboard CLI shortcut arguments handle mixed-case extensions and Unicode spaces', () => {
  const implicitRender = resolveRenderTarget(['导出 文件.MP4'], 'demo');
  assert.equal(implicitRender.videoId, 'demo');
  assert.equal(path.basename(implicitRender.outPath), '导出 文件.MP4');

  const explicitRender = resolveRenderTarget(['video.MP4', 'explicit.MP4'], 'demo');
  assert.equal(explicitRender.videoId, 'video.MP4');
  assert.equal(path.basename(explicitRender.outPath), 'explicit.MP4');

  const implicitBoard = parseStoryboardArgs(['导出 文件.HtMl'], 'demo');
  assert.equal(implicitBoard.videoId, 'demo');
  assert.equal(path.basename(implicitBoard.outHtml), '导出 文件.HtMl');

  const explicitBoard = parseStoryboardArgs(['video.HtMl', 'explicit.HtMl'], 'demo');
  assert.equal(explicitBoard.videoId, 'video.HtMl');
  assert.equal(path.basename(explicitBoard.outHtml), 'explicit.HtMl');
});
