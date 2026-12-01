// 共享 无头 Chromium 启动器，统一各 CLI 工具的 WebGL 与自动播放参数
import { ROOT, loadChromium, findBrowserExecutable } from './env-probe.mjs';

export const DEFAULT_BROWSER_ARGS = [
  '--autoplay-policy=no-user-gesture-required',
];

export const WEBGL_BROWSER_ARGS = [
  '--use-gl=angle',
  '--enable-webgl',
  '--ignore-gpu-blocklist',
  '--autoplay-policy=no-user-gesture-required',
];

export async function launchChromium(projectRoot = ROOT, { headless = true, webgl = true, args } = {}) {
  const chromium = await loadChromium(projectRoot);
  return chromium.launch({
    executablePath: findBrowserExecutable(),
    headless,
    args: args || (webgl ? WEBGL_BROWSER_ARGS : DEFAULT_BROWSER_ARGS),
  });
}
