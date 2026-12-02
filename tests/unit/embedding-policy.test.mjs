import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { MessageChannel } from 'node:worker_threads';
import { PKG_ROOT } from '../../tools/lib/paths.mjs';

const embedding = fs.readFileSync(`${PKG_ROOT}/runtime/base/js/src/embedding-policy.js`, 'utf8');
const client = fs.readFileSync(`${PKG_ROOT}/runtime/base/js/frame-client.js`, 'utf8');

function context(overrides = {}) {
  return {
    URL, URLSearchParams, DOMException, AbortController, console,
    origin: 'https://video.test',
    location: { protocol: 'https:', origin: 'https://video.test', hash: '' },
    ...overrides,
  };
}

function read(overrides) {
  const scope = context(overrides);
  vm.runInNewContext(`${embedding}\nthis.__policy = createEmbeddingPolicy(this);`, scope);
  assert.equal(scope.V, undefined);
  return scope.__policy;
}

test('host policies default to standard, defer parse errors to validate and never infer sandbox', () => {
  assert.equal(read().mode, 'standard');
  assert.equal(read().source, 'default');
  assert.throws(() => read({ __htmlVideoHostConfig: { mode: 'unknown' } }).validate(), /Unknown/);
  assert.throws(() => read({ __htmlVideoHostConfig: { mode: 'sandbox' } }).validate(), /host origin/);
  assert.throws(() => read({ __htmlVideoHostConfig: { mode: 'sandbox', hostOrigin: '*' } }).validate());
  assert.throws(() => read({ origin: 'null' }).validate(), { name: 'SecurityError' });
  assert.throws(() => read({ __htmlVideoHostConfig: { mode: 'sandbox', hostOrigin: 'https://host.test' } }).validate(), { name: 'SecurityError' });
  assert.doesNotThrow(() => read({ origin: 'null', location: { protocol: 'file:', hash: '' } }).validate());
});

test('trusted startup policy precedes URL declarations and propagates sandbox to children', () => {
  const policy = read({
    origin: 'null',
    location: { protocol: 'https:', hash: '#html-video-mode=standard&keep=1' },
    __htmlVideoHostConfig: { mode: 'sandbox', hostOrigin: 'https://host.test' },
  });
  policy.validate();
  assert.equal(policy.mode, 'sandbox');
  assert.equal(policy.source, 'config');
  const child = policy.childUrl(new URL('https://video.test/child.html#scene=2'));
  const hash = new URLSearchParams(child.hash.slice(1));
  assert.equal(hash.get('html-video-mode'), 'sandbox');
  assert.equal(hash.get('html-video-host-origin'), 'null');
  assert.equal(hash.get('scene'), '2');
});

function sandboxClient(prepare) {
  let receive;
  const parent = {};
  const scope = context({
    parent, origin: 'null',
    __htmlVideoHostConfig: { mode: 'sandbox', hostOrigin: 'null' },
    addEventListener(type, callback) { if (type === 'message') receive = callback; },
    removeEventListener() {},
  });
  vm.runInNewContext(client, scope);
  const connection = scope.VFrameClient.connect({ prepare });
  return { receive: event => receive(event), parent, connection };
}

function message(parent, port, overrides = {}) {
  return {
    source: parent, origin: 'null', ports: [port],
    data: { protocol: 'html-video-source-v1', sourceId: 'child', session: 'session', embeddingMode: 'sandbox', requestId: 0, type: 'hello' },
    ...overrides,
  };
}

