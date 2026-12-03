/* 父页面 SDK，可独立导入，不加载课程播放器和样式。 */
const protocol = 'html-video-player-v1';
const protocolVersion = 1;
const modes = Object.freeze({ STANDARD: 'standard', SANDBOX: 'sandbox' });
const modeParameter = 'html-video-mode';
const hostParameter = 'html-video-host-origin';
const excludedHashKeys = new Set([modeParameter, hostParameter]);

function embeddingMode(value = modes.STANDARD) {
  if (!Object.values(modes).includes(value)) throw new TypeError('Unknown player embedding mode');
  return value;
}

function hostOrigin(scope) {
  const origin = scope.origin ?? new URL(scope.location.href).origin;
  if (origin === 'null') return origin;
  const url = new URL(origin);
  if (!['http:', 'https:'].includes(url.protocol) || url.origin !== origin) {
    throw new TypeError('An exact HTTP(S) host origin is required');
  }
  return origin;
}

function decodeHashKey(token) {
  const eqIndex = token.indexOf('=');
  const rawKey = (eqIndex < 0 ? token : token.slice(0, eqIndex)).replace(/\+/g, ' ');
  try {
    return decodeURIComponent(rawKey);
  } catch {
    return rawKey;
  }
}

function keptHashTokens(hash) {
  const raw = (hash || '').replace(/^#/, '');
  if (!raw) return [];
  // 按原文逐段过滤嵌入参数，避免 #intro 等普通锚点被 URLSearchParams 改写成 #intro=。
  return raw.split('&').filter(token => token && !excludedHashKeys.has(decodeHashKey(token)));
}

function applyEmbeddingHash(url, mode, host) {
  const tokens = keptHashTokens(url.hash);
  const serialized = new URLSearchParams();
  serialized.set(modeParameter, mode);
  if (mode === modes.SANDBOX) serialized.set(hostParameter, host);
  url.hash = `#${[...tokens, serialized.toString()].join('&')}`;
  return url;
}

// 在 iframe 导航前声明嵌入模式，供受管子页面在播放器就绪前读取策略。
export function playerUrl(src, options = {}) {
  const mode = embeddingMode(options.mode);
  const scope = options.window ?? globalThis;
  const url = new URL(src, scope.location?.href);
  if (!['http:', 'https:'].includes(url.protocol)) throw new TypeError('A player HTTP(S) URL is required');
  const host = mode === modes.SANDBOX ? hostOrigin(scope) : null;
  return applyEmbeddingHash(url, mode, host).href;
}

function validateDeclaredMode(iframe, mode) {
  const source = new URL(iframe.src, iframe.ownerDocument.baseURI);
  const declaration = new URLSearchParams(source.hash.slice(1)).get(modeParameter);
  if (declaration !== null && embeddingMode(declaration) !== mode) {
    throw new TypeError('Player startup mode does not match the connection mode');
  }
}

function iframeSandboxState(iframe) {
  if (typeof iframe.hasAttribute !== 'function' || !iframe.hasAttribute('sandbox')) return 'none';
  if (typeof iframe.sandbox?.contains === 'function') {
    return iframe.sandbox.contains('allow-same-origin') ? 'same-origin' : 'opaque';
  }
  const tokens = String(iframe.getAttribute?.('sandbox') || '').trim().split(/\s+/);
  return tokens.includes('allow-same-origin') ? 'same-origin' : 'opaque';
}

function validateSandboxAttribute(iframe, mode, sandboxedByHeader) {
  const state = iframeSandboxState(iframe);
  if (mode === modes.STANDARD && state === 'opaque') {
    throw new TypeError('Sandboxed iframe without allow-same-origin requires mode: "sandbox"');
  }
  if (mode === modes.SANDBOX && state === 'same-origin') {
    throw new TypeError('Sandbox mode requires an opaque iframe without allow-same-origin');
  }
  // 默认禁止对未沙箱化的 iframe 使用 targetOrigin "*" 传递端口；服务端响应头沙箱需显式传 sandboxedByHeader。
  if (mode === modes.SANDBOX && state === 'none' && !sandboxedByHeader) {
    throw new TypeError('Sandbox mode requires an iframe sandbox attribute (or sandboxedByHeader: true)');
  }
}


function deferred() {
  let resolve, reject;
  const promise = new Promise((ok, fail) => { resolve = ok; reject = fail; });
  return { promise, resolve, reject };
}

function freezeData(value) {
  if (!value || typeof value !== 'object' || Object.isFrozen(value)) return value;
  Object.values(value).forEach(freezeData);
  return Object.freeze(value);
}

function notify(listeners, ...args) {
  for (const listener of [...listeners]) {
    try { listener(...args); } catch (error) { console.error(error); }
  }
}

function remoteError(data) {
  const error = new Error(data.message);
  error.name = data.name;
  return error;
}

function hostDisplay(container, onChange) {
  const doc = container.ownerDocument;
  // 宿主按钮必须在收到用户点击的文档内请求全屏，才能把外部底栏和课程一起放大。
  const style = doc.createElement('style');
  style.textContent = '[data-html-video-expanded]{position:fixed!important;inset:0!important;width:100%!important;height:100%!important;margin:0!important;z-index:2147483647!important}';
  let expanded = false;
  function setWebFullscreen(active) {
    expanded = Boolean(active);
    if (expanded) doc.head.append(style);
    else style.remove();
    container.toggleAttribute('data-html-video-expanded', expanded);
    onChange();
  }
  function escape(event) {
    if (event.key === 'Escape' && expanded && !doc.fullscreenElement) setWebFullscreen(false);
  }
  doc.addEventListener('fullscreenchange', onChange);
  doc.addEventListener('keydown', escape);
  return {
    read: () => ({ fullscreen: doc.fullscreenElement === container, canFullscreen: Boolean(doc.fullscreenEnabled),
      webFullscreen: expanded, canWebFullscreen: true }),
    commands: { setWebFullscreen, async setFullscreen(active) {
      if (active && doc.fullscreenElement !== container) await container.requestFullscreen();
      else if (!active && doc.fullscreenElement === container) await doc.exitFullscreen();
    } },
    close() {
      doc.removeEventListener('fullscreenchange', onChange);
      doc.removeEventListener('keydown', escape);
      if (expanded) { container.removeAttribute('data-html-video-expanded'); style.remove(); }
    },
  };
}

function remoteScrubber(send) {
  let inFlight = null, queued = null;

  function transmit(args) {
    const result = send('previewScrub', args);
    inFlight = result;
    const complete = () => {
      if (inFlight !== result) return;
      inFlight = null;
      drain();
    };
    result.then(complete, complete);
    return result;
  }

  function drain() {
    if (!queued) return;
    const { args, reply } = queued;
    queued = null;
    transmit(args).then(reply.resolve, reply.reject);
  }

  return {
    previewScrub(...args) {
      if (!inFlight) return transmit(args);
      if (!queued) queued = { reply: deferred() };
      queued.args = args;
      return queued.reply.promise;
    },
    endScrub(...args) {
      // 同一 MessagePort 保序：先发最后一次预览，再发提交，慢帧不会在松手后覆盖终点。
      drain();
      return send('endScrub', args);
    },
  };
}

function resolveSafeDownloadUrl(href, allowedOrigin) {
  const url = new URL(href);
  if (!['http:', 'https:'].includes(url.protocol) || url.origin !== allowedOrigin) {
    throw new DOMException('Download URL origin does not match course origin', 'SecurityError');
  }
  return url.href;
}

function isSafeDownloadFilename(filename) {
  return typeof filename === 'string' && filename.length > 0 && !/[\\/]/.test(filename);
}

function triggerHostDownload(doc, item, allowedOrigin) {
  const href = resolveSafeDownloadUrl(item.href, allowedOrigin);
  if (!isSafeDownloadFilename(item.filename)) {
    throw new TypeError('Host download requires a plain filename');
  }
  const anchor = doc.createElement('a');
  anchor.href = href;
  anchor.download = item.filename;
  anchor.rel = 'noopener';
  doc.body?.append?.(anchor);
  anchor.click();
  anchor.remove?.();
}

function bindSandboxDownloads(group, doc, readSnapshot, targetOrigin, isClosed) {
  const remoteStart = group.start;
  group.start = async id => {
    if (isClosed()) throw new DOMException('Player disconnected', 'AbortError');
    const item = readSnapshot()?.items?.find(entry => entry.id === id);
    if (!item) throw new RangeError('Unavailable download: ' + id);
    if (!item.filename) return remoteStart(id);
    // 沙箱禁止 iframe 内直接 <a download>，由宿主在严格核对课程同源与安全文件名后代为触发。
    triggerHostDownload(doc, item, targetOrigin);
  };
}

function remoteSession(port, hello, display, sessionOptions = {}) {
  const player = {}, snapshots = {}, listeners = new Map(), calls = new Map();
  let sequence = 0, closed = false, childDisplay = hello.snapshots.display;

  function call(group, method, args) {
    if (closed) return Promise.reject(new DOMException('Player disconnected', 'AbortError'));
    const id = ++sequence, result = deferred();
    calls.set(id, result);
    try { port.postMessage({ type: 'call', group, method, args, id }); }
    catch (error) { calls.delete(id); result.reject(error); }
    return result.promise;
  }

  function patch(changes) {
    const names = Object.keys(changes);
    // 先替换整批快照，再通知任一组件，避免读取到新语种和旧章节的组合。
    for (const name of names) {
      let data = changes[name];
      if (name === 'display') { childDisplay = data; data = { ...data, ...display.read() }; }
      snapshots[name] = freezeData(data);
    }
    for (const name of names) notify(listeners.get(name), snapshots[name]);
  }

  function receive(message) {
    if (message.type === 'state') { patch(message.changes); return; }
    if (message.type !== 'result') return;
    const result = calls.get(message.id);
    if (!result) return;
    calls.delete(message.id);
    if (message.error) result.reject(remoteError(message.error));
    else result.resolve(message.value);
  }

  for (const [name, methods] of Object.entries(hello.methods)) {
    const observers = new Set();
    listeners.set(name, observers);
    const group = {
      getSnapshot: () => snapshots[name],
      subscribe(fn) {
        if (closed) throw new DOMException('Player disconnected', 'AbortError');
        observers.add(fn);
        return () => observers.delete(fn);
      },
    };
    for (const method of methods) group[method] = (...args) => call(name, method, args);
    if (name === 'timeline') Object.assign(group, remoteScrubber((method, args) => call(name, method, args)));
    if (name === 'display') {
      for (const [key, fn] of Object.entries(display.commands)) group[key] = async (...args) => {
        if (closed) throw new DOMException('Player disconnected', 'AbortError');
        return fn(...args);
      };
    }
    if (name === 'downloads' && sessionOptions.mode === modes.SANDBOX && sessionOptions.doc) {
      bindSandboxDownloads(group, sessionOptions.doc, () => snapshots.downloads, sessionOptions.targetOrigin, () => closed);
    }
    player[name] = Object.freeze(group);
  }
  patch(hello.snapshots);

  function syncDisplay() {
    const state = display.read();
    port.postMessage({ type: 'host-display', active: state.fullscreen || state.webFullscreen });
    patch({ display: childDisplay });
  }
  syncDisplay();
  if (!player.runtime) {
    player.runtime = createFallbackRuntimeGroup(hello, sessionOptions.mode || modes.STANDARD, () => closed);
  }
  return {
    player: Object.freeze(player), receive, syncDisplay,
    close() {
      closed = true;
      for (const call of calls.values()) call.reject(new DOMException('Player disconnected', 'AbortError'));
      calls.clear();
      listeners.forEach(group => group.clear());
    },
  };
}

function validateExpectedEngineVersion(value) {
  if (value === undefined) return null;
  if (typeof value !== 'string' || !value.trim()) {
    throw new TypeError('expectedEngineVersion must be a non-empty string');
  }
  return value.trim();
}

function validateReadyHandshake(message, mode, expectedEngineVersion) {
  if ((message.mode ?? modes.STANDARD) !== mode) {
    return new DOMException('Player embedding mode does not match the host declaration', 'SecurityError');
  }
  if (message.protocolVersion !== undefined && message.protocolVersion !== protocolVersion) {
    return new DOMException(`Unsupported player protocol version: ${message.protocolVersion}`, 'VersionError');
  }
  if (expectedEngineVersion && message.engineVersion !== expectedEngineVersion) {
    return new DOMException(
      `Engine version mismatch: expected ${expectedEngineVersion}, got ${message.engineVersion ?? 'unknown'}`,
      'VersionError'
    );
  }
  return null;
}

function createFallbackRuntimeGroup(hello, mode, isClosed) {
  const snapshot = freezeData({
    engineVersion: typeof hello.engineVersion === 'string' ? hello.engineVersion : null,
    protocol,
    protocolVersion: hello.protocolVersion ?? protocolVersion,
    mode,
  });
  return Object.freeze({
    getSnapshot: () => snapshot,
    subscribe() {
      if (isClosed()) throw new DOMException('Player disconnected', 'AbortError');
      return () => {};
    },
  });
}

export function connectPlayer(iframe, options = {}) {
  const mode = embeddingMode(options.mode);
  const expectedEngineVersion = validateExpectedEngineVersion(options.expectedEngineVersion);
  validateDeclaredMode(iframe, mode);
  validateSandboxAttribute(iframe, mode, Boolean(options.sandboxedByHeader));
  const target = new URL(options.origin || iframe.src, iframe.ownerDocument.baseURI);
  if (!['https:', 'http:'].includes(target.protocol)) throw new TypeError('A player HTTP(S) origin is required');
  if (!iframe.contentWindow) throw new TypeError('Attach the player iframe before connecting');
  const container = options.container || iframe;
  if (container !== iframe && !container.contains(iframe)) throw new TypeError('Fullscreen container must contain the player iframe');
  // 默认握手等待覆盖播放器内置的 30 秒首帧资源等待，可由宿主按课程大小调整。
  const timeoutMs = options.timeoutMs ?? 60000;
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new RangeError('Invalid connection timeout');
  const listeners = new Set(), waiters = new Set();
  let port = null, session = null, stopped = false, timer = 0, problem = null;
  const display = hostDisplay(container, () => session?.syncDisplay());

  function detach() {
    clearTimeout(timer);
    session?.close();
    session = null;
    if (port) {
      port.onmessage = null;
      port.postMessage({ type: 'disconnect' });
      port.close();
      port = null;
    }
  }

  function fail(error) {
    detach();
    problem = error;
    for (const waiter of waiters) waiter.reject(error);
    waiters.clear();
    notify(listeners, null, error);
  }

  function waitForNavigation() {
    detach();
    problem = null;
    notify(listeners, null, null);
    timer = setTimeout(() => fail(new DOMException('Course did not reconnect', 'TimeoutError')), timeoutMs);
  }

  function receive(message) {
    if (message.type === 'closed') { waitForNavigation(); return; }
    if (message.type === 'error') { fail(remoteError(message.error)); return; }
    if (message.type !== 'ready') { session?.receive(message); return; }
    const mismatch = validateReadyHandshake(message, mode, expectedEngineVersion);
    if (mismatch) {
      fail(mismatch);
      return;
    }
    session?.close();
    clearTimeout(timer);
    session = remoteSession(port, message, display, { mode, targetOrigin: target.origin, doc: iframe.ownerDocument });
    for (const waiter of waiters) waiter.resolve(session.player);
    waiters.clear();
    notify(listeners, session.player, null);
  }

  function connect() {
    const wasReady = Boolean(session);
    detach();
    problem = null;
    if (wasReady) notify(listeners, null, null);
    const channel = new MessageChannel();
    const local = channel.port1;
    port = local;
    local.onmessage = ({ data }) => { if (port === local) receive(data); };
    local.onmessageerror = () => { if (port === local) fail(new Error('Unreadable player message')); };
    local.addEventListener('close', () => { if (port === local) fail(new DOMException('Player disconnected', 'AbortError')); });
    timer = setTimeout(() => fail(new DOMException('Player connection timed out', 'TimeoutError')), timeoutMs);
    iframe.contentWindow.postMessage({ protocol, mode }, mode === modes.SANDBOX ? '*' : target.origin, [channel.port2]);
  }

  function whenReady() {
    if (problem) return Promise.reject(problem);
    if (session) return Promise.resolve(session.player);
    const waiter = deferred();
    waiters.add(waiter);
    return waiter.promise;
  }

  const parent = iframe.ownerDocument.defaultView;
  function reconnectRestoredCourse(event) {
    const expectedOrigin = mode === modes.SANDBOX ? 'null' : target.origin;
    if (event.origin !== expectedOrigin || event.source !== iframe.contentWindow) return;
    if ((event.data?.mode ?? modes.STANDARD) !== mode) return;
    if (event.data?.protocol === protocol && event.data.type === 'available') connect();
  }
  parent.addEventListener('message', reconnectRestoredCourse);
  iframe.addEventListener('load', connect);
  connect();
  return {
    whenReady,
    subscribe(listener) {
      if (stopped) throw new DOMException('Connection closed', 'InvalidStateError');
      listeners.add(listener);
      if (session || problem) listener(session?.player || null, problem);
      return () => listeners.delete(listener);
    },
    disconnect() {
      if (stopped) return;
      stopped = true;
      iframe.removeEventListener('load', connect);
      parent.removeEventListener('message', reconnectRestoredCourse);
      display.close();
      fail(new DOMException('Connection closed', 'AbortError'));
      listeners.clear();
    },
  };
}
