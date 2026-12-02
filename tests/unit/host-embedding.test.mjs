import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { connectPlayer, playerUrl } from '../../runtime/base/js/player-host.mjs';

const origin = 'https://host.test';
const scope = { origin, location: { href: origin + '/embed' } };

function hostFixture() {
  const parentEvents = new Map();
  const frameEvents = new Map();
  const messages = [];
  const document = {
    baseURI: scope.location.href,
    defaultView: { addEventListener: (name, fn) => parentEvents.set(name, fn), removeEventListener: name => parentEvents.delete(name) },
    createElement: () => ({ remove() {} }),
    head: { append() {} },
    addEventListener() {},
    removeEventListener() {},
  };
  const iframe = {
    src: origin + '/video', ownerDocument: document, contentWindow: { postMessage: (...args) => messages.push(args) },
    addEventListener: (name, fn) => frameEvents.set(name, fn),
    removeEventListener: name => frameEvents.delete(name), toggleAttribute() {}, removeAttribute() {},
  };
  return { iframe, messages, parentEvents, frameEvents };
}

class TestPort {
  messages = [];
  listeners = new Map();
  closed = false;
  postMessage(data) { this.messages.push(data); }
  addEventListener(name, fn) { this.listeners.set(name, fn); }
  close() { this.closed = true; }
}

class TestChannel {
  constructor() { TestChannel.last = this; }
  port1 = new TestPort();
  port2 = new TestPort();
}

async function withChannels(fn) {
  const original = globalThis.MessageChannel;
  globalThis.MessageChannel = TestChannel;
  try { await fn(); } finally { globalThis.MessageChannel = original; }
}

const ready = mode => ({ type: 'ready', mode, methods: { display: [] }, snapshots: { display: {} } });

test('playerUrl declares sandbox before navigation and preserves existing startup state', () => {
  const url = new URL(playerUrl('/video?controls=external#chapter=first', { mode: 'sandbox', window: scope }));
  assert.equal(url.searchParams.get('controls'), 'external');
  const hash = new URLSearchParams(url.hash.slice(1));
  assert.equal(hash.get('chapter'), 'first');
  assert.equal(hash.get('html-video-mode'), 'sandbox');
  assert.equal(hash.get('html-video-host-origin'), origin);
  const standard = new URL(playerUrl(url, { window: scope }));
  assert.equal(new URLSearchParams(standard.hash.slice(1)).get('html-video-mode'), 'standard');
  assert.equal(new URLSearchParams(standard.hash.slice(1)).has('html-video-host-origin'), false);
  assert.throws(() => playerUrl('/video', { mode: 'auto', window: scope }), /Unknown/);
  assert.throws(() => playerUrl('javascript:alert(1)', { window: scope }), /HTTP/);
});

test('standard SDK preserves exact-origin and legacy ready behavior', async () => withChannels(async () => {
  const { iframe, messages } = hostFixture();
  const connection = connectPlayer(iframe);
  const [message, target, ports] = messages[0];
  assert.equal(message.mode, 'standard');
  assert.equal(target, origin);
  assert.ok(ports[0] instanceof TestPort);
  const port = TestChannel.last.port1;
  port.onmessage({ data: ready(undefined) });
  assert.ok(await connection.whenReady());
  connection.disconnect();
  assert.equal(port.closed, true);
}));

test('sandbox SDK requires matching ready and never falls back to standard', async () => withChannels(async () => {
  const { iframe, messages } = hostFixture();
  iframe.src = playerUrl(iframe.src, { mode: 'sandbox', window: scope });
  const connection = connectPlayer(iframe, { mode: 'sandbox' });
  assert.equal(messages[0][1], '*');
  const local = TestChannel.last.port1;
  const waiting = connection.whenReady();
  local.onmessage({ data: ready(undefined) });
  await assert.rejects(waiting, { name: 'SecurityError' });
  assert.equal(local.closed, true);
  assert.equal(messages.length, 1);
  connection.disconnect();
}));

test('sandbox restored notifications bind source, origin and declared mode', async () => withChannels(async () => {
  const { iframe, messages, parentEvents } = hostFixture();
  iframe.src = playerUrl(iframe.src, { mode: 'sandbox', window: scope });
  assert.throws(() => connectPlayer(iframe), /startup mode/);
  const connection = connectPlayer(iframe, { mode: 'sandbox' });
  const old = TestChannel.last.port1;
  old.onmessage({ data: ready('sandbox') });
  await connection.whenReady();
  const notify = parentEvents.get('message');
  const event = { source: iframe.contentWindow, origin: 'null', data: { protocol: 'html-video-player-v1', type: 'available', mode: 'sandbox' } };
  notify({ ...event, source: {} });
  notify({ ...event, origin });
  notify({ ...event, data: { ...event.data, mode: 'standard' } });
  assert.equal(messages.length, 1);
  notify(event);
  assert.equal(messages.length, 2);
  assert.equal(old.closed, true);
  connection.disconnect();
}));

