// 受管画面（V.managedSource）与 iframe frame-client 协议的纯 VM 单元测试
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { PKG_ROOT } from '../../tools/lib/paths.mjs';

const core = ['01-registry.js', '12c-frame.js', '12d-sources.js']
  .map(name => fs.readFileSync(path.join(PKG_ROOT, 'runtime/base/js/core', name), 'utf8'))
  .join('\n');
const environment = { mode: 'record', isRecord: true, pptMode: false };
const delay = time => new Promise(resolve => setTimeout(resolve, time));

test('managedSource remains lazy in metadata sandbox and VFrameClient handles superseded sessions', async () => {
  const dormant = { V: { environment }, console };
  vm.runInNewContext(core, dormant);
  const idle = dormant.V.managedSource({
    id: 'metadata-only',
    element() { throw new Error('DOM must remain lazy'); },
    prepare() {},
  });
  assert.equal(idle.status, 'idle');

  const replies = [], signals = [];
  let receiver, releases = 0;
  const parent = { postMessage: message => replies.push(message) };
  const clientContext = {
    parent,
    AbortController,
    DOMException,
    console,
    addEventListener(type, callback) { receiver = callback; },
    removeEventListener() {},
  };
  vm.runInNewContext(fs.readFileSync(path.join(PKG_ROOT, 'runtime/base/js/frame-client.js'), 'utf8'), clientContext);
  const client = clientContext.VFrameClient.connect({
    origin: 'https://parent.test',
    initialize: ({ signal }) => { signals.push(signal); },
    prepare() {},
    dispose() { releases++; },
  });
  const hello = session => receiver({
    source: parent,
    origin: 'https://parent.test',
    data: { protocol: 'html-video-source-v1', sourceId: 'model', type: 'hello', session },
  });
  hello('old');
  hello('new');
  await delay(0);
  assert.equal(signals.length, 1);
  assert.equal(signals[0].aborted, false);
  assert.equal(replies.filter(message => message.type === 'ready').length, 1);
  assert.equal(replies.find(message => message.type === 'ready').session, 'new');
  const disposeMessage = {
    source: parent,
    origin: 'https://parent.test',
    data: { protocol: 'html-video-source-v1', sourceId: 'model', type: 'dispose', session: 'new' },
  };
  receiver(disposeMessage);
  receiver(disposeMessage);
  await client.dispose();
  assert.equal(releases, 2);

  const cleanupErrors = [];
  clientContext.console = { error: error => cleanupErrors.push(error.message) };
  let restartAttempts = 0, cleanupAttempts = 0;
  const retryClient = clientContext.VFrameClient.connect({
    origin: 'https://parent.test',
    initialize() { restartAttempts++; },
    prepare() {},
    dispose() { if (++cleanupAttempts === 1) throw new Error('Transient cleanup failure'); },
  });
  for (const session of ['cleanup-first', 'cleanup-failed', 'cleanup-retry']) {
    hello(session);
    await delay(0);
  }
  assert.equal(replies.find(message => message.session === 'cleanup-failed').type, 'error');
  assert.equal(replies.find(message => message.session === 'cleanup-retry').type, 'ready');
  assert.equal(cleanupAttempts, 2);
  assert.equal(restartAttempts, 2);
  assert.deepEqual(cleanupErrors, ['Transient cleanup failure']);
  await retryClient.dispose();
});

