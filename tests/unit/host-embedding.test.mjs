import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { connectPlayer, playerUrl } from '../../runtime/base/js/player-host.mjs';

const origin = 'https://host.test';
const scope = { origin, location: { href: origin + '/embed' } };

function hostFixture({ sandbox = null } = {}) {
  const parentEvents = new Map();
  const frameEvents = new Map();
  const messages = [];
  const clicks = [];
  const tokens = sandbox === null ? [] : String(sandbox).trim().split(/\s+/).filter(Boolean);
  const document = {
    baseURI: scope.location.href,
    defaultView: { addEventListener: (name, fn) => parentEvents.set(name, fn), removeEventListener: name => parentEvents.delete(name) },
    createElement: tag => ({
      tag,
      click() { clicks.push({ href: this.href, download: this.download, rel: this.rel }); },
      remove() {},
    }),
    body: { append() {} },
    head: { append() {} },
    addEventListener() {},
    removeEventListener() {},
  };
  const iframe = {
    src: origin + '/video', ownerDocument: document, contentWindow: { postMessage: (...args) => messages.push(args) },
    hasAttribute: name => name === 'sandbox' && sandbox !== null,
    getAttribute: name => (name === 'sandbox' ? sandbox : null),
    sandbox: { contains: token => tokens.includes(token) },
    addEventListener: (name, fn) => frameEvents.set(name, fn),
    removeEventListener: name => frameEvents.delete(name), toggleAttribute() {}, removeAttribute() {},
  };
  return { iframe, messages, parentEvents, frameEvents, clicks };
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

const ready = (mode, extras = {}) => ({
  type: 'ready',
  mode,
  methods: { display: [], downloads: ['start', 'cancel'], ...extras.methods },
  snapshots: { display: {}, downloads: { items: [], status: 'idle', percent: 0, error: null }, ...extras.snapshots },
});

test('playerUrl declares sandbox before navigation and preserves plain anchors and key/value params', () => {
  const url = new URL(playerUrl('/video?controls=external#intro&chapter=first', { mode: 'sandbox', window: scope }));
  assert.equal(url.searchParams.get('controls'), 'external');
  assert.equal(url.hash.startsWith('#intro&chapter=first&'), true);
  const hash = new URLSearchParams(url.hash.slice(1));
  assert.equal(hash.get('html-video-mode'), 'sandbox');
  assert.equal(hash.get('html-video-host-origin'), origin);
  const standard = new URL(playerUrl(url, { window: scope }));
  assert.equal(standard.hash.startsWith('#intro&chapter=first&'), true);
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

test('connectPlayer fails fast when iframe sandbox attribute conflicts with declared mode', async () => withChannels(async () => {
  const opaqueFrame = hostFixture({ sandbox: 'allow-scripts' });
  assert.throws(() => connectPlayer(opaqueFrame.iframe), /mode: "sandbox"/);
  assert.equal(opaqueFrame.messages.length, 0);

  const plainFrame = hostFixture();
  assert.throws(() => connectPlayer(plainFrame.iframe, { mode: 'sandbox' }), /sandboxedByHeader/);
  assert.equal(plainFrame.messages.length, 0);

  const permissiveFrame = hostFixture({ sandbox: 'allow-scripts allow-same-origin' });
  assert.throws(() => connectPlayer(permissiveFrame.iframe, { mode: 'sandbox' }), /without allow-same-origin/);
  assert.equal(permissiveFrame.messages.length, 0);

  const headerSandboxed = hostFixture();
  headerSandboxed.iframe.src = playerUrl(headerSandboxed.iframe.src, { mode: 'sandbox', window: scope });
  const connection = connectPlayer(headerSandboxed.iframe, { mode: 'sandbox', sandboxedByHeader: true });
  assert.equal(headerSandboxed.messages[0][1], '*');
  TestChannel.last.port1.onmessage({ data: ready('sandbox') });
  assert.ok(await connection.whenReady());
  connection.disconnect();
}));

test('sandbox SDK proxies safe same-origin downloads in host without port RPC and blocks unsafe URLs', async () => withChannels(async () => {
  const { iframe, clicks } = hostFixture({ sandbox: 'allow-scripts' });
  iframe.src = playerUrl(iframe.src, { mode: 'sandbox', window: scope });
  const connection = connectPlayer(iframe, { mode: 'sandbox' });
  const port = TestChannel.last.port1;
  port.onmessage({
    data: ready('sandbox', {
      snapshots: {
        downloads: {
          items: [
            { id: 'image', label: 'PPTX', href: `${origin}/demo/demo.pptx`, filename: 'demo.pptx' },
            { id: 'offline', label: 'ZIP', href: `${origin}/demo/demo.zip`, filename: 'demo.zip' },
            { id: 'evil-cross', label: 'Evil', href: 'https://evil.test/steal.pptx', filename: 'evil.pptx' },
            { id: 'evil-proto', label: 'Proto', href: 'javascript:alert(1)', filename: 'x.pptx' },
          ],
          status: 'idle', percent: 0, error: null,
        },
      },
    }),
  });
  const player = await connection.whenReady();
  const rpcBefore = port.messages.length;
  await player.downloads.start('image');
  await player.downloads.start('offline');
  assert.equal(port.messages.length, rpcBefore);
  assert.deepEqual(clicks, [
    { href: `${origin}/demo/demo.pptx`, download: 'demo.pptx', rel: 'noopener' },
    { href: `${origin}/demo/demo.zip`, download: 'demo.zip', rel: 'noopener' },
  ]);
  await assert.rejects(() => player.downloads.start('evil-cross'), { name: 'SecurityError' });
  await assert.rejects(() => player.downloads.start('evil-proto'), { name: 'SecurityError' });
  connection.disconnect();
}));

test('sandbox SDK requires matching ready and never falls back to standard', async () => withChannels(async () => {
  const { iframe, messages } = hostFixture({ sandbox: 'allow-scripts' });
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
  const { iframe, messages, parentEvents } = hostFixture({ sandbox: 'allow-scripts' });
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

test('host SDK validates engineVersion and protocolVersion and synthesizes fallback runtime snapshot', async () => withChannels(async () => {
  const plain = hostFixture();
  assert.throws(() => connectPlayer(plain.iframe, { expectedEngineVersion: '' }), TypeError);
  assert.throws(() => connectPlayer(plain.iframe, { expectedEngineVersion: 123 }), TypeError);

  const pinnedOk = hostFixture({ sandbox: 'allow-scripts' });
  pinnedOk.iframe.src = playerUrl(pinnedOk.iframe.src, { mode: 'sandbox', window: scope });
  const okConn = connectPlayer(pinnedOk.iframe, { mode: 'sandbox', expectedEngineVersion: '2.12.0' });
  TestChannel.last.port1.onmessage({
    data: {
      ...ready('sandbox', { methods: { runtime: [] } }),
      protocolVersion: 1,
      engineVersion: '2.12.0',
      snapshots: {
        ...ready('sandbox').snapshots,
        runtime: { engineVersion: '2.12.0', protocol: 'html-video-player-v1', protocolVersion: 1, mode: 'sandbox' },
      },
    },
  });
  const okPlayer = await okConn.whenReady();
  assert.deepEqual(okPlayer.runtime.getSnapshot(), {
    engineVersion: '2.12.0', protocol: 'html-video-player-v1', protocolVersion: 1, mode: 'sandbox',
  });
  okConn.disconnect();

  const verMismatch = hostFixture({ sandbox: 'allow-scripts' });
  verMismatch.iframe.src = playerUrl(verMismatch.iframe.src, { mode: 'sandbox', window: scope });
  const badVerConn = connectPlayer(verMismatch.iframe, { mode: 'sandbox', expectedEngineVersion: '2.12.0' });
  const badVerPort = TestChannel.last.port1;
  badVerPort.onmessage({ data: { ...ready('sandbox'), protocolVersion: 1, engineVersion: '2.11.0' } });
  await assert.rejects(() => badVerConn.whenReady(), error => error.name === 'VersionError');
  assert.equal(badVerPort.closed, true);

  const protoMismatch = hostFixture();
  const badProtoConn = connectPlayer(protoMismatch.iframe);
  const badProtoPort = TestChannel.last.port1;
  badProtoPort.onmessage({ data: { ...ready('standard'), protocolVersion: 2, engineVersion: '2.12.0' } });
  await assert.rejects(() => badProtoConn.whenReady(), error => error.name === 'VersionError');
  assert.equal(badProtoPort.closed, true);

  const legacy = hostFixture();
  const legacyConn = connectPlayer(legacy.iframe);
  TestChannel.last.port1.onmessage({ data: ready('standard') });
  const legacyPlayer = await legacyConn.whenReady();
  assert.deepEqual(legacyPlayer.runtime.getSnapshot(), {
    engineVersion: null, protocol: 'html-video-player-v1', protocolVersion: 1, mode: 'standard',
  });
  legacyConn.disconnect();
}));
