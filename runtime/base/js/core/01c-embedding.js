/* Host-declared embedding policy, available before player/source initialization. */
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
    const declared = preset !== undefined;
    if (declared && (!preset || typeof preset !== 'object')) throw new TypeError('Invalid host configuration');
    if (declared) return { mode: preset.mode, hostOrigin: preset.hostOrigin };
    return { mode: parameters?.get(modeParameter), hostOrigin: parameters?.get(hostParameter) };
  }

  function readPolicy() {
    const configured = declaration();
    const mode = configured.mode ?? MODES.STANDARD;
    if (!Object.values(MODES).includes(mode)) throw new TypeError('Unknown player embedding mode');
    const host = configured.hostOrigin;
    const hostOrigin = host == null ? null : exactOrigin(host, mode === MODES.SANDBOX);
    if (mode === MODES.SANDBOX && hostOrigin === null) throw new TypeError('Sandbox mode requires a declared host origin');
    return { mode, hostOrigin };
  }

  const policy = readPolicy();

  function validate() {
    if (policy.mode === MODES.SANDBOX && root.origin !== 'null') {
      throw new DOMException('Sandbox mode requires an opaque document origin', 'SecurityError');
    }
    const http = root.location && ['https:', 'http:'].includes(root.location.protocol);
    if (policy.mode === MODES.STANDARD && http && root.origin === 'null') {
      throw new DOMException('Opaque documents require explicit sandbox mode', 'SecurityError');
    }
  }

  function childUrl(url) {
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