function courseFixture(mode, opts = {}) {
  const { hostOrigin = origin, source = 'url', hostOrigins, validate = () => {} } = typeof opts === 'string' ? { hostOrigin: opts } : opts;
  const listeners = new Map();
  let resolve;
  const waiting = new Promise(done => { resolve = done; });
  const player = { audio: { getSnapshot: () => ({}), subscribe: () => () => {}, setVolume() {} } };
  const parent = {};
  const config = hostOrigins === undefined ? {} : { hostOrigins };
  const context = {
    V: { _rt: { embedding: { mode, hostOrigin, source, validate } }, config, whenPlayerReady: () => waiting },
    parent, location: { origin }, DOMException, Map, Set, Object, queueMicrotask, setTimeout, clearTimeout,
    document: { body: { removeAttribute() {} } },
    addEventListener: (name, fn) => listeners.set(name, fn),
  };
  context.window = context;
  vm.runInNewContext(fs.readFileSync(new URL('../../runtime/base/js/core/15-player-host.js', import.meta.url), 'utf8'), context);
  const send = (port, declaredMode = mode, senderOrigin = hostOrigin) => listeners.get('message')({
    source: parent, origin: senderOrigin, ports: [port], data: { protocol: 'html-video-player-v1', mode: declaredMode },
  });
  return { send, listeners, resolve: () => resolve(player) };
}

const flush = () => new Promise(resolve => setImmediate(resolve));

test('course rejects mode and host mismatches before waiting for player readiness', async () => {
  const fixture = courseFixture('sandbox');
  const wrongMode = new TestPort(), wrongOrigin = new TestPort();
  fixture.send(wrongMode, 'standard');
  fixture.send(wrongOrigin, 'sandbox', 'https://other.test');
  await flush();
  assert.equal(wrongMode.messages[0].error.name, 'SecurityError');
  assert.equal(wrongOrigin.messages[0].error.name, 'SecurityError');
  assert.equal(wrongMode.closed, true);
  assert.equal(wrongOrigin.closed, true);
});

test('course only activates newest pending handshake and cancels pending readiness on pagehide', async () => {
  const fixture = courseFixture('sandbox');
  const first = new TestPort(), newest = new TestPort();
  fixture.send(first);
  fixture.send(newest);
  fixture.resolve();
  await flush();
  assert.equal(first.closed, true);
  assert.equal(first.messages.length, 0);
  assert.equal(newest.messages[0].type, 'ready');
  assert.equal(newest.messages[0].mode, 'sandbox');
  const pending = courseFixture('sandbox');
  const cancelled = new TestPort();
  pending.send(cancelled);
  pending.listeners.get('pagehide')();
  pending.resolve();
  await flush();
  assert.equal(cancelled.closed, true);
  assert.equal(cancelled.messages.length, 0);
});

test('sandbox mode honors explicit hostOrigins for URL declarations while trusting config injection', async () => {
  const urlBlocked = courseFixture('sandbox', { source: 'url', hostOrigins: ['https://allowed.test'] });
  const deniedPort = new TestPort();
  urlBlocked.send(deniedPort, 'sandbox', origin);
  urlBlocked.resolve();
  await flush();
  assert.equal(deniedPort.messages[0].error.name, 'SecurityError');
  assert.equal(deniedPort.closed, true);

  const configTrusted = courseFixture('sandbox', { source: 'config', hostOrigins: ['https://allowed.test'] });
  const allowedPort = new TestPort();
  configTrusted.send(allowedPort, 'sandbox', origin);
  configTrusted.resolve();
  await flush();
  assert.equal(allowedPort.messages[0].type, 'ready');
});

test('host handshake immediately surfaces deferred startup policy errors instead of hanging', async () => {
  const broken = courseFixture(null, {
    validate() { throw new TypeError('Unknown player embedding mode'); },
  });
  const port = new TestPort();
  broken.send(port, 'standard', origin);
  await flush();
  assert.equal(port.messages[0].type, 'error');
  assert.equal(port.messages[0].error.name, 'TypeError');
  assert.equal(port.closed, true);
});
