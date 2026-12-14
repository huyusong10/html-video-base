import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
function writeConcatList(listFile, segments) {
  const body = segments.map(s => `file '${s.partPath.replace(/\\/g, '/').replace(/'/g, "'\\''")}'`).join('\n') + '\n';
  fs.writeFileSync(listFile, body, 'utf8');
}

export async function mergeRenderParts(groups, ffmpegBin, tmpDir) {
  for (const { segment, parts } of groups) {
    if (parts.length === 1) continue;
    const listFile = path.join(tmpDir, `scene-${segment.idx}-concat.txt`);
    const tmpOut = `${segment.partPath}.${process.pid}.tmp.mp4`;
    writeConcatList(listFile, parts);
    try {
      await runFfmpeg(ffmpegBin, ['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', listFile, '-c', 'copy', tmpOut]);
      fs.renameSync(tmpOut, segment.partPath);
    } finally {
      fs.rmSync(tmpOut, { force: true });
    }
  }
}

function runFfmpeg(bin, args) {
  return new Promise((res, rej) => {
    const p = spawn(bin, args, { stdio: ['ignore', 'inherit', 'inherit'] });
    p.once('error', error => rej(new Error(`Cannot start ffmpeg: ${bin}`, { cause: error })));
    p.on('close', code => (code === 0 ? res() : rej(new Error(`ffmpeg exit ${code}`))));
  });
}

function observeEncoderExit(child) {
  let inputError = null;
  child.stdin?.on('error', error => { inputError = error; });
  return new Promise(resolve => {
    child.once('error', error => resolve({ error }));
    child.once('close', (code, signal) => resolve({ error: inputError, code, signal }));
  });
}

function encoderExitError(result, index) {
  return new Error(`ffmpeg seg ${index} stopped before encoding completed (exit ${result.code ?? result.signal ?? 'unknown'})`, { cause: result.error });
}

function duringEncoding(step, finished, index) {
  return Promise.race([step, finished.then(result => { throw encoderExitError(result, index); })]);
}

function writeEncodedFrame(input, buffer, index) {
  return new Promise((resolve, reject) => {
    input.write(buffer, error => {
      if (error) reject(new Error(`ffmpeg seg ${index} input write failed`, { cause: error }));
      else resolve();
    });
  });
}

async function writeSegmentFrames(page, input, fps, startSec, seg, reuseFrames, onFrame) {
  await page.evaluate(() => { window.__prevStageSig = null; });
  let prevBuf = null;
  for (let f = seg.f0; f < seg.f1; f++) {
    const sec = startSec + f / fps;
    const same = reuseFrames
      ? await page.evaluate(s => window.__seekAndDedupe(s), sec)
      : (await page.evaluate(s => window.V.seekToAsync(s), sec), false);
    const reused = Boolean(same && prevBuf);
    const buf = reused ? prevBuf : await page.screenshot({ type: 'jpeg', quality: 92 });
    prevBuf = buf;
    await writeEncodedFrame(input, buf, seg.idx);
    onFrame(reused);
  }
}

export async function renderSegmentToMp4(page, ffmpegBin, fps, encoderThreads, startSec, seg, reuseFrames, onFrame, encodeSpec) {
  const tmpOut = `${seg.partPath}.${process.pid}.tmp.mp4`;
  const videoArgs = encodeSpec
    ? encodeSpec.buildArgs(encoderThreads)
    : ['-c:v', 'libx264', '-threads', String(encoderThreads), '-preset', 'medium', '-crf', '18', '-pix_fmt', 'yuv420p'];
  const ffArgs = [
    '-y', '-loglevel', 'error',
    '-threads', '1', '-f', 'image2pipe', '-vcodec', 'mjpeg', '-framerate', String(fps), '-i', '-',
    ...videoArgs,
    tmpOut,
  ];
  let ff;
  try { ff = spawn(ffmpegBin, ffArgs, { stdio: ['pipe', 'inherit', 'inherit'] }); }
  catch (error) { throw new Error(`Cannot start ffmpeg seg ${seg.idx}: ${ffmpegBin}`, { cause: error }); }
  const finished = observeEncoderExit(ff);
  try {
    // 每段只监听一次编码器退出，避免逐帧创建的竞争 Promise 保留已写出的截图。
    await duringEncoding(writeSegmentFrames(page, ff.stdin, fps, startSec, seg, reuseFrames, onFrame), finished, seg.idx);
    ff.stdin.end();
    const result = await finished;
    if (result.error || result.code !== 0) throw encoderExitError(result, seg.idx);
    fs.renameSync(tmpOut, seg.partPath);
  } finally {
    ff.stdin?.destroy();
    if (ff.exitCode === null && ff.signalCode === null) ff.kill();
    await finished;
    fs.rmSync(tmpOut, { force: true });
  }
}

