import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { parse } from 'acorn';
import { resolveBaseFile } from './paths.mjs';
import { getSceneCacheSnapshot } from './sandbox.mjs';
import { resolveLangMediaPaths } from './media-config.mjs';
function hashFilesInDir(h, dir, extFilter, recursive = false, relDir = '') {
  if (!fs.existsSync(dir)) return;
  for (const name of fs.readdirSync(dir).sort()) {
    const fp = path.join(dir, name);
    const rel = relDir ? `${relDir}/${name}` : name;
    const st = fs.statSync(fp);
    if (st.isDirectory() && recursive) {
      hashFilesInDir(h, fp, extFilter, true, rel);
    } else if (st.isFile() && (!extFilter || extFilter(name))) {
      hashFileEntry(h, rel, fp, st.size);
    }
  }
}

function isGeneratedMediaOrSub(name) {
  return /^(soundtrack|bgm|subtitles)(\.[a-z0-9_-]+)?\.(m4a|mp3|wav|ogg|vtt|srt)$/i.test(name);
}

function hashFileContent(h, fp, size) {
  if (size <= 2 * 1024 * 1024) { h.update(fs.readFileSync(fp)); return; }
  const buf = Buffer.allocUnsafe(1024 * 1024);
  const fd = fs.openSync(fp, 'r');
  try {
    // 逐块读取完整内容，避免大素材中部的改动误命中缓存。
    let count;
    while ((count = fs.readSync(fd, buf, 0, buf.length, null)) > 0) {
      h.update(buf.subarray(0, count));
    }
  } finally {
    fs.closeSync(fd);
  }
}

function hashFileEntry(h, name, fp, size = fs.statSync(fp).size) {
  h.update(JSON.stringify({ name, size }));
  hashFileContent(h, fp, size);
}

function isRenderOutput(fp, outputPath) {
  return Boolean(outputPath) && path.relative(fp, outputPath) === '';
}

function hashVisualAssetsDir(h, dir, outputPath = '', relDir = '') {
  if (!fs.existsSync(dir)) return;
  for (const name of fs.readdirSync(dir).sort()) {
    if (name.startsWith('.')) continue;
    const fp = path.join(dir, name);
    if (isRenderOutput(fp, outputPath)) continue;
    const rel = relDir ? `${relDir}/${name}` : name;
    const st = fs.statSync(fp);
    if (st.isDirectory()) {
      if (name !== 'voice') hashVisualAssetsDir(h, fp, outputPath, rel);
    } else if (st.isFile() && !isGeneratedMediaOrSub(name)) {
      hashFileEntry(h, rel, fp, st.size);
    }
  }
}

function shouldHashExtraFile(name, rel, sceneRelSet) {
  if (isGeneratedMediaOrSub(name)) return false;
  if (/^timings(\.[a-z0-9_-]+)?\.js$/i.test(name)) return false;
  return !sceneRelSet.has(rel);
}

function hashExtraVideoFiles(h, videoDir, sceneRelSet, relDir = '', outputPath = '') {
  const dir = relDir ? path.join(videoDir, relDir) : videoDir;
  if (!fs.existsSync(dir)) return;
  for (const name of fs.readdirSync(dir).sort()) {
    if (name.startsWith('.')) continue;
    const rel = relDir ? `${relDir}/${name}` : name;
    const fp = path.join(dir, name);
    if (isRenderOutput(fp, outputPath)) continue;
    const st = fs.statSync(fp);
    if (st.isDirectory()) {
      if (name === 'node_modules' || (!relDir && (name === 'assets' || name === 'locales'))) continue;
      hashExtraVideoFiles(h, videoDir, sceneRelSet, rel, outputPath);
    } else if (st.isFile() && shouldHashExtraFile(name, rel, sceneRelSet)) {
      hashFileEntry(h, 'video-files/' + rel, fp, st.size);
    }
  }
}