test('sandbox client requires matching host/mode and a dedicated port; global commands cannot enter it', async () => {
  let calls = 0;
  const fixture = sandboxClient(() => { calls++; });
  const channel = new MessageChannel();
  const replies = [];
  channel.port1.on('message', value => replies.push(value));
  try {
    fixture.receive(message({}, channel.port2));
    fixture.receive(message(fixture.parent, channel.port2, { origin: 'https://wrong.test' }));
    fixture.receive(message(fixture.parent, channel.port2, { ports: [] }));
    const wrongMode = message(fixture.parent, channel.port2);
    wrongMode.data.embeddingMode = 'standard';
    fixture.receive(wrongMode);
    assert.equal(fixture.connection.ready, false);
    fixture.receive(message(fixture.parent, channel.port2));
    await new Promise(resolve => channel.port1.once('message', resolve));
    assert.equal(fixture.connection.ready, true);
    const packet = { protocol: 'html-video-source-v1', sourceId: 'child', session: 'session', type: 'prepare', requestId: 1, state: {}, frame: { id: 7 } };
    fixture.receive({ source: fixture.parent, origin: 'null', data: packet });
    channel.port1.postMessage({ ...packet, session: 'stale' });
    channel.port1.postMessage(packet);
    await new Promise(resolve => channel.port1.once('message', resolve));
    assert.equal(calls, 1);
    assert.equal(replies.at(-1).frameId, 7);
  } finally {
    await fixture.connection.dispose();
    channel.port1.close();
    channel.port2.close();
  }
});

test('closing a source port aborts an active preparation and releases the client', async () => {
  let started;
  const prepared = new Promise(resolve => { started = resolve; });
  let aborted = false;
  const fixture = sandboxClient((_state, _frame, { signal }) => new Promise(resolve => {
    signal.addEventListener('abort', () => { aborted = true; resolve(); }, { once: true });
    started();
  }));
  const channel = new MessageChannel();
  try {
    const ready = new Promise(resolve => channel.port1.once('message', resolve));
    fixture.receive(message(fixture.parent, channel.port2));
    await ready;
    channel.port1.postMessage({ protocol: 'html-video-source-v1', sourceId: 'child', session: 'session', type: 'prepare', requestId: 1, state: {}, frame: { id: 9 } });
    await prepared;
    const closed = new Promise(resolve => channel.port2.once('close', resolve));
    channel.port1.close();
    await closed;
    assert.equal(aborted, true);
    assert.equal(fixture.connection.ready, false);
  } finally {
    await fixture.connection.dispose();
    channel.port1.close();
    channel.port2.close();
  }
});

test('standalone frame client neither creates nor depends on the page V global', async () => {
  const replies = [];
  const parent = { postMessage: value => replies.push(value) };
  let receive;
  const original = { unrelated: true };
  const scope = context({
    V: original, parent,
    addEventListener(type, callback) { receive = callback; },
    removeEventListener() {},
  });
  vm.runInNewContext(client, scope);
  assert.equal(scope.V, original);
  assert.equal(scope.V._rt, undefined);
  scope.V = { replacement: true };
  const connection = scope.VFrameClient.connect({ origin: 'https://host.test', prepare() {} });
  receive({ source: parent, origin: 'https://host.test', data: { protocol: 'html-video-source-v1', sourceId: 'child', session: 'legacy', type: 'hello' } });
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(connection.ready, true);
  assert.equal(replies.at(-1).type, 'ready');
  await connection.dispose();

  const independent = context({ addEventListener() {}, removeEventListener() {} });
  vm.runInNewContext(client, independent);
  assert.equal(independent.V, undefined);
});

test('malformed embedding hash does not crash engine boot and getDeepLink preserves plain anchors while stripping host params', () => {
  const engineSrc = fs.readFileSync(`${PKG_ROOT}/runtime/base/js/engine.js`, 'utf8');
  const badHash = '#intro&html-video-mode=invalid&chapter=2&html-video-host-origin=https://host.test';
  const scope = context({
    location: { protocol: 'https:', origin: 'https://video.test', href: `https://video.test/index.html${badHash}`, hash: badHash, search: '' },
    document: { getElementById: () => null, querySelectorAll: () => [], addEventListener: () => {} },
    addEventListener: () => {},
    performance: { now: () => 0 },
  });
  vm.runInNewContext(engineSrc, scope);
  assert.equal(typeof scope.V.boot, 'function');
  assert.throws(() => scope.V._rt.embedding.validate(), /Unknown/);
  const deep = new URL(scope.V.getDeepLink(5));
  assert.equal(deep.searchParams.get('t'), '5');
  assert.equal(deep.hash, '#intro&chapter=2');

  const sandboxPolicy = read({
    origin: 'null',
    __htmlVideoHostConfig: { mode: 'sandbox', hostOrigin: 'https://host.test' },
  });
  const child = sandboxPolicy.childUrl(new URL('https://video.test/child.html#intro&scene=2'));
  assert.equal(child.hash.startsWith('#intro&scene=2&'), true);
  assert.equal(sandboxPolicy.stripUrl(child).hash, '#intro&scene=2');
});