function pushSlicedAudioInput(muxArgs, filePath, isSlice, startSec, renderDur) {
  if (isSlice) muxArgs.push('-ss', startSec.toFixed(3), '-t', renderDur.toFixed(3));
  muxArgs.push('-i', filePath);
}

function pushVoiceOnlyMuxArgs(muxArgs, audioPath, isSlice, startSec, renderDur, audioBitrate) {
  pushSlicedAudioInput(muxArgs, audioPath, isSlice, startSec, renderDur);
  muxArgs.push('-map', '0:v:0', '-map', '1:a:0', '-c:v', 'copy');
  const canCopy = !isSlice && /\.m4a$/i.test(audioPath);
  muxArgs.push(...(canCopy ? ['-c:a', 'copy', '-shortest'] : ['-c:a', 'aac', '-b:a', audioBitrate || '160k', '-shortest']));
}

function buildBgmFilterOps({ isSlice, startSec, renderDur, bgmVolume, padToEnd }) {
  const ops = [];
  if (isSlice) ops.push(`atrim=start=${startSec.toFixed(3)}:duration=${renderDur.toFixed(3)},asetpts=PTS-STARTPTS`);
  if (Math.abs((bgmVolume ?? 1) - 1) > 0.001) ops.push(`volume=${Number(bgmVolume).toFixed(4)}`);
  if (padToEnd) ops.push('apad');
  return ops;
}

function pushBgmOnlyMuxArgs(muxArgs, { bgmPath, bgmLoop, bgmVolume, isSlice, startSec, renderDur, audioBitrate }) {
  if (bgmLoop) muxArgs.push('-stream_loop', '-1');
  muxArgs.push('-i', bgmPath);
  const ops = buildBgmFilterOps({ isSlice, startSec, renderDur, bgmVolume, padToEnd: !bgmLoop });
  if (ops.length) muxArgs.push('-af', ops.join(','));
  muxArgs.push('-map', '0:v:0', '-map', '1:a:0', '-c:v', 'copy', '-c:a', 'aac', '-b:a', audioBitrate || '160k', '-shortest');
}

function pushDualStemMuxArgs(muxArgs, { audioPath, bgmPath, bgmLoop, bgmVolume, isSlice, startSec, renderDur, audioBitrate }) {
  pushSlicedAudioInput(muxArgs, audioPath, isSlice, startSec, renderDur);
  if (bgmLoop) muxArgs.push('-stream_loop', '-1');
  muxArgs.push('-i', bgmPath);
  const ops = buildBgmFilterOps({ isSlice, startSec, renderDur, bgmVolume, padToEnd: false });
  const bgmGraph = ops.length ? `[2:a]${ops.join(',')}[bgm];[1:a][bgm]` : '[1:a][2:a]';
  muxArgs.push(
    '-filter_complex', `${bgmGraph}amix=inputs=2:duration=first:dropout_transition=0:normalize=0[aout]`,
    '-map', '0:v:0', '-map', '[aout]', '-c:v', 'copy',
    '-c:a', 'aac', '-b:a', audioBitrate || '160k', '-shortest'
  );
}

export async function stitchSegmentsAndAudio(spec) {
  const { segments, tmpDir, ffmpegBin, hasAudio, audioPath, hasBgm, audioBitrate, isSlice, startSec, renderDur, outPath } = spec;
  fs.mkdirSync(tmpDir, { recursive: true });
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  const listFile = path.join(tmpDir, 'concat.txt');
  writeConcatList(listFile, segments);

  const muxArgs = ['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', listFile];
  if (hasAudio && hasBgm) {
    pushDualStemMuxArgs(muxArgs, spec);
  } else if (hasAudio) {
    pushVoiceOnlyMuxArgs(muxArgs, audioPath, isSlice, startSec, renderDur, audioBitrate);
  } else if (hasBgm) {
    pushBgmOnlyMuxArgs(muxArgs, spec);
  } else {
    muxArgs.push('-c:v', 'copy');
  }
  const outputExt = path.basename(outPath).match(/\.[^.]*$/)?.[0] || '';
  const tmpOut = path.join(path.dirname(outPath), `.html-video-${process.pid}-${crypto.randomUUID()}.tmp${outputExt}`);
  muxArgs.push('-movflags', '+faststart', tmpOut);
  try {
    await runFfmpeg(ffmpegBin, muxArgs);
    fs.renameSync(tmpOut, outPath);
  } finally {
    fs.rmSync(tmpOut, { force: true });
  }
}
