// 独立静态站点打包器（Static Bundler）：将虚拟 /base/* 运行时与业务视频物化为免 node_modules 的纯静态目录
// 用法：html-video bundle [video-id ... | --all] [--single] [--out dist]
import { lockCourses } from './lib/build-files.mjs';
import { checkDelivery, BUILD_RECORD, fileDigest } from './lib/build-record.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { readPageWithPptxDownload } from './lib/pptx-assets.mjs';
import { readVersionedAssets, versionBundleAssets, writeVersionedCacheHeaders } from './lib/versioned-assets.mjs';
import {
  OFFLINE_MANIFEST_FILE,
  OFFLINE_MANIFEST_MIME,
  collectOfflineEntries,
  writeOfflineManifest,
  injectOfflineManifestLink,
  injectOfflineUnzipGuard,
} from './lib/offline-manifest.mjs';
import {
  ROOT, PKG_ROOT, VIDEOS_DIR, RUNTIME_BASE_DIR, TEMPLATES_DIR,
  listVideoIds, isMainModule,
} from './lib/paths.mjs';
import { parseCliFlags } from './lib/cli-args.mjs';

export const PACKAGE_METADATA_FILE = 'html-video-package.json';
export const RUNTIME_METADATA_FILE = 'runtime-meta.json';

export {
  OFFLINE_MANIFEST_FILE,
  OFFLINE_MANIFEST_MIME,
  collectOfflineEntries,
  writeOfflineManifest,
  injectOfflineManifestLink,
  injectOfflineUnzipGuard,
};

function readBasePackageVersion() {
  return JSON.parse(fs.readFileSync(path.join(PKG_ROOT, 'package.json'), 'utf8')).version;
}

function listCustomBaseOverrides(videosDir) {
  const customDir = path.join(videosDir, 'base');
  if (!fs.existsSync(customDir)) return [];
  return [...collectRelFiles(customDir)].sort();
}

function runtimeIdentity(base, version, overrides = []) {
  const files = ['js/engine.js', 'js/frame-client.js', 'js/gl.js', 'css/base.css'];
  const hashes = Object.fromEntries(files.map(rel => [rel, fileDigest(path.join(base, rel))]));
  // 只识别组装器生成的版本声明。任意覆盖代码的真实版本仍以运行时握手为准。
  const source = fs.readFileSync(path.join(base, 'js/engine.js'), 'utf8');
  const declared = source.match(/Object\.defineProperty\(V, 'VERSION', \{ value: "([^"]+)"/)?.[1] || null;
  if (declared !== version) console.warn('Engine version differs: package ' + version + ', declared ' + (declared || 'unknown'));
  return { declaredEngineVersion: declared, sha256: hashes, requiredOverrides: overrides };
}

function checkPackageFiles(dir, courseDirs, offline) {
  for (const course of courseDirs) {
    for (const rel of readVersionedAssets(course)) {
      const full = path.join(course, rel);
      if (!rel.includes('.sha256-' + fileDigest(full).slice(0, 24))) throw new Error('Invalid versioned resource: ' + rel);
    }
  }
  if (!offline) return;
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, OFFLINE_MANIFEST_FILE), 'utf8'));
  if (JSON.stringify(manifest.files) !== JSON.stringify(collectOfflineEntries(dir))) {
    throw new Error('Offline manifest does not match final package');
  }
}

function writePackageMetadata(outDir, meta) {
  const payload = {
    schemaVersion: 1,
    layout: meta.layout,
    runtime: meta.runtimeIncluded ? runtimeIdentity(path.join(outDir, 'base'), meta.engineVersion)
      : { expectedEngineVersion: meta.engineVersion, requiredOverrides: meta.requiredOverrides },
    basePath: 'base/',
    engineVersion: meta.engineVersion,
    protocol: 'html-video-player-v1',
    protocolVersion: 1,
    runtimeIncluded: meta.runtimeIncluded,
    customBaseOverrides: meta.customBaseOverrides,
    includesThree: meta.includesThree,
    videos: meta.videos,
  };
  fs.writeFileSync(path.join(outDir, PACKAGE_METADATA_FILE), JSON.stringify(payload, null, 2) + '\n', 'utf8');
}

