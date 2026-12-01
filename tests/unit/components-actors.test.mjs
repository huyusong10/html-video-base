// 公共组件、指针响应、角色异步生命周期与字幕伴随插件单测
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { PKG_ROOT } from '../../tools/lib/paths.mjs';

const coreDir = path.join(PKG_ROOT, 'runtime/base/js/core');
const tick = () => new Promise(resolve => setTimeout(resolve, 0));

function loadCoreInto(sandbox, files) {
  for (const file of files) {
    vm.runInContext(fs.readFileSync(path.join(coreDir, file), 'utf8'), sandbox, { filename: file });
  }
}

function createActorRuntime() {
  const reported = [];
  const node = name => ({
    name,
    isConnected: true,
    style: { visibility: '' },
    children: [],
    appendChild(child) { child.parentNode = this; this.children.push(child); },
    remove() { this.removed = true; this.isConnected = false; },
  });
  const stage = node('stage');
  const sandbox = vm.createContext({
    console: { error: error => reported.push(error) },
    performance,
    AbortController,
    DOMException,
    setTimeout,
    clearTimeout,
    document: { getElementById: id => (id === 'stage' ? stage : null) },
  });
  loadCoreInto(sandbox, ['01-registry.js', '02-math.js']);
  sandbox.V.u.h = (tag, props) => node(props.id || tag);
  loadCoreInto(sandbox, ['06-layers.js', '12c-frame.js', '12d-sources.js', '12e-components.js', '12f-actors.js']);
  const V = sandbox.V;
  V.getSceneEnergy = () => 0;
  const scene = { start: 0, duration: 10 };
  V.scenes = [scene];
  const frame = V._frameRuntime.begin(scene, 0, 1, 1, 0, { isRecord: false, precise: true, playing: false, ended: false });
  return { V, stage, frame, reported };
}