test('sandbox mode hides manifest offline packs while preserving prebuilt zip packages and suppresses legacy webfull broadcast', () => {
  const downloadsSrc = fs.readFileSync(`${PKG_ROOT}/runtime/base/js/core/12h-player-downloads.js`, 'utf8');
  const inputSrc = fs.readFileSync(`${PKG_ROOT}/runtime/base/js/core/13d-player-input.js`, 'utf8');
  const links = [
    { rel: 'alternate', href: 'https://video.test/course/offline-manifest.json', type: 'application/vnd.html-video.offline-manifest+json', hreflang: '', attributes: { 'data-offline-pack': '' } },
  ];
  const dlScope = {
    location: { protocol: 'https:' },
    V: {
      _rt: { embedding: { mode: 'sandbox' }, factories: {} },
      environment: { isRecord: false },
      pptMode: false,
      getActiveLang: () => 'zh-CN',
      getBaseLang: () => 'zh-CN',
      uiStr: key => key,
    },
    document: {
      querySelectorAll: () => links.map(item => ({
        ...item,
        hasAttribute: name => Object.prototype.hasOwnProperty.call(item.attributes, name),
        getAttribute: name => (name === 'href' ? item.href : item.attributes[name] ?? null),
      })),
    },
  };
  vm.runInNewContext(downloadsSrc, dlScope);
  const manifestOnly = dlScope.V._rt.factories.createPlayerDownloads(async () => ({}), () => {});
  manifestOnly.discover({ id: 'demo' });
  assert.equal(manifestOnly.read().items.length, 0);

  links.push({ rel: 'alternate', href: 'https://video.test/course/demo-offline.zip', type: 'application/zip', hreflang: '', attributes: { 'data-offline-pack': '' } });
  manifestOnly.discover({ id: 'demo' });
  const actualItems = JSON.parse(JSON.stringify(manifestOnly.read().items)).map(i => ({ id: i.id, filename: i.filename }));
  assert.deepEqual(actualItems, [{ id: 'offline', filename: 'demo.zip' }]);

  const parentPosts = [];
  const noop = () => {};
  const styleStub = () => ({ setProperty: noop });
  const inputScope = {
    innerWidth: 1920,
    innerHeight: 1080,
    V: { _rt: { factories: {}, ui: { getUiCfg: () => ({ icons: {}, idleHideDelay: 0 }), swapBtnIcon: noop }, embedding: { mode: 'sandbox' } }, u: { clamp: v => v }, getCfg: () => ({}) },
    window: { parent: { postMessage: (...args) => parentPosts.push(args) } },
    document: { fullscreenElement: null, getElementById: () => null, body: { classList: { toggle: noop }, style: styleStub() } },
  };
  vm.runInNewContext(inputSrc, inputScope);
  const ctx = { S: { externalControls: false, webFull: false, reservedBottom: 0, overlayBottom: 0, stage: { style: styleStub() } }, fn: { scheduleUiHide: noop }, ui: {}, ptr: {}, sandboxState: { active: false }, RECORD: false, uiText: k => k, changed: noop };
  inputScope.V._rt.factories.createPlayerInput(ctx);
  ctx.fn.setWebFull(true);
  assert.equal(parentPosts.length, 0);

  inputScope.V._rt.embedding.mode = 'standard';
  ctx.S.externalControls = true;
  ctx.fn.setWebFull(false);
  assert.equal(parentPosts.length, 0);

  ctx.S.externalControls = false;
  ctx.fn.setWebFull(true);
  assert.equal(parentPosts.length, 1);
  assert.equal(parentPosts[0][0].type, 'video:webfull');
});
