// 验证 BGM 配置解析在 media-config.mjs、runtime/11-audio.js 与 tools/mix.py 三处保持语义一致
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { spawnSync } from 'node:child_process';
import { PKG_ROOT, resolvePython, isBgmDisabledCfg, isBgmUnbakedCfg, resolveBgmPlan } from '../../tools/lib/paths.mjs';

function createAudioHarness(overrides = {}) {
  const createdEls = [];
  class MockAudio {
    constructor(src) {
      this.src = src || '';
      this.preload = '';
      this.loop = false;
      this.volume = 1;
      this.playbackRate = 1;
      this.paused = true;
      this.currentTime = 0;
      this.readyState = 4;
      this.error = null;
      createdEls.push(this);
    }
    addEventListener() {}
    removeEventListener() {}
    load() {}
    pause() { this.paused = true; }
    play() { return Promise.resolve(); }
  }
  const sandbox = vm.createContext({
    console,
    location: { search: '' },
    URLSearchParams,
    URL,
    document: { getElementById: () => null, querySelectorAll: () => [], addEventListener: () => {} },
    Audio: MockAudio,
    performance: { now: () => 0 },
    setTimeout,
    clearTimeout,
  });
  const engineCode = fs.readFileSync(path.join(PKG_ROOT, 'runtime/base/js/engine.js'), 'utf8');
  vm.runInContext(engineCode, sandbox);
  const audio = sandbox.V._rt.factories.createAudioRuntime({
    params: new URLSearchParams(),
    isRecord: false,
    getCfg: () => ({}),
    getNow: () => 0,
    isPlaying: () => false,
    getRate: () => 1,
    getCurrentScene: () => null,
    onSoundUI: () => {},
    onLoadState: () => {},
    onBgmUnavailable: () => {},
    onEnded: () => {},
    ...overrides,
  });
  return { audio, createdEls, V: sandbox.V };
}

function evalPythonBgmCases(rawList) {
  const py = resolvePython(PKG_ROOT, true);
  const toolsDir = path.join(PKG_ROOT, 'tools').replace(/\\/g, '\\\\');
  const script = [
    'import json, sys',
    `sys.path.insert(0, "${toolsDir}")`,
    'from mix import parse_bgm_cfg',
    'cases = json.loads(sys.stdin.read())',
    'print(json.dumps([parse_bgm_cfg(c) for c in cases]))',
  ].join('\n');
  const r = spawnSync(py, ['-c', script], {
    input: JSON.stringify(rawList),
    encoding: 'utf8',
  });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
}

