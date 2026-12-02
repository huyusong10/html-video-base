/* 可独立载入 iframe 的帧协议客户端；不依赖播放器或具体渲染器。 */
function installFrameClient(root, embedding) {
  const PROTOCOL = 'html-video-source-v1';

  function aborted() { return new DOMException('Frame operation cancelled', 'AbortError'); }
  function nowMs() { return typeof root.performance?.now === 'function' ? root.performance.now() : Date.now(); }

  function yieldToMain(signal) {
    if (signal?.aborted) return Promise.reject(aborted());
    let wait;
    if (typeof root.scheduler?.yield === 'function') wait = root.scheduler.yield();
    else if (typeof root.MessageChannel === 'function') {
      // 优先使用 MessageChannel 避开 setTimeout(0) 的 4ms 嵌套钳制，提升动画帧间利用效率。
      wait = new Promise(resolve => {
        const ch = new root.MessageChannel();
        ch.port1.onmessage = () => { ch.port1.close(); resolve(); };
        ch.port2.postMessage(0);
      });
    } else {
      wait = new Promise(resolve => setTimeout(resolve, 0));
    }
    return Promise.resolve(wait).then(() => {
      if (signal?.aborted) throw aborted();
    });
  }

  function createWorkHelpers(signal, mode) {
    const isRecord = mode === 'record';
    return {
      yield: () => (isRecord ? (signal?.aborted ? Promise.reject(aborted()) : Promise.resolve()) : yieldToMain(signal)),
      async runSteps(items, step, opts = {}) {
        const list = Array.from(items || []);
        const budgetMs = Number.isFinite(opts.budgetMs) && opts.budgetMs > 0 ? opts.budgetMs : 10;
        let sliceStart = nowMs();
        for (let i = 0; i < list.length; i++) {
          if (signal?.aborted) throw aborted();
          await step(list[i], i, list);
          if (signal?.aborted) throw aborted();
          if (!isRecord && i < list.length - 1 && nowMs() - sliceStart >= budgetMs) {
            await yieldToMain(signal);
            sliceStart = nowMs();
          }
        }
      },
    };
  }

  function createProgressReporter(reply, isCurrent, target, initLifetime) {
    let lastSentAt = -Infinity, lastText = '';
    return function reportProgress(ratio, label) {
      if (!isCurrent(target) || initLifetime.signal.aborted) return;
      if (typeof ratio !== 'number' || !Number.isFinite(ratio)) return;
      const progress = Math.max(0, Math.min(1, ratio));
      const text = label == null ? '' : String(label).slice(0, 120);
      const ts = nowMs();
      // 约 60ms 节流降低跨帧消息频次，首报、完成态与阶段文案变化时立即放行。
      if (lastSentAt >= 0 && progress < 1 && text === lastText && ts - lastSentAt < 60) return;
      lastSentAt = ts;
      lastText = text;
      reply(target, 0, 'progress', text ? { progress, label: text } : { progress });
    };
  }

  function parentOrigin(options) {
    if (options.origin) return options.origin;
    if (document.referrer) return new URL(document.referrer).origin;
    return location.origin;
  }

  function isLocalFileOrigin(origin) {
    return origin === 'null' || origin === 'file://';
  }

  function resolveClientMessaging(options) {
    embedding.validate();
    if (embedding.mode === 'sandbox') {
      return { isSandbox: true, origin: embedding.hostOrigin, replyOrigin: '*' };
    }
    if (!options.origin && typeof location !== 'undefined' && location.protocol === 'file:') {
      return { isLocalFile: true, origin: 'null', replyOrigin: '*' };
    }
    const origin = parentOrigin(options);
    if (!origin || origin === '*' || origin === 'null') {
      throw new TypeError('Frame client requires an exact parent origin');
    }
    return { isLocalFile: false, origin, replyOrigin: origin };
  }

  root.VFrameClient = {
    connect(options) {
      if (typeof options?.prepare !== 'function') throw new TypeError('Frame client requires prepare(state,frame,context)');
      const messaging = resolveClientMessaging(options);
      let connection = null, initialization = null, lifetime = null, current = null;
      let ready = false, frameId = null, disposed = false;
      let cleanup = Promise.resolve();

      function reply(target, requestId, type, payload = {}) {
        const message = { protocol: PROTOCOL, type, requestId,
          sourceId: target.sourceId, session: target.session, ...payload };
        if (target.port) target.port.postMessage(message);
        else target.window.postMessage(message, target.origin);
      }

      function sameConnection(data) {
        return connection && data && connection.sourceId === data.sourceId && connection.session === data.session;
      }

      function cancelCurrent(requestId) {
        if (current && (requestId === undefined || current.id === requestId)) current.abort.abort();
      }

      function release() {
        if (!connection) return cleanup;
        const previous = connection;
        connection = null;
        if (previous.port) {
          previous.port.onmessage = null;
          previous.port.onmessageerror = null;
          previous.port.close();
        }
        ready = false;
        cancelCurrent();
        lifetime?.abort();
        cleanup = cleanup.catch(() => {}).then(() => options.dispose?.());
        cleanup.catch(error => console.error(error));
        return cleanup;
      }

      function initialize(data, event) {
        const port = event.ports?.[0];
        if (!sameConnection(data) || connection.port !== port) {
          const previousCleanup = release();
          lifetime = new AbortController();
          ready = false;
          connection = {
            sourceId: data.sourceId,
            session: data.session,
            window: event.source,
            origin: messaging.replyOrigin,
            port,
          };
          if (port) {
            const target = connection;
            port.onmessage = event => {
              if (target === connection) receiveCommand(event.data);
            };
            const disconnected = () => { if (target === connection) release().catch(error => console.error(error)); };
            port.onmessageerror = disconnected;
            port.addEventListener('close', disconnected);
          }
          const initLifetime = lifetime;
          const workHelpers = createWorkHelpers(initLifetime.signal, data.mode);
          const reportProgress = createProgressReporter(reply, t => t === connection, connection, initLifetime);
          initialization = previousCleanup.then(() => {
            if (initLifetime.signal.aborted) throw aborted();
            return options.initialize?.({ signal: initLifetime.signal, mode: data.mode, ...workHelpers, reportProgress });
          });
        }
        const target = connection;
        const initLifetime = lifetime;
        initialization.then(() => {
          if (target !== connection || initLifetime.signal.aborted) return;
          ready = true;
          reply(target, 0, 'ready');
        }, error => {
          if (target === connection && error?.name !== 'AbortError') reply(target, 0, 'error', { message: error?.message ?? String(error) });
        });
      }

      async function prepare(data) {
        cancelCurrent();
        const target = connection;
        const request = { id: data.requestId, abort: new AbortController() };
        current = request;
        try {
          await initialization;
          if (request.abort.signal.aborted) throw aborted();
          const frameMode = data.frame.isRecord ? 'record' : data.frame.pptMode ? 'ppt' : 'interactive';
          const workHelpers = createWorkHelpers(request.abort.signal, frameMode);
          await options.prepare(data.state, data.frame, { signal: request.abort.signal, mode: frameMode, ...workHelpers });
          if (request.abort.signal.aborted || target !== connection) throw aborted();
          frameId = data.frame.id;
          reply(target, data.requestId, 'complete', { frameId });
        } catch (error) {
          if (error?.name !== 'AbortError' && target === connection && !request.abort.signal.aborted) {
            reply(target, data.requestId, 'error', { message: error?.message ?? String(error) });
          }
        } finally { if (current === request) current = null; }
      }

      function receiveCommand(data) {
        if (!sameConnection(data) || data.protocol !== PROTOCOL) return;
        if (data.type === 'prepare') prepare(data);
        else if (data.type === 'cancel') cancelCurrent(data.requestId);
        else if (data.type === 'dispose') release();
      }

      function receiveHello(data, event) {
        const mode = data.embeddingMode ?? 'standard';
        if (mode !== embedding.mode) return;
        if (messaging.isSandbox && !event.ports?.[0]) return;
        initialize(data, event);
      }

      function receive(event) {
        const data = event.data;
        const originOk = messaging.isLocalFile ? isLocalFileOrigin(event.origin) : event.origin === messaging.origin;
        if (disposed || event.source !== root.parent || !originOk) return;
        if (data?.protocol !== PROTOCOL || typeof data.session !== 'string' || !data.sourceId) return;
        if (data.type === 'hello') return receiveHello(data, event);
        if (!connection?.port) receiveCommand(data);
      }

      root.addEventListener('message', receive);
      return {
        get ready() { return ready; },
        get frameId() { return frameId; },
        dispose() {
          if (disposed) return cleanup;
          disposed = true;
          root.removeEventListener('message', receive);
          return release();
        },
      };
    },
  };
}
