import { mediaPath } from './build-files.mjs';
// 无头 Node VM 沙箱：零浏览器依赖加载课程脚本、计算时间轴与探测语义断锚
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { RUNTIME_BASE_DIR } from './env-probe.mjs';
import { assertSinglePathComponent, resolveLangMediaPaths } from './media-config.mjs';

const sceneCacheSnapshots = new WeakMap();

function encodeSceneCacheValue(value, seen) {
  const type = typeof value;
  if (value === null || type === 'string' || type === 'boolean') return [type, value];
  if (type === 'number') return [type, Object.is(value, -0) ? '-0' : String(value)];
  if (type === 'undefined') return [type];
  if (type === 'function') return [type, Function.prototype.toString.call(value)];
  if (type !== 'object') throw new Error('Scene definition requires source hashing');
  return encodeSceneCacheObject(value, seen);
}

function encodeSceneCacheObject(value, seen) {
  if (seen.has(value) || Object.getOwnPropertySymbols(value).length) {
    throw new Error('Scene definition requires source hashing');
  }
  const proto = Object.getPrototypeOf(value);
  if (!Array.isArray(value) && proto && (Object.getPrototypeOf(proto) !== null || proto.constructor?.name !== 'Object')) {
    throw new Error('Scene definition has a custom prototype');
  }
  seen.add(value);
  const entries = Object.getOwnPropertyNames(value).map(name => {
    const descriptor = Object.getOwnPropertyDescriptor(value, name);
    if (!Object.hasOwn(descriptor, 'value')) throw new Error('Scene definition has an accessor');
    return [name, encodeSceneCacheValue(descriptor.value, seen)];
  });
  seen.delete(value);
  return [Array.isArray(value) ? 'array' : 'object', entries];
}

function rememberSceneCacheDefinitions(scenes) {
  for (const scene of scenes) {
    if (!scene || typeof scene !== 'object') continue;
    try { sceneCacheSnapshots.set(scene, JSON.stringify(encodeSceneCacheValue(scene, new Set()))); }
    catch { sceneCacheSnapshots.set(scene, null); }
  }
}

export function getSceneCacheSnapshot(scene) {
  return sceneCacheSnapshots.get(scene) ?? null;
}

function createMockStyle() {
  return new Proxy({ cssText: '' }, {
    get(target, prop) {
      if (prop === 'setProperty') return (k, v) => { target[k] = v; };
      if (prop === 'removeProperty') return k => { delete target[k]; };
      return prop in target ? target[prop] : '';
    },
    set(target, prop, val) { target[prop] = val; return true; },
  });
}

function createMockClassList(classes) {
  return {
    add: (...cs) => cs.forEach(c => c && classes.add(c)),
    remove: (...cs) => cs.forEach(c => classes.delete(c)),
    toggle: (c, force) => {
      const on = force === undefined ? !classes.has(c) : Boolean(force);
      if (on) classes.add(c); else classes.delete(c);
      return on;
    },
    contains: c => classes.has(c),
  };
}

export function createMockElement(tag = 'div') {
  const attrs = new Map(), classes = new Set(), children = [];
  return {
    nodeType: 1,
    tagName: String(tag).toUpperCase(),
    className: '',
    textContent: '',
    innerHTML: '',
    dataset: {},
    isConnected: true,
    style: createMockStyle(),
    classList: createMockClassList(classes),
    setAttribute(k, v) { attrs.set(k, String(v)); if (k === 'class') this.className = String(v); },
    getAttribute: k => (attrs.has(k) ? attrs.get(k) : null),
    removeAttribute: k => attrs.delete(k),
    append(...nodes) {
      for (const n of nodes) {
        if (n != null && n !== false) children.push(typeof n === 'object' ? n : { nodeType: 3, textContent: String(n) });
      }
    },
    appendChild(n) { if (n) children.push(n); return n; },
    insertBefore(n) { if (n) children.push(n); return n; },
    replaceChildren(...nodes) { children.length = 0; this.append(...nodes); },
    remove() {},
    addEventListener() {},
    removeEventListener() {},
    querySelector: () => createMockElement('el'),
    querySelectorAll: () => [],
    getBoundingClientRect: () => ({ left: 0, top: 0, right: 1920, bottom: 1080, width: 1920, height: 1080 }),
    getTotalLength: () => 1000,
    get children() { return children; },
    get childNodes() { return children; },
    get firstChild() { return children[0] || createMockElement('el'); },
    get lastChild() { return children[children.length - 1] || createMockElement('el'); },
  };
}

