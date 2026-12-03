/* 课程端的宿主协议。只通过已经校验来源的父窗口建立专用 MessagePort。 */
(function (V) {
  if (typeof window === 'undefined' || !window.parent || window.parent === window) return;
  const protocol = 'html-video-player-v1';
  const protocolVersion = 1;
  let current = null, parentOrigin = null, generation = 0;
  const embedding = V._rt.embedding;

  function allowed(origin) {
    if (origin === 'null') return false;
    return origin === location.origin || (Array.isArray(V.config.hostOrigins) && V.config.hostOrigins.includes(origin));
  }

  function allowedSandboxOrigin(origin) {
    // 服务端注入的 __htmlVideoHostConfig 可信；未配置白名单的普通隔离页放行。
    // 若通过 URL 声明沙箱模式且页面显式设置了 V.config.hostOrigins，仍校验该白名单，防止跳过 CSP 时被第三方伪造参数接管。
    if (embedding.source === 'config' || !Array.isArray(V.config.hostOrigins)) return true;
    return V.config.hostOrigins.includes(origin);
  }

  function errorData(error) {
    return { name: error?.name || 'Error', message: String(error?.message || error) };
  }

  function serve(player, port) {
    const commands = Object.create(null), stops = [], dirty = new Set();
    const snapshots = {}, methods = {};
    let closed = false, timer = 0, gesture = null;

    function flush() {
      clearTimeout(timer);
      timer = 0;
      if (closed || !dirty.size) return;
      const changes = {};
      for (const name of dirty) changes[name] = player[name].getSnapshot();
      dirty.clear();
      port.postMessage({ type: 'state', changes });
    }

    function queue(name) {
      dirty.add(name);
      // 远端进度显示以约 30Hz 为上限；命令结果和低频状态（含换语言）立即提交同批快照。
      if (name !== 'timeline') queueMicrotask(flush);
      else if (!timer) timer = setTimeout(flush, 1000 / 30);
    }

    function close() {
      if (closed) return;
      closed = true;
      clearTimeout(timer);
      stops.forEach(stop => stop());
      if (gesture !== null) player.timeline.endScrub(undefined, gesture);
      document.body.removeAttribute('data-video-host-fullscreen');
      port.close();
    }

    function execute(group, method, args) {
      const operation = commands[group]?.get(method);
      if (!operation) throw new RangeError('Unknown player command');
      if (group !== 'timeline') return operation(...args);
      if (method === 'beginScrub') { gesture = operation(args[0]); return gesture; }
      if (method === 'previewScrub') return operation(args[0], gesture);
      if (method === 'endScrub') { operation(args[0], gesture); gesture = null; return; }
      return operation(...args);
    }

    async function receive({ data }) {
      if (data?.type === 'disconnect') return close();
      if (data?.type === 'host-display') {
        document.body.toggleAttribute('data-video-host-fullscreen', data.active === true);
        return;
      }
      if (data?.type !== 'call' || !Array.isArray(data.args)) return;
      const { id, group, method, args } = data;
      try {
        const value = await execute(group, method, args);
        if (closed) return;
        flush();
        port.postMessage({ type: 'result', id, value });
      } catch (error) {
        if (closed) return;
        // 失败和取消也可能改变任务状态；调用方收到结果时应已能读到最终快照。
        flush();
        port.postMessage({ type: 'result', id, error: errorData(error) });
      }
    }

    for (const [name, group] of Object.entries(player)) {
      if (typeof group?.getSnapshot !== 'function') continue;
      commands[name] = new Map(Object.entries(group).filter(([key]) => key !== 'getSnapshot' && key !== 'subscribe'));
      methods[name] = [...commands[name].keys()];
      snapshots[name] = group.getSnapshot();
      stops.push(group.subscribe(() => queue(name)));
    }
    port.onmessage = receive;
    port.onmessageerror = close;
    port.addEventListener('close', close);
    port.postMessage({
      type: 'ready',
      mode: embedding.mode,
      protocolVersion,
      engineVersion: typeof V.VERSION === 'string' ? V.VERSION : null,
      methods,
      snapshots,
    });
    return { close, port };
  }

  function validateHandshake(event) {
    embedding.validate();
    const mode = event.data.mode ?? 'standard';
    if (mode !== embedding.mode) throw new DOMException('Host embedding mode does not match startup policy', 'SecurityError');
    if (mode === 'sandbox') {
      if (event.origin !== embedding.hostOrigin) throw new DOMException('Host origin does not match startup policy', 'SecurityError');
    } else if (event.origin === 'null') {
      throw new DOMException('Opaque hosts require explicit sandbox mode', 'SecurityError');
    }
    return mode;
  }

  async function accept(event) {
    const port = event.ports[0];
    if (event.source !== window.parent || event.data?.protocol !== protocol || !port) return;
    let attempt;
    try {
      const mode = validateHandshake(event);
      attempt = ++generation;
      // 策略在首帧就绪前已校验；等 V.whenPlayerReady() 后再结合内容侧可选的 V.config.hostOrigins 白名单复核。
      const player = await V.whenPlayerReady();
      if (attempt !== generation) { port.close(); return; }
      const originAllowed = mode === 'sandbox' ? allowedSandboxOrigin(event.origin) : allowed(event.origin);
      if (!originAllowed) throw new DOMException('Host origin is not allowed', 'SecurityError');
      if (current) {
        current.port.postMessage({ type: 'closed' });
        current.close();
      }
      parentOrigin = event.origin;
      current = serve(player, port);
    } catch (error) {
      if (attempt === undefined || attempt === generation) port.postMessage({ type: 'error', error: errorData(error) });
      port.close();
    }
  }

  window.addEventListener('message', accept);
  window.addEventListener('pageshow', event => {
    if (event.persisted && parentOrigin) window.parent.postMessage({ protocol, type: 'available', mode: embedding.mode }, parentOrigin === 'null' ? '*' : parentOrigin);
  });
  window.addEventListener('pagehide', () => {
    generation++;
    if (!current) return;
    current.port.postMessage({ type: 'closed' });
    current.close();
    current = null;
  });
})(globalThis.V = globalThis.V || {});
