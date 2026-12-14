import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';

// 解码管道没有样本对齐保证。只累计落在指定窗口内的平方和，配乐只计样本。
export function createWindowMeter(sr, ranges) {
  const windows = ranges.map(([start, end], index) => ({
    start: Math.max(0, Math.floor(start * sr)), end: Math.floor(end * sr), index, sum: 0, count: 0,
  })).sort((a,b) => a.start - b.start);
  let offset = 0, head = 0, carry = Buffer.alloc(0);
  function push(chunk) {
    const data = carry.length ? Buffer.concat([carry, chunk]) : chunk;
    const length = Math.floor(data.length / 4);
    carry = Buffer.from(data.subarray(length * 4));
    while (head < windows.length && windows[head].end <= offset) head++;
    for (let i = head; i < windows.length && windows[i].start < offset + length; i++) {
      const w = windows[i];
      const stop = Math.min(w.end - offset, length);
      for (let j = Math.max(0, w.start - offset); j < stop; j++) {
        const value = data.readFloatLE(j * 4);
        w.sum += value * value;
        w.count++;
      }
    }
    offset += length;
  }
  function finish() {
    if (!offset || carry.length) throw new Error('Incomplete PCM stream');
    const rms = [];
    for (const w of windows) rms[w.index] = w.count ? Math.sqrt(w.sum / w.count) : 0;
    return { duration: offset / sr, rms };
  }
  return { push, finish };
}

export async function measureAudio(ffmpeg, file, sr, ranges) {
  const meter = createWindowMeter(sr, ranges);
  const child = spawn(ffmpeg, ['-v','error','-i',file,'-f','f32le','-ac','1','-ar',String(sr),'-'], { stdio: ['ignore','pipe','inherit'] });
  await new Promise((resolve,reject) => {
    child.once('error', reject);
    child.stdout.on('data', meter.push);
    child.stdout.on('error', reject);
    child.once('close', code => code === 0 ? resolve() : reject(new Error('FFmpeg decode exit ' + code)));
  });
  return meter.finish();
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let input = '';
  process.stdin.setEncoding('utf8');
  for await (const chunk of process.stdin) input += chunk;
  const result = await measureAudio(...JSON.parse(input));
  process.stdout.write(JSON.stringify(result));
}
