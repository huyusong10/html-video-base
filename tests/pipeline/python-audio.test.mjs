// Python 音频管线回归包装器：统一调度 test_voice_cache.py 与 test_mix_audio.py 并清理临时目录
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { PKG_ROOT, resolvePython } from '../../tools/lib/paths.mjs';
import { withTempDir } from '../helpers/temp-dir.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));

test('voice.py cache integrity, atomic timings write and native sample-rate preservation', async () => {
  await withTempDir('py-voice-', async root => {
    const py = resolvePython(PKG_ROOT, true);
    const r = spawnSync(py, [path.join(HERE, 'test_voice_cache.py'), root], {
      cwd: PKG_ROOT,
      encoding: 'utf8',
      env: { ...process.env, VIDEO_PROJECT_ROOT: root, PYTHONIOENCODING: 'utf-8' },
    });
    assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
  });
});

test('mix.py clip speed, container formats, mastering quality and write failure protection', async () => {
  await withTempDir('py-mix-', async root => {
    const py = resolvePython(PKG_ROOT, true);
    const r = spawnSync(py, [path.join(HERE, 'test_mix_audio.py'), root], {
      cwd: PKG_ROOT,
      encoding: 'utf8',
      env: { ...process.env, VIDEO_PROJECT_ROOT: root, PYTHONIOENCODING: 'utf-8' },
    });
    assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
  });
});