function entryScripts(videoDir) {
  const entry = path.join(videoDir, 'index.html');
  const files = new Set();
  let customInline = false;
  if (!fs.existsSync(entry)) return { files, customInline };
  const html = fs.readFileSync(entry, 'utf8');
  for (const [, attrs, body] of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) {
    const src = attrs.match(/\bsrc\s*=\s*["']([^"'?#]+)/i)?.[1];
    if (!src) {
      if (body.trim() && !/^\s*V\.boot\(\s*\)\s*;?\s*$/.test(body)) customInline = true;
      continue;
    }
    if (/^(?:[a-z]+:|\/\/)/i.test(src)) continue;
    const file = src.startsWith('/') ? path.resolve(path.dirname(videoDir), '.' + src) : path.resolve(videoDir, src);
    files.add(path.relative(videoDir, file).split(path.sep).join('/'));
  }
  return { files, customInline };
}

// 网络资源和外部画面源可能在同一地址返回新内容，入口中独立引入的公共脚本也要检查。
export function sceneCacheRisk(videoDir, scenes, cfg = {}) {
  const files = new Set(['index.html', 'style.css', 'video.config.js', ...entryScripts(videoDir).files,
    ...(cfg.sceneScripts || []), ...scenes.map(sc => sc._sourceScript).filter(Boolean)]);
  for (const rel of files) {
    if (rel.startsWith('../base/')) continue;
    const file = path.join(videoDir, rel);
    if (!fs.statSync(file, { throwIfNoEntry: false })?.isFile()) continue;
    if (/https?:\/\/|\/\/[a-z0-9.-]+\.[a-z]{2,}|\b(?:fetch|XMLHttpRequest|WebSocket|frameSource|managedSource|iframeSource)\s*\(/i.test(fs.readFileSync(file, 'utf8'))) {
      return 'external resource in ' + rel;
    }
  }
  return '';
}

function memberPath(node) {
  if (node.type === 'Identifier') return node.name;
  if (node.type !== 'MemberExpression' || node.computed) return '';
  return `${memberPath(node.object)}.${node.property.name}`;
}

function isSceneRegistration(node) {
  if (node.type !== 'CallExpression' || node.arguments.length !== 1) return false;
  if (node.arguments[0].type !== 'ObjectExpression') return false;
  const callee = memberPath(node.callee);
  return callee === 'V.scene' || callee === 'V.scenes.push';
}

function localEnergy(args, index, locals) {
  // 能量接口可显式指定另一幕的包络，只有本幕的常量索引是局部输入。
  const [scene, si, time] = args;
  return args.length === 3 && scene.type === 'ThisExpression' && si.value === index && localSceneValue(time, index, locals);
}

// 按幕复用只接受能确认局部的定义。外层变量、公共函数、别名或动态访问都可能间接读取其他幕，
// 遇到未知依赖时用整课摘要，仍可复用未改动的整课。不要靠匹配回调源码中的 V.scenes 判断独立性。
function localSceneValue(node, index, locals = new Set()) {
  if (!node || typeof node.type !== 'string') return true;
  if (node.type === 'Identifier') return locals.has(node.name);
  if (node.type === 'CallExpression' && memberPath(node.callee) === 'V.getSceneEnergy') {
    return localEnergy(node.arguments, index, locals);
  }
  if (node.type === 'MemberExpression') return !node.computed && localSceneValue(node.object, index, locals);
  if (node.type === 'Property') return !node.computed && localSceneValue(node.value, index, locals);
  if (node.params) {
    if (node.params.some(p => p.type !== 'Identifier')) return false;
    locals = new Set([...locals, ...node.params.map(p => p.name)]);
  }
  const local = child => localSceneValue(child, index, locals);
  return Object.values(node).every(child => Array.isArray(child) ? child.every(local) : local(child));
}

function localStatement(statement, index) {
  if (statement.type === 'EmptyStatement') return true;
  const call = statement.expression;
  if (call?.type !== 'CallExpression') return false;
  if (!isSceneRegistration(call) && memberPath(call.callee) !== 'V.layer') return false;
  return call.arguments.every(arg => localSceneValue(arg, index));
}

function splitSceneSource(code, indices = []) {
  let body;
  try { body = parse(code, { ecmaVersion: 'latest' }).body; }
  catch { return { shared: code, calls: [] }; }
  let shared = '', last = 0, local = true;
  const calls = [];
  for (const statement of body) {
    local &&= localStatement(statement, indices[calls.length] ?? -1);
    if (statement.type !== 'ExpressionStatement' || !isSceneRegistration(statement.expression)) continue;
    const { start, end } = statement.expression;
    shared += code.slice(last, start);
    calls.push(code.slice(start, end));
    last = end;
  }
  return { shared: shared + code.slice(last), calls, local };
}

export function stripSceneCalls(code) {
  return splitSceneSource(code).shared;
}

function staticConfig(videoDir) {
  const file = path.join(videoDir, 'video.config.js');
  if (!fs.existsSync(file)) return true;
  try {
    return parse(fs.readFileSync(file, 'utf8'), { ecmaVersion:'latest' }).body.every(({ expression }) =>
      expression?.type === 'AssignmentExpression' && /^V\.config(?:\.|$)/.test(memberPath(expression.left))
      && localSceneValue(expression.right, -1));
  } catch { return false; }
}

function loadSceneCacheSources(videoDir, scenes, cfg) {
  const groups = new Map(), modules = new Map(), definitions = new WeakMap();
  const indices = new Map(scenes.map((sc, i) => [sc, i]));
  let scope = 'scene';
  for (const scene of scenes) {
    if (!scene._sourceScript) { scope = 'course (dynamic registration)'; continue; }
    if (!groups.has(scene._sourceScript)) groups.set(scene._sourceScript, []);
    groups.get(scene._sourceScript).push(scene);
  }
  for (const [rel, group] of groups) {
    const code = fs.readFileSync(path.join(videoDir, rel), 'utf8');
    const parts = splitSceneSource(code, group.map(sc => indices.get(sc)));
    if (!parts.local || parts.calls.length !== group.length) scope = 'course (shared or dynamic inputs in ' + rel + ')';
    // 只有能够逐个对应的顶层对象定义才按幕处理，工厂和动态注册保留完整源码。
    if (parts.calls.length !== group.length) { modules.set(rel, code); continue; }
    modules.set(rel, parts.shared);
    group.forEach((scene, i) => definitions.set(scene, parts.calls[i]));
  }
  return { modules, definitions, ...classifyEntry(videoDir, cfg, modules, scope) };
}

function classifyEntry(videoDir, cfg, modules, scope) {
  const { files, customInline } = entryScripts(videoDir);
  const sceneFiles = new Set([...modules.keys()].map(rel => path.resolve(videoDir, rel)));
  for (const rel of cfg.sceneScripts || []) files.add(rel);
  const extraScripts = [...files].filter(rel => !sceneFiles.has(path.resolve(videoDir, rel)));
  const shared = extraScripts.find(rel => rel !== 'video.config.js' && !rel.startsWith('../base/'));
  // 公共插件可在 onRender 中读取任意幕，即使各幕的回调都是局部纯函数。
  if (scope === 'scene' && (shared || customInline || !staticConfig(videoDir))) {
    scope = 'course (shared script: ' + (shared || (customInline ? 'index.html' : 'video.config.js')) + ')';
  }
  return { scope, extraScripts };
}

function hashEntryScripts(h, videoDir, sourceInfo) {
  for (const src of sourceInfo.extraScripts) {
    const file = path.resolve(videoDir, src);
    h.update(JSON.stringify({ entryScript: src, exists: fs.existsSync(file) }));
    if (fs.existsSync(file) && fs.statSync(file).isFile()) hashFileEntry(h, src, file);
  }
}

function cssImportPaths(css) {
  // Skip quoted strings and comments so text containing "@import" is not treated as a dependency.
  const comment = /\/\*[\s\S]*?\*\//.source;
  const escape = /\\(?:[0-9a-f]{1,6}(?:\r\n|[ \t\r\n\f])?|\r\n|[\s\S])/.source;
  const quoted = String.raw`"(?:${escape}|[^"\\])*"|'(?:${escape}|[^'\\])*'`;
  const unquoted = String.raw`(?:${escape}|[^)\s"'\\])+`;
  const imports = new RegExp(
    String.raw`${comment}|${quoted}|@import\b(?:\s|${comment})*(?:(${quoted})|url\(\s*(${quoted}|${unquoted})\s*\))`, 'gi');
  const paths = [];
  for (const [, direct, url] of css.matchAll(imports)) {
    const value = (direct ?? url)?.replace(/^(["'])([\s\S]*)\1$/, '$2');
    if (!value) continue;
    paths.push(value.replace(/\\(?:([0-9a-f]{1,6})(?:\r\n|[ \t\r\n\f])?|(\r\n|[\s\S]))/gi, (_, hex, escaped) => {
      if (!hex) return /^[\r\n\f]/.test(escaped) ? '' : escaped;
      const code = parseInt(hex, 16);
      return code && code <= 0x10ffff ? String.fromCodePoint(code) : '\ufffd';
    }));
  }
  return paths;
}

function localStylesheet(href, referrer, videosDir) {
  let url, pathname;
  try {
    url = new URL(href, referrer);
    pathname = decodeURIComponent(url.pathname);
  } catch { return null; }
  if (url.origin !== referrer.origin || pathname.includes('\0')) return null;
  const file = path.resolve(videosDir, '.' + pathname);
  const relative = path.relative(videosDir, file);
  if (!relative || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) return null;
  const basePrefix = 'base' + path.sep;
  return { url, file: relative.startsWith(basePrefix) ? resolveBaseFile(relative.slice(basePrefix.length), videosDir) : file };
}

function hashStylesheet(h, href, referrer, videosDir, seen) {
  const resolved = localStylesheet(href, referrer, videosDir);
  if (!resolved || seen.has(resolved.url.pathname)) return;
  const { url, file } = resolved;
  seen.add(url.pathname);
  const css = fs.statSync(file, { throwIfNoEntry: false })?.isFile() ? fs.readFileSync(file) : null;
  h.update(JSON.stringify({ stylesheet: url.pathname, size: css?.length ?? null }));
  if (!css) return;
  h.update(css);
  for (const imported of cssImportPaths(css.toString('utf8'))) hashStylesheet(h, imported, url, videosDir, seen);
}

function hashEntryStyles(h, videoDir) {
  const entry = path.join(videoDir, 'index.html');
  if (!fs.existsSync(entry)) return;
  const html = fs.readFileSync(entry, 'utf8');
  const referrer = new URL('/' + encodeURIComponent(path.basename(videoDir)) + '/', 'http://video.local');
  const videosDir = path.dirname(videoDir);
  const seen = new Set();
  const hashStyle = href => hashStylesheet(h, href, referrer, videosDir, seen);
  for (const [tag, inline] of html.matchAll(/<!--[\s\S]*?-->|<style\b[^>]*>([\s\S]*?)<\/style\s*>|<link\b[^>]*>/gi)) {
    if (inline !== undefined) {
      for (const imported of cssImportPaths(inline)) hashStyle(imported);
    } else if (/^<link/i.test(tag)) {
      const rel = tag.match(/\brel\s*=\s*["']([^"']+)["']/i)?.[1] || '';
      const href = tag.match(/\bhref\s*=\s*["']([^"']+)["']/i)?.[1];
      if (/\bstylesheet\b/i.test(rel) && href) hashStyle(href);
    }
  }
}

function computeSharedVideoDigest(videoDir, W, H, fps, lang, sourceInfo, outputPath, renderSpec = {}) {
  const h = crypto.createHash('sha256');
  const videosDir = path.dirname(videoDir);
  // 渲染规则改变后，旧缓存片段也需要重新生成。
  const { scale = 1, outW = W, outH = H, encoder = 'libx264', quality = 18, preset = 'medium' } = renderSpec;
  h.update(JSON.stringify({ v: '6.0', layout: renderSpec.layout, W, H, outW, outH, scale, fps, lang, encoder, quality, preset }));
  for (const rel of ['css/base.css', 'js/engine.js', 'js/gl.js', 'js/frame-client.js']) {
    const fp = resolveBaseFile(rel, videosDir);
    if (fs.existsSync(fp)) hashFileEntry(h, 'base/' + rel, fp);
  }
  const topFiles = ['index.html', 'video.config.js', ...(lang ? [`locales/${lang}.js`] : [])];
  for (const rel of topFiles) {
    const fp = path.join(videoDir, rel);
    if (fs.existsSync(fp)) hashFileEntry(h, 'video/' + rel, fp);
  }
  for (const rel of [...sourceInfo.modules.keys()].sort()) {
    h.update(JSON.stringify({ sharedSceneModule: rel, source: sourceInfo.modules.get(rel) }));
  }
  hashEntryScripts(h, videoDir, sourceInfo);
  hashEntryStyles(h, videoDir);
  hashFilesInDir(h, path.join(videosDir, 'themes'), n => n.endsWith('.css') || n.endsWith('.js'), true, 'themes');
  hashExtraVideoFiles(h, videoDir, new Set(sourceInfo.modules.keys()), '', outputPath);
  hashVisualAssetsDir(h, path.join(videosDir, 'assets'), outputPath, 'shared-assets');
  hashVisualAssetsDir(h, path.join(videoDir, 'assets'), outputPath, 'video-assets');
  return h.digest('hex');
}

function serializeSubSpec(spec) {
  return typeof spec === 'function' ? spec.toString() : JSON.stringify(spec || null);
}

function serializeSceneCode(V, sc) {
  if (!sc) return '';
  const parts = {
    authored: getSceneCacheSnapshot(sc),
    id: sc.id, title: sc.title, cls: sc.cls,
    transition: sc.transition, transitionDur: sc.transitionDur,
    subtitles: serializeSubSpec(sc.subLayout || sc.subtitles),
    checkpoints: serializeSubSpec(sc.checkpoints),
    build: sc.build && sc.build.toString(),
    update: sc.update && sc.update.toString(),
    gl: sc.gl && sc.gl.toString(),
    layers: [],
  };
  for (const layer of (V.layers || [])) {
    const fn = sc[layer.prop || layer.id];
    parts.layers.push([layer.prop || layer.id, typeof fn === 'function' ? fn.toString() : JSON.stringify(fn)]);
  }
  return JSON.stringify(parts);
}

function nextCutSignature(scenes, si) {
  const next = si + 1 < scenes.length ? scenes[si + 1] : null;
  if (!next) return '';
  return JSON.stringify({ transition: next.transition || '', duration: next.transitionDur });
}

function serializePrevLayerState(V, scenes, si, sourceInfo, startSec) {
  const prev = si > 0 ? scenes[si - 1] : null;
  if (!prev || !Array.isArray(V.layers) || !V.layers.length) return '';
  const elapsed = Math.max(0, startSec - scenes[si].start);
  if (!V.layers.some(layer => (layer.blendDur ?? 0.45) > elapsed)) return '';
  return JSON.stringify({
    scene: serializeSceneCode(V, prev),
    source: sourceInfo.definitions.get(prev),
    timing: getSceneTimingInputs(V, prev, si - 1),
  });
}

function getSceneTimingInputs(V, scene, index) {
  if (!scene) return null;
  const voice = (V.getActiveVoice ? V.getActiveVoice() : V.voice) || {};
  return {
    duration: scene.duration,
    cues: scene.cues,
    subCues: scene.subCues,
    words: voice.words ? voice.words[index] : null,
    envelope: voice.envelopes ? voice.envelopes[index] : null,
  };
}

function computeSceneSegmentDigest(V, sharedHash, sourceInfo, scenes, si, f0, f1, fps, cpSig) {
  const sc = scenes[si];
  const prevSc = si > 0 && f0 / fps < sc.start ? scenes[si - 1] : null;
  const h = crypto.createHash('sha256');
  h.update(sharedHash);
  h.update(JSON.stringify({
    scene: serializeSceneCode(V, sc),
    previous: serializeSceneCode(V, prevSc),
    source: sourceInfo.definitions.get(sc),
    previousSource: sourceInfo.definitions.get(prevSc),
    previousLayers: serializePrevLayerState(V, scenes, si, sourceInfo, f0 / fps),
    nextCut: nextCutSignature(scenes, si),
    checkpoints: cpSig,
  }));
  h.update(JSON.stringify({
    frames: f1 - f0,
    phase: Math.round((f0 / fps - sc.start) * 10000),
    dur: sc.duration,
    timing: getSceneTimingInputs(V, sc, si),
    previousTiming: getSceneTimingInputs(V, prevSc, si - 1),
  }));
  return h.digest('hex').slice(0, 16);
}

function computeHudSignature(V, cfg, scenes) {
  const hudEnabled = Boolean(cfg && (cfg.ui?.hud !== undefined ? cfg.ui.hud : cfg.hud));
  if (!hudEnabled) return '';
  const durNorm = Math.max(0.001, V.duration || 1);
  return `${Math.round(durNorm * 1000)}:${scenes.slice(1).map(s => Math.round((s.start / durNorm) * 10000)).join(',')}`;
}

function layoutDigest(V, cfg, videoDir, scenes, sourceInfo, lang) {
  const hash = crypto.createHash('sha256');
  // 章节、HUD 和 GL 关键帧均为全局输入。逐幕重复序列化整课关键帧会让长课的计算量按幕数平方增长。
  hash.update(JSON.stringify([V.duration, V.getActiveLang?.(), V.getBaseLang?.(), V.chapters,
    V.glKeys, computeHudSignature(V, cfg, scenes)]));
  const shared = sourceInfo.scope !== 'scene';
  if (shared) {
    // 公共函数也能读取配音脚本中的自定义字段。独立幕仍只取自身及转场所需的时序。
    const { timingsRel } = resolveLangMediaPaths(cfg, lang);
    const timing = path.join(videoDir, timingsRel);
    if (fs.existsSync(timing)) hashFileEntry(hash, timingsRel, timing);
  }
  for (const [i, sc] of scenes.entries()) {
    hash.update(JSON.stringify([sc.id, sc.title, sc.start, sc.duration]));
    if (shared) hash.update(JSON.stringify([sourceInfo.definitions.get(sc), serializeSceneCode(V, sc), getSceneTimingInputs(V, sc, i)]));
  }
  return hash.digest('hex');
}

export function buildCachedSceneSegments(V, cfg, videoId, videoDir, totalFrames, W, H, fps, lang, outputPath = '', renderSpec = {}) {
  const scenes = V.scenes || [];
  const sourceInfo = loadSceneCacheSources(videoDir, scenes, cfg || {});
  const layout = layoutDigest(V, cfg, videoDir, scenes, sourceInfo, lang);
  const sharedHash = computeSharedVideoDigest(videoDir, W, H, fps, lang, sourceInfo, outputPath, { ...renderSpec, layout });
  // 检查点有序累积，避免每一幕重复序列化整个前缀。
  const checkpoints = crypto.createHash('sha256');
  const cacheDir = path.join(path.dirname(videoDir), '..', '.runtime/render-cache', videoId);
  fs.mkdirSync(cacheDir, { recursive: true });

  const bounds = scenes.map((sc, i) => (i === 0 ? 0 : Math.min(totalFrames, Math.round(sc.start * fps))));
  bounds.push(totalFrames);

  const segments = [];
  for (let si = 0; si < scenes.length; si++) {
    const f0 = bounds[si];
    const f1 = Math.max(f0, bounds[si + 1]);
    checkpoints.update(JSON.stringify([scenes[si].start, serializeSubSpec(scenes[si].checkpoints)]));
    if (f1 <= f0) continue;
    const cpSig = checkpoints.copy().digest('hex');
    const digest = computeSceneSegmentDigest(V, sharedHash, sourceInfo, scenes, si, f0, f1, fps, cpSig);
    const cachePath = path.join(cacheDir, `s${String(si).padStart(2, '0')}-${digest}.mp4`);
    segments.push({ idx: si, f0, f1, partPath: cachePath, cached: fs.existsSync(cachePath), cacheScope: sourceInfo.scope });
  }
  return segments;
}