function validateBundleFlags(flags) {
  const { outDir, single, offlinePack, includeThree, noRuntime, runtimeOnly, noThree } = flags;
  if (runtimeOnly && (noRuntime || offlinePack || single)) {
    throw new Error('Cannot combine --runtime-only with --no-runtime, --offline-pack, or --single');
  }
  if (!includeThree && noThree && !runtimeOnly) {
    throw new Error('--no-three is only valid together with --runtime-only');
  }
  return { outDir, single, offlinePack, includeThree, noRuntime, runtimeOnly, noThree };
}

function parseBundleArgs(rawArgv) {
  const { values, positionals } = parseCliFlags(rawArgv, {
    out: { type: 'string' },
    single: { type: 'boolean' },
    all: { type: 'boolean' },
    'offline-pack': { type: 'boolean' },
    'include-three': { type: 'boolean' },
    'no-runtime': { type: 'boolean' },
    'runtime-only': { type: 'boolean' },
    'no-three': { type: 'boolean' },
  });
  const flags = validateBundleFlags({
    outDir: values.out ? path.resolve(values.out) : '',
    single: Boolean(values.single),
    offlinePack: Boolean(values['offline-pack']),
    includeThree: Boolean(values['include-three']),
    noRuntime: Boolean(values['no-runtime']),
    runtimeOnly: Boolean(values['runtime-only']),
    noThree: Boolean(values['no-three']),
  });
  const targets = flags.runtimeOnly ? [] : (positionals.length ? positionals : listVideoIds());
  const defaultOut = flags.runtimeOnly
    ? path.join(ROOT, 'dist', 'runtime')
    : (flags.single && targets[0] ? path.join(ROOT, 'dist', targets[0]) : path.join(ROOT, 'dist'));
  return { ...flags, targets, outDir: flags.outDir || defaultOut };
}

function copyIfExists(src, dst) {
  if (!fs.existsSync(src)) return;
  fs.cpSync(src, dst, { recursive: true, force: true });
}

const THREE_REF_RE = /(?:base\/js\/gl\.js|base\/vendor\/three|three\.custom\.min\.js)/i;
const SCAN_THREE_EXTS = new Set(['.html', '.js', '.mjs']);

function dirReferencesBuiltinThree(dir) {
  if (!fs.existsSync(dir)) return false;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (dirReferencesBuiltinThree(full)) return true;
    } else if (entry.isFile() && SCAN_THREE_EXTS.has(path.extname(entry.name).toLowerCase())) {
      if (THREE_REF_RE.test(fs.readFileSync(full, 'utf8'))) return true;
    }
  }
  return false;
}

function needsBuiltinThree(scanDirs, includeThree) {
  return Boolean(includeThree) || scanDirs.some(dirReferencesBuiltinThree);
}

function shouldSkipRuntimeRel(rel, includeThree) {
  // core/*.js 已拼装为 engine.js，src/* 已拼装为 frame-client.js；index.mjs 与 player-host.mjs 不在静态页面中加载。
  if (rel === 'js/core' || rel.startsWith('js/core/')) return true;
  if (rel === 'js/src' || rel.startsWith('js/src/')) return true;
  if (rel === 'js/index.mjs' || rel === 'js/player-host.mjs') return true;
  if (!includeThree && (rel === 'js/gl.js' || rel === 'vendor/three' || rel.startsWith('vendor/three/'))) return true;
  return false;
}

function copyRuntimeBase(srcBase, dstBase, { includeThree = false } = {}) {
  if (!fs.existsSync(srcBase)) return;
  fs.cpSync(srcBase, dstBase, {
    recursive: true,
    force: true,
    filter: src => {
      const rel = path.relative(srcBase, src).replace(/\\/g, '/');
      return !rel || !shouldSkipRuntimeRel(rel, includeThree);
    },
  });
}

function rewriteTextRefs(filePath, replacements) {
  if (!fs.existsSync(filePath)) return;
  const code = fs.readFileSync(filePath, 'utf8');
  let next = code;
  for (const [pattern, to] of replacements) {
    next = pattern instanceof RegExp ? next.replace(pattern, to) : next.replaceAll(pattern, to);
  }
  if (next !== code) fs.writeFileSync(filePath, next, 'utf8');
}

function rewriteDirFiles(dirPath, exts, replacements, recursive = false) {
  if (!fs.existsSync(dirPath)) return;
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory() && recursive) rewriteDirFiles(full, exts, replacements, true);
    else if (entry.isFile() && exts.some(ext => entry.name.endsWith(ext))) rewriteTextRefs(full, replacements);
  }
}

