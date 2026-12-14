// 跨平台统一工具链入口（Windows PowerShell / macOS / Linux 原生运行，零 Bash 依赖）
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { buildCourse } from './lib/build.mjs';
import {
  ROOT, PKG_ROOT, TOOLS_DIR, VIDEOS_DIR, TEMPLATES_DIR,
  listVideoIds,
  normalizeCliArgs, isMainModule,
} from './lib/paths.mjs';
import { parseCliFlags } from './lib/cli-args.mjs';

function run(bin, args, label, extraEnv = {}) {
  if (label) console.log(label);
  const r = spawnSync(bin, args, {
    cwd: ROOT,
    stdio: 'inherit',
    // Python 日志统一使用 UTF-8，避免本地代码页拒绝合法 Unicode 路径。
    env: Object.assign({}, process.env, { VIDEO_PROJECT_ROOT: ROOT, PYTHONIOENCODING: 'utf-8' }, extraEnv),
  });
  if (r.status !== 0) throw Object.assign(new Error((label || args[0]) + ' failed', { cause: r.error }), { exitCode: r.status || 1 });
}

const BUILD_CLI_SPEC = {
  provider: { type: 'string' },
  voice: { type: 'string' },
  model: { type: 'string' },
  speed: { type: 'string' },
  bitrate: { type: 'string' },
  lang: { type: 'string' },
  'mix-only': { type: 'boolean' },
  visual: { type: 'boolean' },
  strict: { type: 'boolean' },
};

function copyTemplateDir(src, dest, replacements) {
  fs.mkdirSync(dest, { recursive: true });
  const textExts = new Set(['.html', '.js', '.css', '.md', '.json']);
  const tokens = Object.keys(replacements).map(key => key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const pattern = new RegExp(tokens.join('|'), 'g');
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      copyTemplateDir(s, d, replacements);
      continue;
    }
    if (!textExts.has(path.extname(entry.name).toLowerCase())) {
      fs.copyFileSync(s, d);
      continue;
    }
    // 一次按字面值替换，保留标题中的 $& 和其他占位符文本。
    const txt = fs.readFileSync(s, 'utf8').replace(pattern, token => replacements[token]);
    fs.writeFileSync(d, txt, 'utf8');
  }
}

function resolveAspectDims(aspect) {
  if (aspect === '9:16') return [1080, 1920];
  if (aspect === '1:1') return [1080, 1080];
  return [1920, 1080];
}