function createSandboxContext(ignoreBaked, lang) {
  const stageMock = createMockElement('div');
  const mockDoc = {
    documentElement: createMockElement('html'),
    head: createMockElement('head'),
    body: createMockElement('body'),
    createElement: tag => createMockElement(tag),
    createElementNS: (_ns, tag) => createMockElement(tag),
    createTextNode: s => ({ nodeType: 3, textContent: String(s) }),
    getElementById: id => (id === 'stage' ? stageMock : createMockElement('div')),
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener() {},
  };
  const sandbox = {
    window: {},
    diagnostics: [],
    console,
    document: mockDoc,
    V: {
      scenes: [],
      layers: [],
      config: {},
      __ignoreBakedLayout: ignoreBaked,
      __activeLang: lang || '',
      c: new Proxy({}, { get: (t, p) => (p in t ? t[p] : () => createMockElement('div')) }),
    },
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  return sandbox;
}

function loadPreConfigHtmlScripts(videoDir, sandbox) {
  const indexHtmlPath = path.join(videoDir, 'index.html');
  if (!fs.existsSync(indexHtmlPath)) return;
  const htmlTxt = fs.readFileSync(indexHtmlPath, 'utf8');
  const lang = htmlTxt.match(/<html\b[^>]*\blang=["']([^"']+)/i)?.[1];
  if (lang) sandbox.document.documentElement.setAttribute('lang', lang);
  for (const m of htmlTxt.matchAll(/<script\b[^>]*\bsrc=["']([^"']+)["'][^>]*>/gi)) {
    const src = m[1];
    if (src.includes('video.config.js')) break;
    if (src.includes('base/js/engine.js') || src.includes('base/js/gl.js')) continue;
    const prePath = path.resolve(videoDir, src);
    if (fs.existsSync(prePath)) {
      try { vm.runInContext(fs.readFileSync(prePath, 'utf8'), sandbox, { filename: src }); } catch (e) { sandbox.diagnostics.push({ script: src, error: e.message }); }
    }
  }
}

function loadLocaleScriptIfPresent(videoDir, sandbox, lang) {
  if (!lang) return;
  const locPath = path.join(videoDir, 'locales', `${lang}.js`);
  if (fs.existsSync(locPath)) {
    vm.runInContext(fs.readFileSync(locPath, 'utf8'), sandbox, { filename: `locales/${lang}.js` });
  }
}

function resolveSceneScriptList(videoDir, cfg) {
  if (Array.isArray(cfg && cfg.sceneScripts) && cfg.sceneScripts.length) return cfg.sceneScripts;
  const entry = path.join(videoDir, 'index.html');
  if (fs.existsSync(entry) && fs.existsSync(path.join(videoDir, 'video.config.js'))) {
    const html = fs.readFileSync(entry, 'utf8').split(/<script\b[^>]*src=["'](?:\.\/)?video\.config\.js[^>]*>/i)[1] || '';
    const scripts = [...html.matchAll(/<script\b[^>]*src=["']([^"'?#]+)/gi)].map(m => m[1]);
    const linked = scripts.filter(rel => /^(?:\.\/)?(?:js\/.*|scenes?)\.js$/i.test(rel));
    if (linked.length) return linked;
  }
  const jsDir = path.join(videoDir, 'js');
  if (!fs.existsSync(jsDir)) return [];
  return fs.readdirSync(jsDir).filter(f => f.endsWith('.js')).sort().map(f => `js/${f}`);
}

export function getSandboxCfg(V) {
  if (!V) return {};
  if (typeof V.getCfg === 'function') return V.getCfg();
  return Object.assign({}, V.themeDefaults || {}, V.config || {});
}

function loadOptionalTimings(sandbox, timingsPath, timingsRel, videoId, requireTimings) {
  if (!fs.existsSync(timingsPath)) {
    if (requireTimings) throw new Error(`[${videoId}] Missing timings file: ${timingsPath}`);
    return false;
  }
  try {
    vm.runInContext(fs.readFileSync(timingsPath, 'utf8'), sandbox, { filename: timingsRel });
    return true;
  } catch (err) {
    if (requireTimings) throw err;
    sandbox.diagnostics.push({ script: timingsRel, error: err.message });
    return false;
  }
}

function resolveEngineFile(videosDir) {
  const localOverride = path.join(videosDir, 'base', 'js/engine.js');
  return fs.existsSync(localOverride) ? localOverride : path.join(RUNTIME_BASE_DIR, 'js/engine.js');
}

export function loadVideoSandbox(root, videoId, { ignoreBaked = false, requireTimings = false, lang = '' } = {}) {
  assertSinglePathComponent(videoId, 'video id');
  if (lang) assertSinglePathComponent(lang, 'language code');
  const videosDir = path.join(root, 'videos');
  const videoDir = path.join(videosDir, videoId);
  if (!fs.existsSync(videoDir)) throw new Error(`Video directory not found: ${videoDir}`);

  const sandbox = createSandboxContext(ignoreBaked, lang);
  vm.runInContext(fs.readFileSync(resolveEngineFile(videosDir), 'utf8'), sandbox, { filename: 'base/js/engine.js' });
  loadPreConfigHtmlScripts(videoDir, sandbox);

  const configPath = path.join(videoDir, 'video.config.js');
  if (fs.existsSync(configPath)) {
    vm.runInContext(fs.readFileSync(configPath, 'utf8'), sandbox, { filename: `videos/${videoId}/video.config.js` });
  }
  loadLocaleScriptIfPresent(videoDir, sandbox, lang);

  const effCfg = getSandboxCfg(sandbox.V);
  const { timingsRel, audioRel, bgmRel } = resolveLangMediaPaths(effCfg, lang);
  const timingsPath = mediaPath(path.join(videoDir, timingsRel));
  const loadedTimings = loadOptionalTimings(sandbox, timingsPath, timingsRel, videoId, requireTimings);
  if (!loadedTimings && sandbox.V.voice && sandbox.V.isVoiceLocaleMatch && !sandbox.V.isVoiceLocaleMatch(sandbox.V.voice)) {
    sandbox.V.voice = null;
  }

  const scripts = resolveSceneScriptList(videoDir, effCfg);
  checkScriptOrder(videoDir, scripts, sandbox.diagnostics);
  for (const rel of scripts) {
    const full = path.join(videoDir, rel);
    const before = sandbox.V.scenes.length;
    vm.runInContext(fs.readFileSync(full, 'utf8'), sandbox, { filename: `videos/${videoId}/${rel}` });
    for (let i = before; i < sandbox.V.scenes.length; i++) {
      if (sandbox.V.scenes[i]) sandbox.V.scenes[i]._sourceScript = rel;
    }
  }

  // 排布和素材探测会修改分镜；缓存先记录用户编写的属性与回调。
  rememberSceneCacheDefinitions(sandbox.V.scenes);
  sandbox.V.layout();
  return { sandbox, videoDir, timingsPath, timingsRel, audioRel, bgmRel };
}

function checkScriptOrder(videoDir, scripts, diagnostics) {
  const entry = path.join(videoDir, 'index.html');
  if (!fs.existsSync(entry)) return;
  const tags = fs.readFileSync(entry, 'utf8').matchAll(/<script\b[^>]*\bsrc=["']([^"'?#]+)/gi);
  const linked = [...tags].map(m => m[1].replace(/^\.\//, '')).filter(src => scripts.includes(src));
  if (linked.length && JSON.stringify(linked) !== JSON.stringify(scripts)) {
    diagnostics.push({ script: entry, declared: [...scripts], linked, error: 'Static scripts differ from sceneScripts' });
  }
}

function safeCall(diagnostics, si, thisArg, name, ...args) {
  const fn = thisArg[name];
  if (typeof fn !== 'function') return;
  try { fn.apply(thisArg, args); } catch (error) {
    diagnostics.push({ script: thisArg._sourceScript, scene: si, callback: name, error: error.message });
  }
}

function collectDryVideoClips(V, si, sceneStart, videoClipsOut) {
  if (!videoClipsOut || !V._videoClips) return;
  for (const clip of V._videoClips) {
    if (clip._vclip) videoClipsOut.push({ sceneIndex: si, sceneStart, ...clip._vclip });
  }
}

function dryRunSingleScene(V, sc, si, videoClipsOut, diagnostics) {
  const call = safeCall.bind(null, diagnostics, si, sc);
  V._currentSceneIdx = si;
  const ctx = V.makeCtx ? V.makeCtx(sc, si) : { cue: () => 0, end: () => sc.duration, at: () => 0, dur: sc.duration, holdStart: () => 0.3 };
  sc.root = createMockElement('div');
  sc.ctx = ctx;
  if (V._videoClips) V._videoClips.clear();
  call('build', sc.root, ctx);
  call('sfx', ctx);
  call('checkpoints', ctx);
  call('gl', ctx);
  for (const frac of [0, 0.5, 1]) call('update', (sc.duration || 1) * frac, ctx);
  for (const layer of (V.layers || [])) call(layer.prop || layer.id, ctx, sc, si);
  collectDryVideoClips(V, si, sc.start, videoClipsOut);
}

export function probeSceneAnchors(sandbox, videoClipsOut = null) {
  const V = sandbox.V;
  V.__anchorErrors = [];
  V.__anchorErrorKeys = new Set();
  for (let si = 0; si < V.scenes.length; si++) {
    dryRunSingleScene(V, V.scenes[si], si, videoClipsOut, sandbox.diagnostics);
  }
  return V.__anchorErrors.map(e => `S${e.scene} (${e.title || 'untitled'}) L${e.lineIdx}: ${e.reason}`);
}