function collectRelFiles(dir, prefix = '', out = new Set()) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) collectRelFiles(full, rel, out);
    else if (entry.isFile()) out.add(rel);
  }
  return out;
}

function isolateCollidingSharedAssets(sharedDir, localDir, targetOut) {
  const sharedFiles = collectRelFiles(sharedDir);
  const localFiles = collectRelFiles(localDir);
  const collisions = [];
  for (const rel of sharedFiles) {
    if (!localFiles.has(rel)) continue;
    collisions.push(rel);
    const dst = path.join(targetOut, 'shared-assets', rel);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(path.join(sharedDir, rel), dst);
  }
  return collisions.sort((a, b) => b.length - a.length);
}

function buildCollisionRules(collisions, prefixFrom, prefixTo) {
  return collisions.map(rel => {
    const esc = rel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return [new RegExp(`${prefixFrom}assets/${esc}(?![\\w.-])`, 'g'), `${prefixTo}shared-assets/${rel}`];
  });
}

const BUNDLED_SYS_DIRS = new Set(['base', 'shared-assets', 'themes']);

function normCmpPath(p) {
  const absolute = path.resolve(p);
  let existing = absolute;
  const suffix = [];
  // 输出目录可能尚未创建；先解析已有父目录，识别 junction / symlink。
  while (!fs.existsSync(existing)) {
    const parent = path.dirname(existing);
    if (parent === existing) break;
    suffix.unshift(path.basename(existing));
    existing = parent;
  }
  const r = fs.existsSync(existing) ? path.join(fs.realpathSync(existing), ...suffix) : absolute;
  return process.platform === 'win32' ? r.toLowerCase() : r;
}

