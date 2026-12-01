// 时间轴、分层配置、语音朗读规则、源码剥离与渲染参数纯单测
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { PKG_ROOT } from '../../tools/lib/paths.mjs';
import { verifySpokenTimings } from '../../tools/verify-sync.mjs';
import { resolveStageSpec, resolveTimeWindow, stripSceneCalls } from '../../tools/render.mjs';

test('layered config merges project, theme, video and locale defaults and validates pronunciation maps', () => {
  const sandbox = vm.createContext({ console });
  vm.runInContext(fs.readFileSync(path.join(PKG_ROOT, 'runtime/base/js/engine.js'), 'utf8'), sandbox);
  const V = sandbox.V;

  V.projectDefaults = {
    ui: { resume: true, rates: [1, 2] },
    bgm: { src: 'shared.m4a', volume: 0.2 },
    tts: { voice: 'default', pronunciation: { AxisOne: 'Axis One', AI: 'A I' } },
  };
  V.themeDefaults = { tts: { voice: 'course', pronunciation: { AIDC: 'A I D C', 执行: '执行' } } };
  V.config = {
    bgm: { volume: 0 },
    ui: { rates: [1] },
    pronunciation: { 'Win+L': 'Win 加 L' },
    tts: { pronunciation: { AxisOne: false, MB: '兆' } },
  };

  const cfg = V.getCfg();
  assert.deepEqual(structuredClone(cfg.bgm), { src: 'shared.m4a', volume: 0 });
  assert.deepEqual(structuredClone(cfg.ui), { resume: true, rates: [1] });
  assert.equal(cfg.tts.voice, 'course');
  assert.equal(
    V._createSpeech().speak('AxisOne AIDC AI TRAIN 10MB Win+L，执行重构'),
    'AxisOne A I D C A I TRAIN 10兆 Win 加 L，执行崇构'
  );

  V.__activeLang = 'en';
  V.locale('en', { tts: { pronunciation: { AIDC: false } } });
  assert.equal(V._createSpeech().speak('AIDC AI 重构'), 'AIDC A I 重构');
  V.__activeLang = '';
  V.config.tts.polyphoneFix = false;
  assert.equal(V._createSpeech().speak('AI 重构'), 'A I 重构');

  V.config = { tts: false, bgm: false };
  assert.equal(V.getCfg().tts, false);
  assert.equal(V.getCfg().bgm, false);

  for (const malformed of ['AI', ['AI'], null, false]) {
    V.config = { tts: { pronunciation: malformed } };
    assert.throws(() => V.getCfg(), /tts\.pronunciation must be an object/);
  }
  V.config = { pronunciation: 'AI', tts: { pronunciation: { IT: 'I T' } } };
  assert.throws(() => V.getCfg(), /pronunciation must be an object/);
  for (const malformed of [{ ' ': 'reading' }, { AI: true }, { AI: 1 }]) {
    V.config = { tts: { pronunciation: malformed } };
    assert.throws(() => V._createSpeech(), /Invalid tts\.pronunciation entry/);
  }
});

test('spoken text pronunciation and legacy subtitle timings remain valid for offline remix', () => {
  const sandbox = vm.createContext({ console });
  vm.runInContext(fs.readFileSync(path.join(PKG_ROOT, 'runtime/base/js/engine.js'), 'utf8'), sandbox);
  const V = sandbox.V;

  for (const spec of [
    { text: '执行命令行', word: '直形命令航', config: {} },
    { text: '品牌', word: 'Brand', config: { pronunciation: { '品牌': 'Brand' } } },
    { text: '执行', word: '执行', config: { tts: { polyphoneFix: false } } },
  ]) {
    const errors = [];
    V.config = spec.config;
    V.scenes = [];
    V.scene({ lines: [{ text: spec.text }] });
    V.voice = { durations: [[1]], words: [[[[0, spec.word]]]] };
    V.layout();
    assert.equal(verifySpokenTimings(V, errors), 1);
    assert.deepEqual(errors, []);
  }

  const legacyErrors = [];
  V.config = {};
  V.scenes = [];
  V.scene({ lines: [{ text: '旧版字幕。' }] });
  V.voice = { durations: [[1]], segs: [[[[1, '旧版字幕。']]]] };
  V.layout();
  verifySpokenTimings(V, legacyErrors);
  assert.deepEqual(legacyErrors, []);
});