function escapeHtml(value) {
  const chars = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  return value.replace(/[&<>"']/g, char => chars[char]);
}

function exportSkillDoc(outDir) {
  const srcDir = path.join(PKG_ROOT, 'skills/html-video');
  const targetDir = outDir ? path.resolve(ROOT, outDir) : path.join(ROOT, '.agents/skills/html-video');
  fs.cpSync(srcDir, targetDir, { recursive: true, force: true });
  console.log(`✅ Exported Agent Skill -> ${targetDir}`);
}

function cmdSkill(args) {
  const { values } = parseCliFlags(args, { out: { type: 'string' } });
  exportSkillDoc(values.out || null);
}

function cmdInit(args) {
  const { values, positionals } = parseCliFlags(args, {
    title: { type: 'string' },
    aspect: { type: 'string' },
    skill: { type: 'boolean' },
  });
  const videoId = positionals[0];
  if (!videoId || !/^[a-zA-Z0-9_-]+$/.test(videoId)) {
    console.error('Usage: html-video init <video-id> [--title "标题"] [--aspect 16:9|9:16|1:1] [--skill]');
    process.exit(1);
  }
  const targetDir = path.join(VIDEOS_DIR, videoId);
  if (fs.existsSync(targetDir)) {
    console.error(`Error: Video '${videoId}' already exists at ${targetDir}`);
    process.exit(1);
  }
  const localTpl = path.join(ROOT, 'templates/starter');
  const tplDir = fs.existsSync(localTpl) ? localTpl : path.join(TEMPLATES_DIR, 'starter');
  const title = values.title || `${videoId} 视频演示`;
  const [width, height] = resolveAspectDims(values.aspect || '16:9');

  copyTemplateDir(tplDir, targetDir, {
    '__VIDEO_ID__': videoId,
    '__VIDEO_TITLE__': title, // 兼容业务自定义模板；内置模板使用下方的 JSON/HTML 占位符。
    '__VIDEO_TITLE_JSON__': JSON.stringify(title),
    '__VIDEO_TITLE_HTML__': escapeHtml(title),
    '__STAGE_WIDTH__': String(width),
    '__STAGE_HEIGHT__': String(height),
  });
  if (values.skill) exportSkillDoc(null);
  console.log(`✅ Created new video at videos/${videoId} (${width}x${height})`);
  console.log(`  Preview draft: npx html-video serve -> http://localhost:8765/${videoId}/?dev=1`);
  console.log(`  Build audio  : npx html-video build ${videoId}`);
  console.log(`  Export MP4   : npx html-video render ${videoId}`);
  console.log(`  Read docs    : npx html-video docs`);
}

function collectBuildTtsEnv(values) {
  const env = {};
  const map = [
    ['provider', 'TTS_PROVIDER'],
    ['voice', 'TTS_VOICE'],
    ['model', 'TTS_MODEL'],
    ['speed', 'TTS_SPEED'],
    ['bitrate', 'AUDIO_BITRATE'],
  ];
  for (const [flag, key] of map) {
    if (values[flag]) env[key] = values[flag];
  }
  return env;
}

function resolveBuildTarget(args) {
  const { values, positionals } = parseCliFlags(args, BUILD_CLI_SPEC);
  const videoId = positionals[0] || listVideoIds()[0];
  const lang = values.lang || '';
  const videoDir = videoId ? path.join(VIDEOS_DIR, videoId) : '';
  if (!videoId || !fs.existsSync(videoDir)) {
    console.error(`Error: Video directory not found for '${videoId || ''}' under ${VIDEOS_DIR}`);
    process.exit(1);
  }
  const ttsEnv = collectBuildTtsEnv(values);
  if (lang) ttsEnv.VIDEO_LANG = lang;
  return {
    videoId,
    lang,
    videoDir,
    ttsEnv,
    flags: values,
  };
}

function cmdMix(args) {
  buildCourse(resolveBuildTarget(args), true, run);
}

function cmdBuild(args) {
  const target = resolveBuildTarget(args);
  buildCourse(target, Boolean(target.flags['mix-only']), run);
}

function getPkgVersion() {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(PKG_ROOT, 'package.json'), 'utf8'));
    return pkg.version || '0.0.0';
  } catch {
    return '0.0.0';
  }
}

function cmdDocs(args) {
  const { values } = parseCliFlags(args, { en: { type: 'boolean' }, lang: { type: 'string' } });
  const isEn = Boolean(values.en) || values.lang === 'en';
  const readmeFile = isEn ? 'README.en.md' : 'README.md';
  const lines = isEn ? [
    `html-video-base v${getPkgVersion()} — Documentation & Quick Guide`,
    `  Manual (EN) : ${path.join(PKG_ROOT, 'README.en.md')}`,
    `  Manual (ZH) : ${path.join(PKG_ROOT, 'README.md')}`,
    `  Agent Skill : ${path.join(PKG_ROOT, 'skills/html-video/SKILL.md')}`,
    `  Config/Audio: ${path.join(PKG_ROOT, 'skills/html-video/references/configuration-and-audio.md')}`,
    `  Player/Theme: ${path.join(PKG_ROOT, 'skills/html-video/references/player-and-theming.md')}`,
    `  i18n Guide  : ${path.join(PKG_ROOT, 'skills/html-video/references/i18n.md')}`,
    `  Online Docs : https://github.com/huyusong10/html-video-base#readme`,
    '  Quick Start :',
    '    npx html-video init <id> --skill   # Scaffold video + export Agent Skill',
    '    npx html-video skill               # Export SKILL.md to .agents/skills/html-video/',
    '    npx html-video serve               # Start local preview server (http://localhost:8765/)',
    '    npx html-video bundle --all        # Build standalone static site into dist/',
  ] : [
    `html-video-base v${getPkgVersion()} — 文档与快速上手指南`,
    `  中文手册    : ${path.join(PKG_ROOT, 'README.md')}`,
    `  英文手册    : ${path.join(PKG_ROOT, 'README.en.md')}`,
    `  Agent 规范  : ${path.join(PKG_ROOT, 'skills/html-video/SKILL.md')}`,
    `  配置与混音  : ${path.join(PKG_ROOT, 'skills/html-video/references/configuration-and-audio.md')}`,
    `  播放器与主题: ${path.join(PKG_ROOT, 'skills/html-video/references/player-and-theming.md')}`,
    `  多语言指南  : ${path.join(PKG_ROOT, 'skills/html-video/references/i18n.md')}`,
    `  在线文档    : https://github.com/huyusong10/html-video-base#readme`,
    '  常用起步命令:',
    '    npx html-video init <id> --skill   # 初始化视频骨架并导出 AI 创作规范',
    '    npx html-video skill               # 单独导出规范到 .agents/skills/html-video/',
    '    npx html-video serve               # 启动本地热更新预览服务 (http://localhost:8765/)',
    '    npx html-video bundle --all        # 打包免 node_modules 的纯静态站点到 dist/',
  ];
  if (!fs.existsSync(path.join(PKG_ROOT, readmeFile))) {
    console.warn(`Warning: ${readmeFile} not found in ${PKG_ROOT}`);
  }
  console.log(lines.join('\n'));
}

