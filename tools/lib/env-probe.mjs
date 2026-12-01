// 包路径常量、运行环境探测（Python/FFmpeg/Playwright/Chrome）
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const TOOLS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const PKG_ROOT = path.resolve(TOOLS_DIR, '..');
export const RUNTIME_BASE_DIR = path.join(PKG_ROOT, 'runtime/base');
export const TEMPLATES_DIR = path.join(PKG_ROOT, 'templates');

export function getProjectRoot() {
  return path.resolve(process.env.VIDEO_PROJECT_ROOT || process.cwd());
}

export const ROOT = getProjectRoot();
export const VIDEOS_DIR = path.join(ROOT, 'videos');

function readRuntimeHint(root, filename) {
  const p = path.join(root, '.runtime', filename);
  if (!fs.existsSync(p)) return null;
  const val = fs.readFileSync(p, 'utf8').trim();
  return val && fs.existsSync(val) ? val : null;
}

function pythonCandidates(root) {
  const parent = path.resolve(root, '..');
  return [
    process.env.PYTHON_BIN,
    readRuntimeHint(root, 'python-path.txt'),
    readRuntimeHint(parent, 'python-path.txt'),
    readRuntimeHint(PKG_ROOT, 'python-path.txt'),
    path.join(root, '.runtime/venv/Scripts/python.exe'),
    path.join(root, '.runtime/venv/bin/python'),
    path.join(parent, '.runtime/venv/Scripts/python.exe'),
    path.join(parent, '.runtime/venv/bin/python'),
    path.join(root, '.venv/Scripts/python.exe'),
    path.join(root, '.venv/bin/python'),
    path.join(PKG_ROOT, '.runtime/venv/Scripts/python.exe'),
    path.join(PKG_ROOT, '.runtime/venv/bin/python'),
    'python',
    'python3',
  ].filter(Boolean);
}

function isUsablePython(py, checkCode) {
  if (py !== 'python' && py !== 'python3' && !fs.existsSync(py)) return false;
  return spawnSync(py, ['-c', checkCode], { encoding: 'utf8' }).status === 0;
}

export function resolvePython(root = ROOT, requireAudioDeps = false) {
  const checkCode = requireAudioDeps
    ? 'import edge_tts, numpy, scipy, soundfile, imageio_ffmpeg; print("ok")'
    : 'import sys; print(sys.executable)';
  for (const py of pythonCandidates(root)) {
    if (isUsablePython(py, checkCode)) return py;
  }
  throw new Error(
    'Python environment (with edge-tts, numpy, scipy, soundfile, imageio-ffmpeg) not found.\n' +
    `Run: python -m venv .runtime/venv && .runtime/venv/Scripts/pip install -r "${path.join(PKG_ROOT, 'requirements.txt')}"`
  );
}

export function resolveFfmpeg(root = ROOT) {
  if (process.env.FFMPEG_BIN && fs.existsSync(process.env.FFMPEG_BIN)) return process.env.FFMPEG_BIN;
  if (spawnSync('ffmpeg', ['-version'], { encoding: 'utf8' }).status === 0) return 'ffmpeg';
  for (const py of pythonCandidates(root)) {
    if (py !== 'python' && py !== 'python3' && !fs.existsSync(py)) continue;
    const r = spawnSync(py, ['-c', 'import imageio_ffmpeg; print(imageio_ffmpeg.get_ffmpeg_exe())'], { encoding: 'utf8' });
    if (r.status === 0 && r.stdout && r.stdout.trim()) return r.stdout.trim();
  }
  throw new Error('FFmpeg not found. Install ffmpeg or python package imageio-ffmpeg.');
}

function playwrightHintCandidates(root) {
  const parent = path.resolve(root, '..');
  return [
    process.env.PLAYWRIGHT_CORE_PATH,
    readRuntimeHint(root, 'playwright-path.txt'),
    readRuntimeHint(parent, 'playwright-path.txt'),
    readRuntimeHint(PKG_ROOT, 'playwright-path.txt'),
    path.join(root, 'node_modules/playwright-core/index.mjs'),
    path.join(parent, 'node_modules/playwright-core/index.mjs'),
    path.join(PKG_ROOT, 'node_modules/playwright-core/index.mjs'),
  ].filter(Boolean);
}

export async function loadChromium(root = ROOT) {
  try {
    const pw = await import('playwright-core');
    return pw.chromium;
  } catch {
    for (const hint of playwrightHintCandidates(root)) {
      if (fs.existsSync(hint)) return (await import(pathToFileURL(hint).href)).chromium;
    }
    throw new Error('playwright-core not found. Run "npm install" in workspace root.');
  }
}

export function findBrowserExecutable() {
  const cands = [
    process.env.CHROME_BIN,
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ].filter(Boolean);
  for (const p of cands) if (fs.existsSync(p)) return p;
  throw new Error('Chrome/Edge executable not found. Set CHROME_BIN environment variable.');
}
