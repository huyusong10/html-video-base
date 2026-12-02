/* 外部受管画面：共享初始化、状态提交、宿主显隐与可选 iframe 协议。 */
(function (V) {
  const PROTOCOL = 'html-video-source-v1';

  function aborted() { return new DOMException('Source operation cancelled', 'AbortError'); }

  function timeout(value, fallback, name) {
    const result = value === undefined ? fallback : Number(value);
    if (!Number.isFinite(result) || result <= 0) throw new TypeError(`${name} must be positive`);
    return result;
  }

  function initializeSource(definition, lifetime, waitMs) {
    let timer, cancel, expire;
    const stopped = new Promise((_, reject) => {
      cancel = () => reject(aborted());
      lifetime.signal.addEventListener('abort', cancel, { once: true });
      expire = () => {
        reject(new Error(`Initialization timed out after ${waitMs}ms`));
        lifetime.abort();
      };
    });
    const work = Promise.resolve(V._rt.loading?.waitForPaint?.()).then(() => {
      if (lifetime.signal.aborted) throw aborted();
      timer = setTimeout(expire, waitMs);
      return definition.initialize?.({ signal: lifetime.signal, mode: V.environment.mode });
    });
    return Promise.race([work, stopped]).finally(() => {
      clearTimeout(timer);
      lifetime.signal.removeEventListener('abort', cancel);
    });
  }

  function removePlugin(plugin) {
    const index = V.plugins.indexOf(plugin);
    if (index >= 0) V.plugins.splice(index, 1);
  }

  V.managedSource = function (definition) {
    if (!definition?.id || typeof definition.element !== 'function' || typeof definition.prepare !== 'function') {
      throw new TypeError('managedSource requires id, element() and prepare()');
    }
    const readyMs = timeout(definition.readyTimeoutMs, 15000, 'readyTimeoutMs');
    let state = null, lifetime = null, initialized = null, initializedData, phase = 'idle';
    let disposed = false, visibility = null, previousVisibility = '', disposing = null;
    let previousActive = null;

    function ready() {
      if (disposed) return Promise.reject(aborted());
      if (initialized) return initialized;
      lifetime = new AbortController();
      phase = 'loading';
      initialized = initializeSource(definition, lifetime, readyMs).then(result => {
        if (!disposed) phase = 'ready';
        initializedData = result;
        return result;
      }, cause => {
        if (!disposed) phase = 'failed';
        if (cause?.name === 'AbortError') throw cause;
        throw new Error(`Frame source "${definition.id}" failed during initialization: ${cause?.message ?? String(cause)}`, { cause });
      });
      initialized.catch(error => { if (!disposed) V._rt.frameRuntime.report(error); });
      return initialized;
    }

    function active(frame) {
      return !disposed && state !== null && (!definition.active || definition.active(frame, state));
    }

    function retry() {
      if (phase === 'failed') { lifetime?.abort(); lifetime = null; initialized = null; }
      return ready();
    }

    function syncHostVisibility(element, visible, frame) {
      if (!element) return;
      if (element !== visibility) {
        visibility = element;
        previousVisibility = element.style.visibility;
        previousActive = null;
      }
      const nextVisibility = visible ? previousVisibility : 'hidden';
      if (element.style.visibility !== nextVisibility) element.style.visibility = nextVisibility;
      if (previousActive !== visible) {
        previousActive = visible;
        definition.onVisibilityChange?.(visible, frame);
      }
    }

    function updateHost(frame) {
      if (disposed) return;
      const element = definition.element();
      const visible = active(frame);
      syncHostVisibility(element, visible, frame);
      const preload = typeof definition.preload === 'function' ? definition.preload(V.environment) : definition.preload;
      if (element?.isConnected && (visible || preload)) ready().catch(() => {});
    }

    const plugin = { id: `managed-source:${definition.id}`, onRender: info => updateHost(info.frame) };
    const unregister = V.frameSource({
      id: definition.id, element: definition.element, active, ready, retry, status: () => phase,
      timeoutMs: definition.timeoutMs,
      prepareStartup() {
        const startup = typeof definition.startup === 'function' ? definition.startup(V.environment) : definition.startup;
        if (startup) return ready();
      },
      onPrepareError() { if (!disposed) phase = 'failed'; },
      captureState: () => state,
      prepare(frame, context, submittedState) {
        if (context.signal.aborted) throw aborted();
        const preparationLifetime = lifetime;
        return Promise.resolve().then(() => definition.prepare(submittedState, frame, { ...context, data: initializedData })).then(result => {
          if (!disposed && !context.signal.aborted && lifetime === preparationLifetime) phase = 'ready';
          return result;
        });
      },
      dispose() {
        if (disposed) return;
        disposed = true;
        phase = 'disposed';
        lifetime?.abort();
        removePlugin(plugin);
        if (visibility) visibility.style.visibility = previousVisibility;
        return definition.dispose?.();
      },
    });
    V.use(plugin);
    return {
      setState(next) { if (disposed) throw aborted(); state = next === undefined ? null : next; },
      ready,
      retry,
      get status() { return phase; },
      get state() { return state; },
      dispose() {
        if (!disposing) disposing = new Promise(resolve => resolve(unregister()));
        return disposing;
      },
    };
  };

  function iframeElement(definition) {
    const host = definition.element();
    const frame = host?.tagName === 'IFRAME' ? host : host?.querySelector('iframe');
    if (!frame) throw new Error('iframeSource element must contain an iframe');
    return frame;
  }

  function iframeUrl(definition, frame) {
    const value = typeof definition.src === 'function' ? definition.src() : definition.src;
    const url = new URL(value || frame.src, document.baseURI);
    if (definition.passMode !== false) {
      url.searchParams.delete('record');
      url.searchParams.delete('capture');
      url.searchParams.delete('ppt');
      if (V.environment.isRecord) url.searchParams.set('record', '1');
      else if (V.environment.pptMode) url.searchParams.set('ppt', '1');
    }
    return V._rt.embedding?.childUrl(url) || url;
  }

  function isLocalFileOrigin(origin) {
    return origin === 'null' || origin === 'file://';
  }

  function resolveIframeMessaging(definition, url) {
    const embedding = V._rt.embedding;
    embedding?.validate();
    if (embedding?.mode === 'sandbox') {
      return { isSandbox: true, targetOrigin: '*', acceptOrigin: 'null' };
    }
    if (!definition.origin && typeof location !== 'undefined'
        && location.protocol === 'file:' && url.protocol === 'file:') {
      return { isLocalFile: true, targetOrigin: '*', acceptOrigin: 'null' };
    }
    const origin = definition.origin || url.origin;
    if (!origin || origin === '*' || origin === 'null') {
      throw new TypeError('iframeSource requires an exact HTTP(S) origin');
    }
    return { isLocalFile: false, targetOrigin: origin, acceptOrigin: origin };
  }

  function sourceSession(sandbox) {
    if (globalThis.crypto?.getRandomValues) {
      return Array.from(crypto.getRandomValues(new Uint8Array(24)), byte => byte.toString(16).padStart(2, '0')).join('');
    }
    if (sandbox) throw new Error('Sandbox source connections require secure random values');
    return globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random()}`;
  }

  const warnedLegacySources = new Set();

  function warnDeprecatedLegacy(sourceId) {
    if (warnedLegacySources.has(sourceId)) return;
    warnedLegacySources.add(sourceId);
    console?.warn?.(`[html-video] iframeSource "${sourceId}" fell back to deprecated window.postMessage protocol; upgrade child frame to frame-client.js (MessagePort). Legacy fallback is scheduled for removal in v3.0.`);
  }

  // 传输状态机：pending -> port（MessagePort 专通道）或 legacy（仅 standard 模式下兼容未升级旧子页面，计划于 v3.0 移除）。
  function iframeTransport(frame, messaging, receive, disconnected, sourceId) {
    let port = null, kind = 'pending';

    function close() {
      const previous = port;
      port = null;
      if (previous) { previous.onmessage = null; previous.onmessageerror = null; previous.close(); }
    }

    return {
      start(packet) {
        close();
        kind = 'pending';
        const channel = new MessageChannel();
        const local = channel.port1;
        port = local;
        local.onmessage = event => {
          if (port !== local || kind === 'legacy') return;
          if (receive(event.data)) kind = 'port';
        };
        local.onmessageerror = () => { if (port === local) disconnected(new Error('Unreadable iframe source message')); };
        local.addEventListener('close', () => { if (port === local) disconnected(new Error('Iframe source disconnected')); });
        frame.contentWindow?.postMessage(packet, messaging.targetOrigin, [channel.port2]);
      },
      send(packet) {
        if (kind !== 'legacy') port?.postMessage(packet);
        if (kind === 'legacy' || (kind === 'pending' && !messaging.isSandbox)) {
          frame.contentWindow?.postMessage(packet, messaging.targetOrigin);
        }
      },
      receive(event) {
        if (messaging.isSandbox || kind === 'port') return;
        const originOk = messaging.isLocalFile ? isLocalFileOrigin(event.origin) : event.origin === messaging.acceptOrigin;
        if (event.source !== frame.contentWindow || !originOk) return;
        if (receive(event.data)) {
          kind = 'legacy';
          warnDeprecatedLegacy(sourceId);
          close();
        }
      },
      close,
    };
  }

  function createIframeConnection(definition, signal, reload = false) {
    const frame = iframeElement(definition);
    const url = iframeUrl(definition, frame);
    const messaging = resolveIframeMessaging(definition, url);
    const session = sourceSession(messaging.isSandbox);
    const pending = new Map();
    let sequence = 0, closed = false, completed = false, receivedHello = false, closedError;

    const transport = iframeTransport(frame, messaging, receive, dispose, definition.id);

    function packet(type, requestId, payload = {}) {
      return { protocol: PROTOCOL, sourceId: definition.id, session, type, requestId, ...payload };
    }

    function send(type, requestId, payload = {}) {
      transport.send(packet(type, requestId, payload));
    }

    function request(type, payload, requestSignal) {
      if (closed) return Promise.reject(closedError || aborted());
      if (requestSignal.aborted) return Promise.reject(aborted());
      const requestId = ++sequence;
      return new Promise((resolve, reject) => {
        const cancel = () => { pending.delete(requestId); send('cancel', requestId); reject(aborted()); };
        const cleanup = () => requestSignal.removeEventListener('abort', cancel);
        pending.set(requestId, { resolve, reject, cleanup });
        requestSignal.addEventListener('abort', cancel, { once: true });
        try { send(type, requestId, payload); }
        catch (error) { pending.delete(requestId); cleanup(); reject(error); }
      });
    }

    function receive(data) {
      if (data?.protocol !== PROTOCOL || data.sourceId !== definition.id || data.session !== session) return false;
      const entry = pending.get(data.requestId);
      if (!entry) return false;
      if (data.requestId === 0) receivedHello = true;
      pending.delete(data.requestId);
      entry.cleanup();
      if (data.type === 'error') entry.reject(new Error(data.message || 'External frame failed'));
      else if (data.type === 'ready' || data.type === 'complete') entry.resolve(data.frameId);
      else entry.reject(new Error(`Unexpected iframe response: ${data.type}`));
      return true;
    }

    function hello() {
      if (closed) return;
      if (completed) { dispose(new Error('External iframe reloaded; recreate the source')); return; }
      transport.start(packet('hello', 0, { mode: V.environment.mode, embeddingMode: V._rt.embedding?.mode || 'standard' }));
    }

    function dispose(error = aborted()) {
      if (closed) return;
      send('dispose', 0);
      closed = true;
      closedError = error;
      window.removeEventListener('message', transport.receive);
      transport.close();
      frame.removeEventListener('load', hello);
      signal.removeEventListener('abort', stop);
      for (const entry of pending.values()) { entry.cleanup(); entry.reject(error); }
      pending.clear();
    }

    const stop = () => dispose();
    window.addEventListener('message', transport.receive);
    frame.addEventListener('load', hello);
    signal.addEventListener('abort', stop, { once: true });
    const ready = new Promise((resolve, reject) => {
      pending.set(0, { resolve: value => { completed = true; resolve(value); }, reject, cleanup() {} });
    });
    if (frame.src !== url.href || reload) frame.src = url.href;
    else hello();
    return { ready, dispose, get connected() { return receivedHello; },
      prepare: (state, snapshot, context) => request('prepare', { state, frame: snapshot }, context.signal) };
  }

  V.iframeSource = function (definition) {
    let connection, element, originalDisplay = '', initialized = false, visible = false;
    function syncDisplay() {
      if (!initialized || !element || V.environment.isRecord) return;
      const display = visible ? originalDisplay : 'none';
      if (element.style.display !== display) element.style.display = display;
    }
    return V.managedSource({ ...definition,
      initialize({ signal }) {
        const reload = Boolean(connection && !connection.connected);
        connection?.dispose();
        const nextElement = iframeElement(definition);
        if (nextElement !== element) { element = nextElement; originalDisplay = element.style.display; }
        initialized = false;
        element.style.display = originalDisplay;
        connection = createIframeConnection(definition, signal, reload);
        return connection.ready.then(result => { initialized = true; syncDisplay(); return result; });
      },
      onVisibilityChange(active, frame) {
        visible = active;
        syncDisplay();
        definition.onVisibilityChange?.(active, frame);
      },
      prepare(state, frame, context) {
        return connection.prepare(state, frame, context).then(frameId => {
          if (frameId !== frame.id) throw new Error('External frame acknowledgement does not match');
        });
      },
      dispose() {
        connection?.dispose();
        connection = null;
        if (element) element.style.display = originalDisplay;
        element = null;
        return definition.dispose?.();
      },
    });
  };
})(globalThis.V = globalThis.V || {});