test('managedSource cancellation, timeouts, retries, error values and observer safety in VM', async () => {
  const messages = [];
  const context = {
    V: { environment, getSceneEnergy: () => 0 },
    AbortController,
    DOMException,
    performance,
    setTimeout,
    clearTimeout,
    console: { error: error => messages.push(error.message) },
  };
  vm.runInNewContext(core, context);
  const V = context.V;
  assert.throws(() => V._frameRuntime.signal(null), error => error.name === 'AbortError');
  const scene = { start: 0 };
  const render = (index, time) => {
    const frame = V._frameRuntime.begin(scene, index, time, time, 0, { isRecord: true, playing: false });
    V.emit('onRender', { frame });
    return { frame, prepared: V._frameRuntime.prepare(frame) };
  };

  const host = { isConnected: true, style: { visibility: '' } };
  let initialized = 0, prepared = 0, disposed = 0;
  const visibilityChanges = [];
  const source = V.managedSource({
    id: 'native',
    element: () => host,
    active: frame => frame.sceneIndex === 0,
    timeoutMs: 10,
    readyTimeoutMs: 200,
    async initialize({ signal }) { initialized++; await delay(40); assert.equal(signal.aborted, false); return 'model'; },
    prepare(state, frame, { data }) { prepared++; assert.equal(data, 'model'); assert.equal(state.value, 2); },
    dispose() { disposed++; },
    onVisibilityChange(visible) { visibilityChanges.push(visible); },
  });
  source.setState({ value: 1 });
  const firstRender = render(0, 0.1);
  const firstSignal = V._frameRuntime.signal(firstRender.frame);
  assert.equal(firstSignal.aborted, false);
  const first = firstRender.prepared.catch(error => error.name);
  await delay(2);
  source.setState({ value: 2 });
  const last = render(0, 0.2);
  assert.equal(firstSignal.aborted, true);
  assert.throws(() => V._frameRuntime.signal(firstRender.frame), error => error.name === 'AbortError');
  await last.prepared;
  await V._frameRuntime.prepare(last.frame);
  assert.equal(await first, 'AbortError');
  assert.equal(initialized, 1);
  assert.equal(prepared, 1);
  await render(1, 0.3).prepared;
  assert.equal(host.style.visibility, 'hidden');
  source.setState(null);
  await render(0, 0.4).prepared;
  assert.equal(host.style.visibility, 'hidden');
  assert.deepEqual(visibilityChanges, [true, false]);
  source.dispose();
  source.dispose();
  assert.equal(disposed, 1);

  let failInitialization = true, attempts = 0;
  const retry = V.managedSource({
    id: 'retry',
    element: () => host,
    readyTimeoutMs: 15,
    initialize() { attempts++; return failInitialization ? new Promise(() => {}) : Promise.resolve(); },
    prepare() {},
  });
  retry.setState({ value: 1 });
  for (let i = 0; i < 6; i++) { render(0, i).prepared.catch(() => {}); await delay(4); }
  assert.equal(retry.status, 'failed');
  assert.equal(attempts, 1);
  assert.equal(messages.filter(message => message.includes('retry')).length, 1);
  failInitialization = false;
  await retry.retry();
  await render(0, 7).prepared;
  assert.equal(attempts, 2);
  retry.dispose();

  let finishLoadingPaint;
  const loadingPaint = new Promise(resolve => { finishLoadingPaint = resolve; });
  V._loading = { waitForPaint: () => loadingPaint };
  const afterPaint = V.managedSource({
    id: 'after-loading-paint',
    element: () => host,
    readyTimeoutMs: 10,
    initialize: () => 'ready',
    prepare() {},
  });
  const paintedReady = afterPaint.ready();
  await delay(25);
  assert.equal(afterPaint.status, 'loading');
  finishLoadingPaint();
  assert.equal(await paintedReady, 'ready');
  await afterPaint.dispose();
  delete V._loading;

  let timedOutAttempts = 0, finishTimedOut;
  const slow = V.managedSource({
    id: 'slow',
    element: () => host,
    timeoutMs: 20,
    initialize() { timedOutAttempts++; },
    prepare() { if (timedOutAttempts === 1) return new Promise(resolve => { finishTimedOut = resolve; }); },
  });
  slow.setState({});
  await assert.rejects(render(0, 8).prepared, /slow.*Preparation timed out after 20ms/);
  finishTimedOut();
  await delay(0);
  assert.equal(slow.status, 'failed');
  assert.equal(V._frameRuntime.readiness().failed, true);
  await V._frameRuntime.retryActive();
  await render(0, 9).prepared;
  assert.equal(timedOutAttempts, 2);
  assert.equal(slow.status, 'ready');
  await slow.dispose();

  let rejectOldFrame, markPrepareStarted;
  const prepareStarted = new Promise(resolve => { markPrepareStarted = resolve; });
  const superseded = V.managedSource({
    id: 'superseded',
    element: () => host,
    prepare(state) {
      if (!state.outdated) return;
      markPrepareStarted();
      return new Promise((_, reject) => { rejectOldFrame = reject; });
    },
  });
  superseded.setState({ outdated: true });
  const cancelledFrame = assert.rejects(render(0, 10).prepared, error => error.name === 'AbortError');
  await prepareStarted;
  superseded.setState({ outdated: false });
  await render(0, 11).prepared;
  await cancelledFrame;
  rejectOldFrame(new Error('late failure'));
  await delay(0);
  assert.equal(superseded.status, 'ready');
  await superseded.dispose();

  const throwingDispose = V.managedSource({
    id: 'throwing-dispose',
    element: () => host,
    prepare() {},
    dispose() { throw new Error('Cleanup failed'); },
  });
  let cleanupPromise;
  assert.doesNotThrow(() => { cleanupPromise = throwingDispose.dispose(); });
  assert.equal(cleanupPromise, throwingDispose.dispose());
  await assert.rejects(cleanupPromise, /Cleanup failed/);

  for (const value of [null, 'text']) {
    const failing = V.managedSource({
      id: `value-init-${value}`,
      element: () => host,
      initialize() { throw value; },
      prepare() {},
    });
    await assert.rejects(failing.ready(), error => error.cause === value && error.message.endsWith(String(value)));
    await failing.dispose();
    const remove = V.frameSource({ id: `value-prepare-${value}`, element: () => host, prepare() { throw value; } });
    await assert.rejects(render(0, 9).prepared, error => error.cause === value && error.message.endsWith(String(value)));
    remove();
  }

  let reportedValue;
  const observer = { onFrameError({ error }) { reportedValue = error; throw 'Observer failure'; } };
  V.use(observer);
  assert.doesNotThrow(() => V._frameRuntime.report(null));
  assert.equal(reportedValue.message, 'null');
  assert.equal(reportedValue.cause, null);
  assert.equal(messages.filter(message => message === 'onFrameError callback failed: Observer failure').length, 1);
  V.plugins.splice(V.plugins.indexOf(observer), 1);
});