async function disposeWithoutWaiting(actor) {
  let timer;
  try {
    await Promise.race([
      actor.dispose(),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('Actor disposal waited for the pending loader')), 250);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

test('manualState, pointerResponse, and actor renderer lifecycle contracts', async () => {
  const sandbox = { console, performance, AbortController, DOMException, setTimeout, clearTimeout };
  vm.createContext(sandbox);
  loadCoreInto(sandbox, ['01-registry.js', '02-math.js', '06-layers.js', '12c-frame.js', '12d-sources.js', '12e-components.js', '12f-actors.js']);
  const V = sandbox.V;
  V.environment = { isRecord: false, mode: 'interactive' };
  V.getSceneEnergy = () => 0;
  const scene = { start: 0, duration: 10 };
  V.scenes = [scene];
  const frame = (time, record = false) => V._frameRuntime.begin(scene, 0, time, time, 0, {
    isRecord: record, precise: true, playing: false, ended: false,
  });

  const manual = V.manualState();
  manual.set('chosen', frame(1));
  assert.equal(manual.resolve('automatic'), 'chosen');
  assert.equal(manual.resolve('automatic', frame(1, true)), 'automatic');
  V.emit('onSeek', 2);
  assert.equal(manual.resolve('automatic', frame(2)), 'automatic');
  manual.set('another choice', frame(2));
  V.emit('onBeforeSeek', 3);
  assert.equal(manual.resolve('automatic', frame(3)), 'automatic');

  const bound = {};
  V.manualState({ resetOn: [] }).bind(bound, 'selection', undefined);
  assert.equal(bound.selection, undefined);
  bound.selection = 3;
  assert.equal(bound.selection, 3);
  frame(2, true);
  assert.equal(bound.selection, undefined);

  const response = V.pointerResponse({ hitTest: () => true });
  const pointerFrame = {
    id: 100,
    isRecord: false,
    playing: false,
    uiDt: 0.1,
    pointer: { x: 900, y: 400, rawX: 900, rawY: 400, active: true, inside: true, overUI: false },
  };
  const geometry = { x: 900, y: 400, eyeY: 380, opacity: 1 };
  assert.equal(response.update(pointerFrame, geometry), response.update(pointerFrame, geometry));

  let resolveMount, mounted = false, drawn = null, disposed = 0, updates = 0, mounts = 0;
  const element = { isConnected: true, style: { visibility: '' } };
  const actor = V.actor({
    id: 'fake-3d',
    element: () => element,
    renderer: {
      capabilities: { dimensions: 3, poses: ['custom-pose'] },
      mount: () => { mounts++; return new Promise(resolve => { resolveMount = () => { mounted = true; resolve({ mixerTime: 0 }); }; }); },
      update(state, context) { updates++; assert.ok(mounted); assert.ok(context.data); },
      async prepare(state, { frame: current, signal, data }) {
        await new Promise(resolve => setTimeout(resolve, 5));
        if (signal.aborted) throw new DOMException('Cancelled', 'AbortError');
        data.mixerTime = current.clock;
        drawn = { time: data.mixerTime, z: state.position.z, quaternion: state.quaternion.slice(), pose: state.pose };
      },
      dispose() { disposed++; },
    },
  });
  const state = { position: { x: 1, y: 2, z: 3 }, quaternion: [0, 0.5, 0, 0.866], pose: 'custom-pose' };
  const first = frame(2, true);
  actor.update(state, first);
  const pending = V._frameRuntime.prepare(first);
  await tick();
  resolveMount();
  await pending;
  await V._frameRuntime.prepare(first);
  assert.equal(updates, 1);
  assert.deepEqual(drawn, { time: 2, z: 3, quaternion: state.quaternion, pose: 'custom-pose' });
  const other = frame(8, true);
  actor.update(state, other);
  await V._frameRuntime.prepare(other);
  const again = frame(2, true);
  actor.update(state, again);
  await V._frameRuntime.prepare(again);
  assert.equal(drawn.time, 2);
  assert.equal(mounts, 1);
  await actor.dispose();
  await actor.dispose();
  assert.equal(disposed, 1);
  assert.throws(() => actor.update(state, again), /disposed/);

  let removedLayer = 0;
  const layerActor = V.actor({ id: 'layer-disposal', element: () => element, renderer: { mount: () => ({}) }, layer: { prop: 'guide' } });
  const registeredLayer = V.layers.find(value => value.id === 'layer-disposal');
  registeredLayer.build({ remove() { removedLayer++; } });
  registeredLayer._mounted = true;
  await layerActor.mount(again);
  await layerActor.dispose();
  assert.equal(V.layers.includes(registeredLayer), false);
  assert.equal(removedLayer, 1);
  assert.doesNotThrow(() => V._layersRuntime.updateLayers(scene, 0, 2, 2, false));
});

test('actor cancellation, late resources, cleanup and renderer failure regressions', async () => {
  {
    const { frame, stage } = createActorRuntime();
    let finish, disposedData, disposeCalls = 0;
    const data = { model: 'late model' };
    const { V } = { V: null };
    void V;
    const rt = createActorRuntime();
    const actor = rt.V.actor({
      id: 'late-dispose',
      renderer: {
        mount: () => new Promise(resolve => { finish = resolve; }),
        dispose(context) { disposedData = context.data; disposeCalls++; },
      },
    });
    actor.update({}, rt.frame);
    await tick();
    await disposeWithoutWaiting(actor);
    assert.equal(rt.stage.children[0].removed, true);
    assert.equal(disposeCalls, 0);
    finish(data);
    await tick();
    await actor.dispose();
    assert.equal(disposedData, data);
    assert.equal(disposeCalls, 1);
    void frame; void stage;
  }

  {
    const { V, frame } = createActorRuntime();
    let fail, disposeCalls = 0;
    const actor = V.actor({
      id: 'late-reject',
      renderer: { mount: () => new Promise((_, reject) => { fail = reject; }), dispose() { disposeCalls++; } },
    });
    actor.mount(frame);
    await tick();
    await disposeWithoutWaiting(actor);
    fail(new Error('Loader stopped after cancellation'));
    await tick();
    assert.equal(disposeCalls, 1);
  }

  {
    const { V, frame, reported } = createActorRuntime();
    let finish, disposedData, disposeCalls = 0;
    const data = { model: 'late after timeout' };
    const cleanupError = new Error('Late cleanup failed');
    const actor = V.actor({
      id: 'late-timeout',
      readyTimeoutMs: 10,
      renderer: {
        mount: () => new Promise(resolve => { finish = resolve; }),
        dispose(context) { disposedData = context.data; disposeCalls++; throw cleanupError; },
      },
    });
    await assert.rejects(actor.mount(frame), /Initialization timed out/);
    await disposeWithoutWaiting(actor);
    finish(data);
    await tick();
    assert.equal(disposedData, data);
    assert.equal(disposeCalls, 1);
    assert.ok(reported.includes(cleanupError));
    await actor.dispose();
    assert.equal(disposeCalls, 1);
  }

  {
    const { V, frame, stage } = createActorRuntime();
    let disposeCalls = 0;
    const actor = V.actor({
      id: 'mount-failed',
      renderer: { mount() { throw new Error('Model could not load'); }, dispose() { disposeCalls++; } },
    });
    await assert.rejects(actor.mount(frame), /Model could not load/);
    await actor.dispose();
    assert.equal(disposeCalls, 1);
    assert.equal(stage.children[0].removed, true);
  }

  {
    const { V, frame, reported } = createActorRuntime();
    const frameErrors = [];
    V.use({ id: 'error-observer', onFrameError: info => frameErrors.push(info.error) });
    const actor = V.actor({
      id: 'sync-failed',
      renderer: { mount: () => ({}), update() { throw new Error('Synchronous drawing failed'); } },
    });
    await actor.mount(frame);
    assert.doesNotThrow(() => actor.update({}, frame));
    await assert.rejects(V._frameRuntime.prepare(frame), /Synchronous drawing failed/);
    V._frameRuntime.preview(frame);
    await tick();
    assert.equal(frameErrors.length, 1);
    assert.equal(reported.length, 1);
    await actor.dispose();
  }

  for (const thrown of [null, '', 0]) {
    const { V, frame } = createActorRuntime();
    const managedSource = V.managedSource;
    let rejected = false, received;
    V.managedSource = definition => managedSource({
      ...definition,
      async prepare(...args) {
        try { return await definition.prepare(...args); }
        catch (error) { rejected = true; received = error; throw error; }
      },
    });
    const actor = V.actor({ id: 'falsy-failure', renderer: { mount: () => ({}), update() { throw thrown; } } });
    await actor.mount(frame);
    assert.doesNotThrow(() => actor.update({}, frame));
    await assert.rejects(V._frameRuntime.prepare(frame), error => Object.is(error.cause, thrown));
    assert.equal(rejected, true);
    assert.equal(received, thrown);
    await actor.dispose();
  }

  {
    const { V, frame, reported } = createActorRuntime();
    const unhandled = [];
    const receive = error => unhandled.push(error);
    process.on('unhandledRejection', receive);
    try {
      const actor = V.actor({
        id: 'async-update',
        renderer: { mount: () => ({}), async update() { throw new Error('Rejected async drawing'); } },
      });
      await actor.mount(frame);
      assert.doesNotThrow(() => actor.update({}, frame));
      await assert.rejects(V._frameRuntime.prepare(frame), /update must be synchronous/);
      V._frameRuntime.preview(frame);
      await tick();
      assert.equal(unhandled.length, 0);
      assert.match(reported[0].message, /update must be synchronous/);
      await actor.dispose();
    } finally {
      process.off('unhandledRejection', receive);
    }
  }

  {
    const { V, frame } = createActorRuntime();
    const cleanupError = new Error('Renderer disposal failed');
    let wrapperRemoved = 0;
    const actor = V.actor({
      id: 'failed-disposal',
      layer: {},
      renderer: { mount: () => ({}), dispose() { throw cleanupError; } },
    });
    const layer = V.layers.find(item => item.id === 'failed-disposal');
    layer.build({ appendChild() {}, remove() { wrapperRemoved++; } });
    await actor.mount(frame);
    await assert.rejects(actor.dispose(), error => error === cleanupError);
    assert.equal(wrapperRemoved, 1);
    assert.equal(V.layers.includes(layer), false);
  }
});

test('subtitle companion preserves configured callbacks and gap ghost cue visibility', () => {
  function fixture() {
    const sandbox = vm.createContext({ console, URLSearchParams, location: { search: '' } });
    loadCoreInto(sandbox, ['01-registry.js', '02-math.js', '10-subtitles.js', '12e-components.js']);
    const V = sandbox.V;
    const frame = Object.freeze({ id: 1, sceneIndex: 0, playing: false, isRecord: false });
    V.getFrameState = () => frame;
    V.getSceneEnergy = () => 0.4;
    const cue = { start: 0, end: 2, text: 'Subtitle', speaker: null };
    const scene = { duration: 3, cues: [cue] };
    const lead = { innerHTML: '', children: [], appendChild(child) { this.children.push(child); } };
    const text = { firstChild: {}, lastChild: {} };
    const subs = {
      dataset: {},
      style: { getPropertyValue() { return ''; }, setProperty() {}, removeProperty() {} },
      querySelector(selector) {
        if (selector === '.sub-lead') return lead;
        if (selector === '.sub-text') return text;
        return null;
      },
    };
    const updateTick = () => V._subtitlesRuntime.updateSubs(scene, 0, 0.5, 0.5, 0.5, true);
    return { V, frame, cue, lead, subs, tick: updateTick };
  }

  function checkCallbacks(name, configKeys, runtimeKeys, selected) {
    const { V, frame, cue, lead, subs, tick: updateTick } = fixture();
    const calls = [];
    const callback = label => (receivedCue, info, dom) => {
      assert.equal(receivedCue, cue, name);
      assert.equal(info.frame, frame, name);
      assert.equal(dom.subs, subs, name);
      calls.push(label);
    };
    V.config.subtitles = Object.fromEntries(configKeys.map(key => [key, callback('config.' + key)]));
    V.subtitle(Object.fromEntries(runtimeKeys.map(key => [key, callback('runtime.' + key)])));
    V._subtitlesRuntime.bindSubElements(subs);
    updateTick();
    assert.deepEqual(calls, [selected]);
    calls.length = 0;

    const element = { nodeType: 1 };
    const companion = V.subtitleCompanion({
      create(_h, runtime) { assert.equal(runtime, V); return element; },
      update(receivedElement, receivedCue, info, dom) {
        assert.equal(receivedElement, element);
        assert.equal(receivedCue, cue);
        assert.equal(info.frame, frame);
        assert.equal(dom.subs, subs);
        calls.push('companion');
      },
    });
    V._subtitlesRuntime.bindSubElements(subs);
    updateTick();
    assert.equal(companion.element, element);
    assert.deepEqual(lead.children, [element]);
    assert.deepEqual(calls, [selected, 'companion']);
  }

  checkCallbacks('Configured onUpdate', ['onUpdate'], [], 'config.onUpdate');
  checkCallbacks('Runtime onUpdate override', ['onUpdate'], ['onUpdate'], 'runtime.onUpdate');
  checkCallbacks('Configured update alias', ['update'], [], 'config.update');
  checkCallbacks('Runtime update alias override', ['update'], ['update'], 'runtime.update');
  checkCallbacks('onUpdate priority across sources', ['onUpdate'], ['update'], 'config.onUpdate');

  const { V, cue, subs } = fixture();
  const next = { start: 4, end: 6, text: 'Next subtitle', speaker: null };
  const scene = { duration: 6, cues: [cue, next] };
  const runtime = V._subtitlesRuntime;
  runtime.bindSubElements(subs);
  runtime.prepareVideoCue(scene, 0.5);
  const gap = runtime.prepareVideoCue(scene, 3);
  assert.equal(gap.cue, null);
  assert.equal(gap.activeCueIdx, -1);
  assert.equal(subs.querySelector('.sub-text').lastChild.textContent, next.text);
  runtime.updateSubs(scene, 0, 3, 3, 3, true, gap);
  assert.equal(subs.style.visibility, 'hidden');
});
