// 工具链公共模块（向后兼容聚合入口）：重新导出路径、环境探测、媒体配置、沙箱与 CLI 解析
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ROOT, VIDEOS_DIR, RUNTIME_BASE_DIR } from './env-probe.mjs';

export {
  TOOLS_DIR,
  PKG_ROOT,
  RUNTIME_BASE_DIR,
  TEMPLATES_DIR,
  getProjectRoot,
  ROOT,
  VIDEOS_DIR,
  resolvePython,
  resolveFfmpeg,
  loadChromium,
  findBrowserExecutable,
} from './env-probe.mjs';

export {
  isBgmDisabledCfg,
  extractRawBgmSrc,
  resolveRawBgmVol,
  resolveBgmPlan,
  isBgmUnbakedCfg,
  localizeMediaRel,
  resolveLangMediaPaths,
} from './media-config.mjs';

export {
  getSceneCacheSnapshot,
  createMockElement,
  getSandboxCfg,
  loadVideoSandbox,
  probeSceneAnchors,
} from './sandbox.mjs';

export { normalizeCliArgs, parseCliFlags } from './cli-args.mjs';

const RESERVED_DIRS = new Set(['base', 'themes', 'templates', 'assets', 'vendor']);

export function isMainModule(moduleUrl) {
  if (!process.argv[1]) return false;
  try {
    const entry = fs.realpathSync(process.argv[1]);
    return path.relative(entry, fs.realpathSync(fileURLToPath(moduleUrl))) === '';
  } catch { return false; }
}

export function resolveBaseFile(relFromBase, videosDir = VIDEOS_DIR) {
  const localOverride = path.join(videosDir, 'base', relFromBase);
  if (fs.existsSync(localOverride)) return localOverride;
  return path.join(RUNTIME_BASE_DIR, relFromBase);
}

export function listVideoIds(videosDir = VIDEOS_DIR) {
  if (!fs.existsSync(videosDir)) return [];
  return fs.readdirSync(videosDir).filter(name => {
    if (RESERVED_DIRS.has(name) || name.startsWith('.')) return false;
    const dir = path.join(videosDir, name);
    if (!fs.statSync(dir).isDirectory()) return false;
    return fs.existsSync(path.join(dir, 'index.html')) || fs.existsSync(path.join(dir, 'video.config.js'));
  });
}
