/* 宿主显式声明的嵌入策略，默认关闭沙箱并保持 standard，在播放器与受管子画面初始化前就绪。 */
(function (root) {
  const V = root.V = root.V || {};
  const runtime = V._rt = V._rt || {};
  const MODES = Object.freeze({ STANDARD: 'standard', SANDBOX: 'sandbox' });
  const modeParameter = 'html-video-mode';
  const hostParameter = 'html-video-host-origin';

  function exactOrigin(value, opaqueAllowed) {
    if (opaqueAllowed && value === 'null') return value;
    if (typeof value !== 'string') throw new TypeError('An exact host origin is required');
    const url = new URL(value);
    if (!['https:', 'http:'].includes(url.protocol) || url.origin !== value) {
      throw new TypeError('An exact HTTP(S) host origin is required');
    }
    return value;
  }

  function declaration() {
    const preset = root.__htmlVideoHostConfig;
    const hash = root.location?.hash || '';
    const parameters = typeof URLSearchParams === 'undefined' ? null : new URLSearchParams(hash.slice(1));
    if (preset !== undefined) {
      if (!preset || typeof preset !== 'object') throw new TypeError('Invalid host configuration');
      return { source: 'config', mode: preset.mode, hostOrigin: preset.hostOrigin };
    }
    const mode = parameters?.get(modeParameter);
    const hostOrigin = parameters?.get(hostParameter);
    const hasParam = mode !== null || hostOrigin !== null;
    return { source: hasParam ? 'url' : 'default', mode, hostOrigin };
  }

  function readPolicy() {
    const configured = declaration();
    const mode = configured.mode ?? MODES.STANDARD;
    if (!Object.values(MODES).includes(mode)) throw new TypeError('Unknown player embedding mode');
    const host = configured.hostOrigin;
    const hostOrigin = host == null ? null : exactOrigin(host, mode === MODES.SANDBOX);
    if (mode === MODES.SANDBOX && hostOrigin === null) throw new TypeError('Sandbox mode requires a declared host origin');
    return { source: configured.source, mode, hostOrigin, error: null };
  }

  // 解析异常延后到 validate() 阶段抛出，避免 URL 带脏 fragment 时直接打断 engine.js 全局初始化。
  function loadPolicy() {
    try {
      return readPolicy();
    } catch (error) {
      return { source: 'invalid', mode: null, hostOrigin: null, error };
    }
  }

  const policy = loadPolicy();

  function validate() {
    if (policy.error) throw policy.error;
    if (policy.mode === MODES.SANDBOX && root.origin !== 'null') {
      throw new DOMException('Sandbox mode requires an opaque document origin', 'SecurityError');
    }
    const http = root.location && ['https:', 'http:'].includes(root.location.protocol);
    if (policy.mode === MODES.STANDARD && http && root.origin === 'null') {
      throw new DOMException('Opaque documents require explicit sandbox mode', 'SecurityError');
    }
  }

  function childUrl(url) {
    if (policy.error) throw policy.error;
    if (policy.mode !== MODES.SANDBOX) return url;
    validate();
    const parameters = new URLSearchParams(url.hash.slice(1));
    parameters.set(modeParameter, MODES.SANDBOX);
    parameters.set(hostParameter, 'null');
    url.hash = parameters.toString();
    return url;
  }

  runtime.embedding = Object.freeze({ ...policy, modes: MODES, validate, childUrl });
})(globalThis);
