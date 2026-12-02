// 浏览器测试共享 Chromium 池与隔离上下文辅助：同一 worker 进程复用 Browser，每个用例仅创建隔离 Context，消除重复冷启动耗时
import { after } from 'node:test';
import { PKG_ROOT, findBrowserExecutable, loadChromium } from '../../tools/lib/paths.mjs';

const DEFAULT_ARGS = ['--autoplay-policy=no-user-gesture-required'];
const WEBGL_ARGS = [
  '--use-gl=angle',
  '--use-angle=swiftshader',
  '--enable-unsafe-swiftshader',
  '--autoplay-policy=no-user-gesture-required',
];

const pooledBrowsers = new Map();

async function closePooledBrowsers() {
  const closing = [];
  for (const pending of pooledBrowsers.values()) {
    closing.push(Promise.resolve(pending).then(browser => browser.close()));
  }
  pooledBrowsers.clear();
  await Promise.allSettled(closing);
}

// 必须在模块顶层向 node:test 根套件注册 after 钩子；若在单个 test() 回调内延迟注册会导致进程退出前浏览器未关闭。
after(closePooledBrowsers);

async function getPooledBrowser(headless, launchArgs) {
  const key = JSON.stringify({ headless, launchArgs });
  if (!pooledBrowsers.has(key)) {
    const launching = (async () => {
      const chromium = await loadChromium(PKG_ROOT);
      const browser = await chromium.launch({
        executablePath: findBrowserExecutable(),
        headless,
        args: launchArgs,
      });
      browser.on('disconnected', () => {
        if (pooledBrowsers.get(key) === launching) pooledBrowsers.delete(key);
      });
      return browser;
    })();
    pooledBrowsers.set(key, launching);
  }
  try {
    return await pooledBrowsers.get(key);
  } catch (error) {
    pooledBrowsers.delete(key);
    throw error;
  }
}

export async function withSharedBrowser(fn, { headless = true, webgl = false, args, fresh = false } = {}) {
  const launchArgs = args || (webgl ? WEBGL_ARGS : DEFAULT_ARGS);
  if (!fresh) {
    const browser = await getPooledBrowser(headless, launchArgs);
    return await fn(browser);
  }
  const chromium = await loadChromium(PKG_ROOT);
  const browser = await chromium.launch({
    executablePath: findBrowserExecutable(),
    headless,
    args: launchArgs,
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