test('stripSceneCalls strips scene bodies while preserving surrounding comments and shared code', () => {
  const sample = [
    '// Example: V.scene(unclosed in comment',
    'const SHARED = 7;',
    'V.scene({',
    '  // 1) step ) with "quote and \'apostrophe',
    '  /* block ) comment */',
    '  build() { return "(ok)"; },',
    '});',
    'const AFTER = 9;',
  ].join('\n');
  const stripped = stripSceneCalls(sample);
  assert.ok(stripped.includes('const SHARED = 7;') && stripped.includes('const AFTER = 9;'));
  assert.equal(stripped.includes('build()'), false);
});

test('render stage specification and time window validation reject invalid inputs', () => {
  const V = { duration: 2, totalDuration: 2, scenes: [{ start: 0, duration: 1 }, { start: 1, duration: 1 }] };
  const cfg = { width: 320, height: 180, fps: 4 };
  const priorFps = process.env.FPS;
  try {
    delete process.env.FPS;
    assert.equal(resolveStageSpec(V, cfg, { fps: 29.97 }).FPS, 29.97);
    for (const fps of [0, -1, NaN, Infinity]) {
      assert.throws(() => resolveStageSpec(V, cfg, { fps }), /FPS/i);
    }
    process.env.FPS = 'Infinity';
    assert.throws(() => resolveStageSpec(V, cfg, { fps: null }), /FPS/i);
    assert.equal(resolveStageSpec(V, cfg, { fps: 4 }).FPS, 4);
    delete process.env.FPS;
    for (const duration of [0, -1, NaN, Infinity]) {
      assert.throws(() => resolveStageSpec({ ...V, totalDuration: duration }, cfg, { fps: 4 }), /duration/i);
    }
    for (const key of ['width', 'height']) {
      for (const value of [0, -2, NaN, Infinity, 321, 320.5]) {
        assert.throws(() => resolveStageSpec(V, { ...cfg, [key]: value }, { fps: 4 }), /width|height/i);
      }
    }
    for (const range of ['100:101', '-5:-1', '0:1:2', '0:Infinity', 'bad', '2:1']) {
      assert.throws(() => resolveTimeWindow(V.scenes, V.duration, false, { scene: null, range }), /range/i);
    }
    for (const scene of [-1, 2, 1.5, NaN, Infinity]) {
      assert.throws(() => resolveTimeWindow(V.scenes, V.duration, false, { scene }), /scene/i);
    }
    assert.deepEqual(resolveTimeWindow(V.scenes, 2, false, { scene: null, range: '-1:1' }), { startSec: 0, endSec: 1, isSlice: true });
    assert.deepEqual(resolveTimeWindow(V.scenes, 2, false, { scene: null, range: '1:99' }), { startSec: 1, endSec: 2.5, isSlice: true });
    assert.deepEqual(resolveTimeWindow(V.scenes, 2, false, { scene: 1 }), { startSec: 1, endSec: 2, isSlice: true });
  } finally {
    if (priorFps === undefined) delete process.env.FPS;
    else process.env.FPS = priorFps;
  }
});

test('builtin-prefs-resume onEnded resets saved progress key without ReferenceError when resume is enabled', () => {
  const store = new Map();
  const sandbox = vm.createContext({
    console,
    location: { pathname: '/course/index.html', search: '' },
    URLSearchParams,
    document: { getElementById: () => null, querySelectorAll: () => [], addEventListener: () => {} },
    addEventListener: () => {},
    performance: { now: () => 0 },
    localStorage: {
      getItem: key => (store.has(key) ? store.get(key) : null),
      setItem: (key, val) => store.set(key, String(val)),
      removeItem: key => store.delete(key),
    },
  });
  vm.runInContext(fs.readFileSync(path.join(PKG_ROOT, 'runtime/base/js/engine.js'), 'utf8'), sandbox);
  const V = sandbox.V;
  V.config = { ui: { resume: true, persist: true } };
  V.emit('onEnded', { now: 10, playing: false });
  assert.deepEqual(JSON.parse(store.get('hv:v1:/course')), { t: 0 });
});
