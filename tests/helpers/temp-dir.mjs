// 统一临时目录与测试媒体夹具，确保退出时清理 .runtime 临时目录
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { PKG_ROOT, resolveFfmpeg } from '../../tools/lib/paths.mjs';

export const RUNTIME_DIR = path.join(PKG_ROOT, '.runtime');

export async function withTempDir(prefix, fn) {
  fs.mkdirSync(RUNTIME_DIR, { recursive: true });
  const dir = fs.mkdtempSync(path.join(RUNTIME_DIR, prefix));
  try {
    return await fn(dir);
  } finally {
    assert.equal(path.dirname(dir), RUNTIME_DIR, '清理路径必须严格限制在 .runtime 内');
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 4 });
  }
}

export function makeSilenceWav(seconds = 4, sampleRate = 8000) {
  const byteLen = Math.max(1, Math.round(seconds * sampleRate)) * 2;
  const wav = Buffer.alloc(44 + byteLen);
  wav.write('RIFF', 0);
  wav.writeUInt32LE(36 + byteLen, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(sampleRate, 24);
  wav.writeUInt32LE(sampleRate * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(byteLen, 40);
  return wav;
}

export function createSampleMp4(outMp4, { duration = 0.8, size = '160x90', fps = 10, color = '0x2563EB', withAudio = true, ffmpegBin = resolveFfmpeg(PKG_ROOT) } = {}) {
  fs.mkdirSync(path.dirname(outMp4), { recursive: true });
  const args = ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', `color=c=${color}:s=${size}:r=${fps}:d=${duration}`];
  if (withAudio) args.push('-f', 'lavfi', '-i', `sine=frequency=440:sample_rate=44100:duration=${duration}`);
  args.push('-c:v', 'libx264', '-pix_fmt', 'yuv420p');
  if (withAudio) args.push('-c:a', 'aac', '-b:a', '64k', '-shortest');
  args.push(outMp4);
  const r = spawnSync(ffmpegBin, args, { encoding: 'utf8', timeout: 30000 });
  assert.equal(r.status, 0, `生成测试 MP4 失败: ${r.stderr || r.error?.message}`);
}
