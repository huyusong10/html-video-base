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