test('managedSource serializes idle preload queue, prioritizes visible scene, and passes frame to preload(env, frame)', async () => {
  const started = [], releases = {}, preloadArgs = [];
  const context = {
    V: { environment: { mode: 'interactive', isRecord: false, pptMode: false }, getSceneEnergy: () => 0 },
    AbortController, DOMException, performance, setTimeout, clearTimeout, console,
  };
  vm.runInNewContext(core, context);
  const V = context.V;
  const host = { isConnected: true, style: { visibility: '' } };
  const makeSrc = (id, targetScene) => V.managedSource({
    id,
    element: () => host,
    active: frame => frame.sceneIndex === targetScene,
    preload: (env, frame) => { preloadArgs.push([id, env.mode, frame.sceneIndex]); return frame.sceneIndex === 0; },
    initialize() { started.push(id); return new Promise(resolve => { releases[id] = resolve; }); },
    prepare() {},
  });
  const s1 = makeSrc('s1', 1);
  const s2 = makeSrc('s2', 2);
  const s3 = makeSrc('s3', 3);
  [s1, s2, s3].forEach(s => s.setState({ ok: true }));

  const frame0 = V._frameRuntime.begin({ start: 0 }, 0, 0, 0, 0, { isRecord: false, playing: false });
  V.emit('onRender', { frame: frame0 });
  assert.equal(preloadArgs.length, 3);
  assert.deepEqual([...started], []);
  try {
    await delay(15);
    assert.deepEqual([...started], ['s1']);

    await s2.dispose();
    const frame3 = V._frameRuntime.begin({ start: 2 }, 3, 2, 2, 0, { isRecord: false, playing: false });
    V.emit('onRender', { frame: frame3 });
    await delay(2);
    assert.deepEqual([...started], ['s1', 's3']);

    releases.s1?.();
    releases.s3?.();
    await Promise.all([s1.ready(), s3.ready()]);
    assert.deepEqual([...started], ['s1', 's3']);
  } finally {
    await Promise.all([s1.dispose(), s2.dispose(), s3.dispose()]);
  }
});