function isSameOrParent(parentPath, childPath) {
  const rel = path.relative(normCmpPath(parentPath), normCmpPath(childPath));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function assertSafeBundleOutDir(outDir, projectRoot = ROOT) {
  const resolved = path.resolve(outDir);
  if (path.parse(resolved).root === resolved) {
    throw new Error(`Refusing to bundle into filesystem root: ${resolved}`);
  }
  if (fs.existsSync(resolved) && !fs.statSync(resolved).isDirectory()) {
    throw new Error(`Bundle output is not a directory: ${resolved}`);
  }
  const videosDir = path.join(projectRoot, 'videos');
  for (const guarded of [projectRoot, PKG_ROOT, videosDir]) {
    if (isSameOrParent(resolved, guarded)) {
      throw new Error(`Refusing to bundle into project/package directory or ancestor: ${resolved}`);
    }
  }
  const protectedDirs = [
    videosDir, path.join(PKG_ROOT, 'runtime'), TEMPLATES_DIR,
    path.join(PKG_ROOT, 'tools'), path.join(PKG_ROOT, 'bin'), path.join(PKG_ROOT, 'skills'),
    path.join(projectRoot, '.git'), path.join(PKG_ROOT, '.git'),
  ];
  for (const srcDir of protectedDirs) {
    if (isSameOrParent(srcDir, resolved) || isSameOrParent(resolved, srcDir)) {
      throw new Error(`Refusing to bundle into or over a protected directory: ${resolved}`);
    }
  }
}

function resolveVideoSource(videoId, videosDir) {
  if (typeof videoId !== 'string' || !videoId) throw new Error('Invalid video id: expected a directory name');
  const srcVideo = path.resolve(videosDir, videoId);
  if (normCmpPath(path.dirname(srcVideo)) !== normCmpPath(videosDir) || path.basename(srcVideo) !== videoId) {
    throw new Error(`Invalid video id: ${videoId}`);
  }
  if (!fs.existsSync(srcVideo) || !fs.statSync(srcVideo).isDirectory()) {
    throw new Error(`Video directory not found: ${srcVideo}`);
  }
  return srcVideo;
}

function buildDepthRules(depth, collisions, includeDocLevel) {
  const escHops = '(?<!\\.\\.\\/)' + '\\.\\.\\/'.repeat(depth + 1);
  const toPrefix = depth === 0 ? './' : '../'.repeat(depth);
  const depthRelRule = [new RegExp(`${escHops}(base|assets|themes)\\/`, 'g'), `${toPrefix}$1/`];
  const colRules = buildCollisionRules(collisions, escHops, toPrefix);
  if (!includeDocLevel || depth === 0) return [...colRules, depthRelRule];
  const docColRules = buildCollisionRules(collisions, '(?<!\\.\\.\\/)\\.\\.\\/', './');
  const docRelRule = [/(?<!\.\.\/)\.\.\/(base|assets|themes)\//g, './$1/'];
  return [...colRules, ...docColRules, docRelRule, depthRelRule];
}

function rewriteEntryFile(entryName, full, jsRules, docRules) {
  if (entryName.endsWith('.js') || entryName.endsWith('.mjs')) rewriteTextRefs(full, jsRules);
  else if (entryName.endsWith('.html') || entryName.endsWith('.css')) rewriteTextRefs(full, docRules);
}

function walkRewriteVideoDirs(sourceDir, outDir, depth, { collisions, versioned }, relative = '') {
  const inAssets = relative === 'assets' || relative.startsWith('assets/');
  const docRules = buildDepthRules(depth, collisions, false);
  const jsRules = buildDepthRules(depth, collisions, true);
  // Walk the course's source tree so files copied from the shared assets alone stay unchanged.
  for (const entry of fs.readdirSync(sourceDir, { withFileTypes: true })) {
    const out = path.join(outDir, entry.name);
    const rel = relative ? relative + '/' + entry.name : entry.name;
    if (entry.isDirectory()) {
      if (depth === 0 && BUNDLED_SYS_DIRS.has(entry.name)) continue;
      walkRewriteVideoDirs(path.join(sourceDir, entry.name), out, depth + 1, { collisions, versioned }, rel);
    } else if (entry.isFile()) {
      const scriptRules = inAssets && !versioned.has(rel) ? docRules : jsRules;
      rewriteEntryFile(entry.name, out, scriptRules, docRules);
    }
  }
}

function rewriteBundledRefs(srcVideo, targetOut, collisions, versioned) {
  walkRewriteVideoDirs(srcVideo, targetOut, 0, { collisions, versioned: new Set(versioned) });
  const docColRules = buildCollisionRules(collisions, '(?<!\\.\\.\\/)\\.\\.\\/', './');
  const docRelRule = [/(?<!\.\.\/)\.\.\/(base|assets|themes)\//g, './$1/'];
  const themeCssColRules = buildCollisionRules(collisions, '(?<=\\.\\.\\/)', '');
  rewriteDirFiles(path.join(targetOut, 'themes'), ['.js', '.mjs'], [...docColRules, docRelRule], true);
  rewriteDirFiles(path.join(targetOut, 'themes'), ['.css'], themeCssColRules, true);
}

function addPptxDownloadMetadata(courseDir) {
  const html = readPageWithPptxDownload(courseDir);
  if (html !== null) fs.writeFileSync(path.join(courseDir, 'index.html'), html, 'utf8');
}

// The callback builds synchronously so that every post-processing step finishes before publication.
export function withBundleOutput(outDir, build, projectRoot = ROOT) {
  const target = path.resolve(outDir);
  assertSafeBundleOutDir(target, projectRoot);
  const parent = path.dirname(target);
  fs.mkdirSync(parent, { recursive: true });
  const staging = fs.mkdtempSync(path.join(parent, '.html-video-bundle-'));
  const next = path.join(staging, 'next'), previous = path.join(staging, 'previous');
  let keepBackup = false;
  try {
    fs.mkdirSync(next);
    build(next);
    const hadOutput = Boolean(fs.lstatSync(target, { throwIfNoEntry: false }));
    if (hadOutput) fs.renameSync(target, previous);
    try {
      fs.renameSync(next, target);
    } catch (error) {
      if (hadOutput) {
        try { fs.renameSync(previous, target); }
        catch (restoreError) {
          keepBackup = true;
          throw new AggregateError([error, restoreError], `Cannot replace bundle. Previous output is at ${previous}`);
        }
      }
      throw error;
    }
  } finally {
    if (!keepBackup) {
      try { fs.rmSync(staging, { recursive: true, force: true, maxRetries: 2 }); }
      catch (error) { console.warn(`Could not remove temporary bundle directory "${staging}": ${error.message}`); }
    }
  }
}

export function bundleSingleVideo(videoId, outDir, projectRoot = ROOT, options = {}) {
  const videosDir = path.join(projectRoot, 'videos');
  const srcVideo = resolveVideoSource(videoId, videosDir);
  return deliver(projectRoot, [videoId], [srcVideo], () => bundleCourse(videoId, outDir, projectRoot, options, videosDir, srcVideo));
}

const skipBuildRecord = file => path.basename(file) !== BUILD_RECORD;

function deliver(root, ids, sources, write) {
  const release = lockCourses(sources);
  try {
    for (const id of ids) checkDelivery(root, id);
    return write();
  } finally { release(); }
}

function bundleCourse(videoId, outDir, projectRoot, options, videosDir, srcVideo) {
  const targetOut = outDir || path.join(projectRoot, 'dist', videoId);
  const includeRuntime = options.includeRuntime !== false;
  if (!includeRuntime && options.offlinePack) {
    throw new Error('Cannot combine --offline-pack with --no-runtime: offline packs must include runtime assets');
  }
  const versioned = readVersionedAssets(srcVideo);
  const includeThree = needsBuiltinThree(
    [srcVideo, path.join(videosDir, 'themes'), path.join(videosDir, 'assets')],
    options.includeThree
  );
  const customBaseOverrides = includeRuntime ? listCustomBaseOverrides(videosDir) : [];
  withBundleOutput(targetOut, staging => {
    const sharedAssetsDir = path.join(videosDir, 'assets');
    if (includeRuntime) {
      copyRuntimeBase(RUNTIME_BASE_DIR, path.join(staging, 'base'), { includeThree });
      copyIfExists(path.join(videosDir, 'base'), path.join(staging, 'base'));
    }
    copyIfExists(sharedAssetsDir, path.join(staging, 'assets'));
    copyIfExists(path.join(videosDir, 'themes'), path.join(staging, 'themes'));
    const collisions = isolateCollidingSharedAssets(sharedAssetsDir, path.join(srcVideo, 'assets'), staging);
    fs.cpSync(srcVideo, staging, { recursive: true, force: true, filter: skipBuildRecord });

    rewriteBundledRefs(srcVideo, staging, collisions, versioned);
    addPptxDownloadMetadata(staging);
    writeVersionedCacheHeaders(staging, versionBundleAssets(staging, versioned));
    writePackageMetadata(staging, {
      layout: 'single',
      engineVersion: readBasePackageVersion(),
      runtimeIncluded: includeRuntime,
      customBaseOverrides,
      requiredOverrides: listCustomBaseOverrides(videosDir),
      includesThree: includeThree,
      videos: [videoId],
    });
    if (options.offlinePack) {
      injectOfflineManifestLink(path.join(staging, 'index.html'), './offline-manifest.json');
      injectOfflineUnzipGuard(path.join(staging, 'index.html'), { checkGlobal: 'V' });
      writeOfflineManifest(staging, {
        rootName: options.rootName || `${videoId}-offline`,
        filename: options.filename || `${videoId}-offline.zip`,
        label: options.label || '',
      });
    }
    checkPackageFiles(staging, [staging], options.offlinePack);
  }, projectRoot);
  console.log(`✅ Bundled single video '${videoId}' -> ${targetOut}`);
  return targetOut;
}

function buildStaticSite(outDir, targets, sources, versioned, includeThree, videosDir = VIDEOS_DIR, includeRuntime = true) {
  if (includeRuntime) {
    copyRuntimeBase(RUNTIME_BASE_DIR, path.join(outDir, 'base'), { includeThree });
    copyIfExists(path.join(videosDir, 'base'), path.join(outDir, 'base'));
  }
  copyIfExists(path.join(videosDir, 'assets'), path.join(outDir, 'assets'));
  copyIfExists(path.join(videosDir, 'themes'), path.join(outDir, 'themes'));

  const versionedPaths = [];
  for (let i = 0; i < targets.length; i++) {
    const courseDir = path.join(outDir, targets[i]);
    fs.cpSync(sources[i], courseDir, { recursive: true, force: true, filter: skipBuildRecord });
    addPptxDownloadMetadata(courseDir);
    versionedPaths.push(...versionBundleAssets(courseDir, versioned[i]).map(rel => `${targets[i]}/${rel}`));
  }

  for (const entry of fs.readdirSync(videosDir, { withFileTypes: true })) {
    if (entry.isFile()) copyIfExists(path.join(videosDir, entry.name), path.join(outDir, entry.name));
  }
  writeVersionedCacheHeaders(outDir, versionedPaths);
}

export function bundleStaticSite(videoIds, outDir = path.join(ROOT, 'dist'), options = {}) {
  const projectRoot = options.projectRoot ? path.resolve(options.projectRoot) : ROOT;
  const videosDir = options.projectRoot ? path.join(projectRoot, 'videos') : VIDEOS_DIR;
  const includeRuntime = options.includeRuntime !== false;
  if (!includeRuntime && options.offlinePack) {
    throw new Error('Cannot combine --offline-pack with --no-runtime: offline packs must include runtime assets');
  }
  const targets = videoIds && videoIds.length ? videoIds : listVideoIds(videosDir);
  if (!targets.length) throw new Error('No videos found under videos/ to bundle.');
  const sources = targets.map(id => resolveVideoSource(id, videosDir));
  return deliver(projectRoot, targets, sources, () => bundleSite({ sources, targets, projectRoot, outDir, options, videosDir, includeRuntime }));
}

function bundleSite({ sources, targets, projectRoot, outDir, options, videosDir, includeRuntime }) {
  const versioned = sources.map(readVersionedAssets);
  const includeThree = needsBuiltinThree(
    [...sources, path.join(videosDir, 'themes'), path.join(videosDir, 'assets')],
    options.includeThree
  );
  const customBaseOverrides = includeRuntime ? listCustomBaseOverrides(videosDir) : [];
  withBundleOutput(outDir, staging => {
    buildStaticSite(staging, targets, sources, versioned, includeThree, videosDir, includeRuntime);
    writePackageMetadata(staging, {
      layout: 'site',
      engineVersion: readBasePackageVersion(),
      runtimeIncluded: includeRuntime,
      customBaseOverrides,
      requiredOverrides: listCustomBaseOverrides(videosDir),
      includesThree: includeThree,
      videos: targets,
    });
    if (options.offlinePack) {
      injectOfflineManifestLink(path.join(staging, 'index.html'), './offline-manifest.json');
      injectOfflineUnzipGuard(path.join(staging, 'index.html'), { checkGlobal: 'VIDEO_MANIFEST' });
      writeOfflineManifest(staging, {
        rootName: options.rootName || 'video-site-offline',
        filename: options.filename || 'video-site-offline.zip',
        label: options.label || '',
      });
    }
    checkPackageFiles(staging, targets.map(id => path.join(staging,id)), options.offlinePack);
  }, projectRoot);
  console.log(`✅ Bundled ${targets.length} video(s) + standalone runtime -> ${outDir}`);
  return outDir;
}

// 导出纯公共运行时目录（供服务端挂载外置 base/*），写入不可变版本清单。
export function exportRuntimeAssets(outDir, options = {}) {
  const projectRoot = options.projectRoot ? path.resolve(options.projectRoot) : ROOT;
  const includeThree = options.includeThree !== false;
  const targetOut = outDir || path.join(projectRoot, 'dist/runtime');
  withBundleOutput(targetOut, staging => {
    copyRuntimeBase(RUNTIME_BASE_DIR, staging, { includeThree });
    const files = [...collectRelFiles(staging)].sort();
    const meta = {
      schemaVersion: 1,
      engineVersion: readBasePackageVersion(),
      protocol: 'html-video-player-v1',
      protocolVersion: 1,
      includesThree: includeThree,
      files,
      runtime: runtimeIdentity(staging, readBasePackageVersion()),
    };
    fs.writeFileSync(path.join(staging, RUNTIME_METADATA_FILE), JSON.stringify(meta, null, 2) + '\n', 'utf8');
  }, projectRoot);
  console.log(`✅ Exported standalone runtime (${readBasePackageVersion()}) -> ${targetOut}`);
  return targetOut;
}

if (isMainModule(import.meta.url)) {
  const { targets, outDir, single, offlinePack, includeThree, noRuntime, runtimeOnly, noThree } = parseBundleArgs(process.argv.slice(2));
  if (runtimeOnly) {
    exportRuntimeAssets(outDir, { includeThree: !noThree });
  } else if (single) {
    if (targets.length !== 1) throw new Error(`"--single" requires a single video id, got: ${targets.join(', ') || '(none)'}`);
    bundleSingleVideo(targets[0], outDir, ROOT, { offlinePack, includeThree, includeRuntime: !noRuntime });
  } else {
    bundleStaticSite(targets, outDir, { offlinePack, includeThree, includeRuntime: !noRuntime });
  }
}