function printHelp() {
  console.log([
    `html-video CLI (v${getPkgVersion()})`,
    '  html-video init <id> [--title "..."] [--aspect 16:9|9:16|1:1] [--skill]',
    '  html-video skill [--out .agents/skills/html-video]',
    '  html-video docs [--en]',
    '  html-video serve [port] [host] [--no-watch]',
    '  html-video build [video-id] [--lang en] [--provider edge|openai|elevenlabs|azure|http|command] [--voice ...] [--speed ...] [--bitrate 160k] [--mix-only] [--visual]',
    '  html-video mix [video-id] [--lang en] [--bitrate 160k] [--visual]',
    '  html-video verify [video-id ...] [--stamp-baked] [--visual] [--strict] [--lang en]',
    '  html-video audit [video-id ...] [--strict] [--screenshots <dir>] [--lang en]',
    '  html-video storyboard [video-id] [out.html] [--per-cue] [--pdf] [--lang en]',
    '  html-video pptx <video-id> [out.pptx | --publish] [--mode image|editable] [--pages 1,3-5] [--lang en]',
    '  html-video render [video-id] [output.mp4] [--workers N] [--scene K] [--range t0:t1] [--fps N] [--res 4k|1080p|WxH] [--scale N] [--encoder auto|libx264|h264_nvenc|h264_qsv|...] [--quality N] [--preset P] [--lang en] [--no-bgm] [--no-cache] [--no-frame-reuse]',
    '  html-video bundle [video-id ... | --single | --all] [--offline-pack] [--include-three] [--no-runtime | --runtime-only] [--out dist]',
    '',
    `Docs: npx html-video docs | ${path.join(PKG_ROOT, 'README.md')}`,
  ].join('\n'));
}

const COMMANDS = {
  init: cmdInit,
  new: cmdInit,
  skill: cmdSkill,
  docs: cmdDocs,
  build: cmdBuild,
  mix: cmdMix,
  serve: r => run(process.execPath, [path.join(TOOLS_DIR, 'serve.mjs'), ...r]),
  verify: r => run(process.execPath, [path.join(TOOLS_DIR, 'verify-sync.mjs'), ...r]),
  audit: r => run(process.execPath, [path.join(TOOLS_DIR, 'audit-visual.mjs'), ...r]),
  storyboard: r => run(process.execPath, [path.join(TOOLS_DIR, 'storyboard.mjs'), ...r]),
  pptx: r => run(process.execPath, [path.join(TOOLS_DIR, 'pptx.mjs'), ...r]),
  render: r => run(process.execPath, [path.join(TOOLS_DIR, 'render.mjs'), ...r]),
  bundle: r => run(process.execPath, [path.join(TOOLS_DIR, 'bundle.mjs'), ...r]),
  'check-cc': () => run(process.execPath, [path.join(TOOLS_DIR, 'check-complexity.mjs')]),
};

export function runCli(argv = process.argv.slice(2)) {
  const [cmd = 'help', ...rest] = normalizeCliArgs(argv);
  const handler = COMMANDS[cmd];
  try {
    if (handler) handler(rest);
    else printHelp();
  } catch (error) {
    console.error(error.message);
    process.exitCode = error.exitCode || 1;
  }
}

if (isMainModule(import.meta.url)) runCli();
