// 浏览器测试共享 Chromium 池与隔离上下文辅助，减少重复冷启动开销
import { PKG_ROOT, findBrowserExecutable, loadChromium } from '../../tools/lib/paths.mjs';

const DEFAULT_ARGS = ['--autoplay-policy=no-user-gesture-required'];
const WEBGL_ARGS = [
  '--use-gl=angle',
  '--use-angle=swiftshader',
  '--enable-unsafe-swiftshader',
  '--autoplay-policy=no-user-gesture-required',
];

export async function withSharedBrowser(fn, { headless = true, webgl = false, args } = {}) {
  const chromium = await loadChromium(PKG_ROOT);
  const browser = await chromium.launch({
    executablePath: findBrowserExecutable(),
    headless,
    args: args || (webgl ? WEBGL_ARGS : DEFAULT_ARGS),
  });
  try {
    return await fn(browser);
  } finally {
    await browser.close();
  }
}

export async function withBrowserPage(browser, fn, contextOptions = {}) {
  const context = await browser.newContext(contextOptions);
  const page = await context.newPage();
  try {
    return await fn(page, context);
  } finally {
    await context.close();
  }
}