test('managedSource and VFrameClient support runSteps, progress reporting and slow-init blocking warnings', async () => {
  const warns = [];
  let observerCb = null;
  class MockObserver {
    constructor(cb) { observerCb = cb; }
    observe() {}
    disconnect() { observerCb = null; }
  }
  const env = { mode: 'interactive', isRecord: false, pptMode: false };
  const context = {
    V: { environment: env, getSceneEnergy: () => 0 },
    AbortController, DOMException, MessageChannel, performance, setTimeout, clearTimeout,
    PerformanceObserver: MockObserver,
    console: { error() {}, warn: msg => warns.push(msg) },
  };
  vm.runInNewContext(core, context);
  const V = context.V;
  const host = { isConnected: true, style: { visibility: '' } };
  const snapshots = [];
  const off = V._rt.frameRuntime.onProgress(() => snapshots.push(V._rt.frameRuntime.startupProgress()));

  let yieldsObserved = 0;
  const src = V.managedSource({
    id: 'chunked-gl',
    element: () => host,
    async initialize({ runSteps, reportProgress }) {
      observerCb?.({ getEntries: () => [{ duration: 360 }] });
      await runSteps(['mesh', 'shader', 'upload'], async (label, idx) => {
        reportProgress((idx + 1) / 3, label);
        await delay(2);
        yieldsObserved++;
      }, { budgetMs: 0.001 });
    },
    prepare() {},
  });
  await src.ready();
  off();
  assert.equal(yieldsObserved, 3);
  assert.ok(snapshots.some(s => Math.abs((s.progress || 0) - 1 / 3) < 0.01 && s.progressLabel === 'mesh'));
  assert.equal(snapshots.at(-1).progress, null);
  assert.ok(warns.some(w => w.includes('chunked-gl') && w.includes('360ms')));

  env.mode = 'record';
  env.isRecord = true;
  warns.length = 0;
  const recSrc = V.managedSource({
    id: 'record-gl',
    element: () => host,
    async initialize({ yield: stepYield, runSteps }) {
      let ran = 0;
      await stepYield();
      await runSteps([1, 2], () => { ran++; }, { budgetMs: 0.0001 });
      return ran;
    },
    prepare() {},
  });
  assert.equal(await recSrc.ready(), 2);
  assert.equal(warns.length, 0);

  let receive;
  const replies = [];
  const clientScope = {
    parent: {},
    AbortController, DOMException, performance, setTimeout, clearTimeout,
    addEventListener(type, cb) { if (type === 'message') receive = cb; },
    removeEventListener() {},
  };
  vm.runInNewContext(fs.readFileSync(path.join(PKG_ROOT, 'runtime/base/js/frame-client.js'), 'utf8'), clientScope);
  const { MessageChannel: NodeChannel } = await import('node:worker_threads');
  const ch = new NodeChannel();
  ch.port1.on('message', msg => replies.push(msg));
  const client = clientScope.VFrameClient.connect({
    origin: 'https://parent.test',
    async initialize({ runSteps, reportProgress }) {
      await runSteps(['a', 'b'], async (item, idx) => {
        reportProgress((idx + 1) / 2, item);
        await delay(5);
      }, { budgetMs: 0.001 });
    },
    prepare() {},
  });
  receive({
    source: clientScope.parent, origin: 'https://parent.test', ports: [ch.port2],
    data: { protocol: 'html-video-source-v1', sourceId: 'child', type: 'hello', session: 's1', mode: 'interactive' },
  });
  await new Promise(resolve => ch.port1.on('message', msg => { if (msg.type === 'ready') resolve(); }));
  assert.ok(replies.some(m => m.type === 'progress' && m.progress === 0.5 && m.label === 'a'));
  assert.equal(replies.at(-1).type, 'ready');
  await client.dispose();
  ch.port1.close();
  ch.port2.close();
  await Promise.all([src.dispose(), recSrc.dispose()]);
});