test('resolveBgmPlan, 11-audio.js and mix.py agree on BGM disable, unbaked and file modes', () => {
  const cases = [
    { name: 'bgm=false', cfg: { bgm: false }, expectedMode: 'none' },
    { name: 'bgm="none"', cfg: { bgm: 'none' }, expectedMode: 'none' },
    { name: 'bgm={preset:none}', cfg: { bgm: { preset: 'none' } }, expectedMode: 'none' },
    { name: 'bgm={volume:0}', cfg: { bgm: { volume: 0 } }, expectedMode: 'none' },
    { name: 'audioSrc=false,bgm=undef', cfg: { audioSrc: false }, expectedMode: 'none' },
    { name: 'bgmSrc=assets/b.m4a', cfg: { bgmSrc: 'assets/b.m4a' }, expectedMode: 'file', expectedSrc: 'assets/b.m4a', expectedVol: 1 },
    { name: 'bgm={src,vol}', cfg: { bgm: { src: 'assets/m.mp3', volume: 0.25 } }, expectedMode: 'file', expectedSrc: 'assets/m.mp3', expectedVol: 0.25 },
    { name: 'bgm={src,bake:false}', cfg: { bgm: { src: 'assets/m.mp3', bake: false } }, expectedMode: 'none', unbaked: true },
    { name: 'bgm="ambient"', cfg: { bgm: 'ambient' }, expectedMode: 'ambient', expectedSrc: null, expectedVol: 0.16 },
    { name: 'bgm="chiptune"', cfg: { bgm: 'chiptune' }, expectedMode: 'chiptune', expectedSrc: null, expectedVol: 0.16 },
    { name: 'bgm=custom.mp3', cfg: { bgm: 'assets/custom.mp3' }, expectedMode: 'file', expectedSrc: 'assets/custom.mp3', expectedVol: 0.18 },
  ];

  const pyRawResults = evalPythonBgmCases(cases.map(c => (c.cfg.bgm === undefined ? 'ambient' : c.cfg.bgm)));
  const pyResolvedResults = evalPythonBgmCases(cases.map(c => resolveBgmPlan(c.cfg)));
  const { audio, createdEls, V } = createAudioHarness();

  for (let i = 0; i < cases.length; i++) {
    const tc = cases[i];
    const plan = resolveBgmPlan(tc.cfg);
    assert.equal(plan.mode, tc.expectedMode, `${tc.name}: resolveBgmPlan mode`);
    if (tc.expectedSrc !== undefined) assert.equal(plan.src, tc.expectedSrc, `${tc.name}: src`);
    if (tc.expectedVol !== undefined) assert.equal(plan.volume, tc.expectedVol, `${tc.name}: volume`);
    assert.equal(isBgmDisabledCfg(tc.cfg), tc.expectedMode === 'none' && !tc.unbaked, `${tc.name}: disabled`);
    assert.equal(isBgmUnbakedCfg(tc.cfg), Boolean(tc.unbaked), `${tc.name}: unbaked`);

    const pyResolved = pyResolvedResults[i];
    assert.equal(pyResolved.mode, plan.mode, `${tc.name}: mix.py bgmResolved mode`);
    assert.equal(pyResolved.src ?? null, plan.src ?? null, `${tc.name}: mix.py bgmResolved src`);
    assert.equal(pyResolved.volume, plan.volume, `${tc.name}: mix.py bgmResolved volume`);

    V.voice = tc.unbaked ? {} : { src: 'assets/soundtrack.m4a', bgmSrc: 'assets/bgm.m4a' };
    audio.reloadTracks(tc.cfg);
    const runtimeShouldHaveBgm = tc.unbaked ? true : tc.expectedMode !== 'none';
    assert.equal(audio.hasBgm(), runtimeShouldHaveBgm, `${tc.name}: runtime 11-audio hasBgm`);
    if (tc.unbaked) assert.equal(createdEls[createdEls.length - 1].src, 'assets/m.mp3', `${tc.name}: unbaked direct stream`);

    if (!tc.cfg.bgmSrc && !(tc.cfg.audioSrc === false && tc.cfg.bgm === undefined)) {
      const pyRes = pyRawResults[i];
      const pyActive = pyRes.mode !== 'none' && pyRes.volume > 0;
      assert.equal(pyActive, plan.mode !== 'none' && plan.volume > 0, `${tc.name}: mix.py active mismatch`);
      if (tc.expectedVol !== undefined) assert.equal(pyRes.volume, tc.expectedVol, `${tc.name}: mix.py vol`);
    }
  }
});

test('web volume stays bounded, stale playback promises cannot block a replacement track', async () => {
  const { audio, createdEls, V } = createAudioHarness({ isPlaying: () => true });
  const cfg = { audioSrc: 'first.wav', bgm: { src: 'music.wav', bake: false, volume: 1.5 } };
  const { resolveRawBgmVol } = await import('../../tools/lib/media-config.mjs');
  assert.equal(resolveRawBgmVol(cfg),1.5);
  V.duration = 1;
  audio.reloadTracks(cfg);
  const [voice,music] = createdEls;
  assert.equal(music.volume,1);
  const rejects = [];
  for (const el of [voice,music]) el.play = () => new Promise((_,reject) => rejects.push(reject));
  audio.startPlayback();
  assert.equal(rejects.length,2);
  audio.reloadTracks({audioSrc:'second.wav',bgm:false});
  for (const reject of rejects) reject(Object.assign(new Error('expired'),{name:'NotAllowedError'}));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(audio.getState(0).audioBlocked,false);
  audio.setVolume(0.6);
  audio.setVolume(0);
  audio.setMuted(false);
  assert.equal(audio.getState(0).volume,0.6);
});
