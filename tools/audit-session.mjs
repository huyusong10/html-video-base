import path from 'node:path';
import { ROOT } from './lib/paths.mjs';
import { launchChromium } from './lib/browser.mjs';
import { startVideoServer } from './server.mjs';
import { readVideoMetadata } from './content.mjs';
import { captureBatch } from './audit-capture.mjs';

function optionalResource(url) {
  return /\/(soundtrack|bgm|timings)(\.|\/)|\/favicon.ico/.test(url);
}

function collectIssues(page, issues, id) {
  page.on('pageerror', error => issues.push({ level: 'error', code: 'PAGE_ERROR', videoId: id, message: error.message }));
  page.on('console', message => {
    if (message.type() === 'error' && /Frame source ".*" failed/.test(message.text())) {
      issues.push({ level: 'error', code: 'FRAME_ERROR', videoId: id, message: message.text() });
    }
  });
  page.on('response', response => {
    const url = response.url();
    if (response.status() < 400 || optionalResource(url)) return;
    issues.push({ level: 'error', code: 'HTTP_ERROR', videoId: id, message: `HTTP ${response.status()}: ${url}` });
  });
  page.on('requestfailed', request => {
    const url = request.url(), error = request.failure()?.errorText || 'Request failed';
    if (page.isClosed() || optionalResource(url) || /ERR_ABORTED/.test(error)) return;
    issues.push({ level: 'error', code: 'REQUEST_FAILED', videoId: id, message: `${error}: ${url}` });
  });
}

async function videoMetadata(page, metadata) {
  const layout = await page.evaluate(() => ({
    duration: V.duration,
    timingSource: V.layoutInfo ? V.layoutInfo.source : 'unknown',
    scenes: V.scenes.map(sc => ({ title: sc.title, start: sc.start, duration: sc.duration,
      cues: sc.cues.map(c => ({ start: c.start, end: c.end, text: c.text })) })),
  }));
  return { ...metadata, duration: layout.duration, layout: { source: 'browser', timingSource: layout.timingSource },
    scenes: layout.scenes.map((scene, index) => ({ ...metadata.scenes[index], ...scene })) };
}

function installPerfObserver() {
  if (globalThis.__hvPerf) return;
  const longTasks = [];
  let observer = null;
  function appendEntries(list) {
    const state = globalThis.V?.getFrameState?.();
    for (const item of list) {
      longTasks.push({
        startTime: Math.round(item.startTime),
        duration: Math.round(item.duration),
        sceneIndex: typeof state?.sceneIndex === 'number' ? state.sceneIndex : null,
        url: String(globalThis.location?.pathname || ''),
      });
    }
  }
  globalThis.__hvPerf = {
    longTasks,
    flush() { if (observer) appendEntries(observer.takeRecords()); },
  };
  if (typeof PerformanceObserver !== 'function') return;
  try {
    observer = new PerformanceObserver(list => appendEntries(list.getEntries()));
    observer.observe({ type: 'longtask', buffered: true });
  } catch {}
}

async function readFramePerf(frame) {
  try {
    return await frame.evaluate(() => {
      globalThis.__hvPerf?.flush?.();
      return {
        origin: self.origin,
        entries: (globalThis.__hvPerf?.longTasks || []).map(item => ({ ...item })),
      };
    });
  } catch {
    return null;
  }
}

async function readPagePerf(page) {
  const mainFrame = page.mainFrame();
  const mainData = await readFramePerf(mainFrame);
  const entries = (mainData?.entries || []).map(item => ({ ...item, frameScope: 'main' }));
  const mainOrigin = mainData?.origin || '';
  for (const frame of page.frames()) {
    if (frame === mainFrame) continue;
    const child = await readFramePerf(frame);
    // 仅补充独立进程（cross-origin 或 sandbox）子帧记录，避免与同进程主帧重复计入同一长任务。
    if (!child || (child.origin !== 'null' && child.origin === mainOrigin)) continue;
    for (const item of child.entries) entries.push({ ...item, frameScope: 'isolated-child' });
  }
  entries.sort((a, b) => a.startTime - b.startTime);
  const maxLongTaskMs = entries.reduce((max, item) => Math.max(max, item.duration), 0);
  const tbtMs = entries.reduce((sum, item) => sum + Math.max(0, item.duration - 50), 0);
  return { maxLongTaskMs, tbtMs, longTasks: entries };
}

async function syncLongTaskIssues(page, state, issues, id, warnMs, recordMode) {
  const perf = await readPagePerf(page);
  if (recordMode) return perf;
  for (const entry of perf.longTasks) {
    if (entry.duration < warnMs) continue;
    const key = `${entry.frameScope}:${entry.url}:${entry.startTime}:${entry.duration}`;
    if (state.reported.has(key)) continue;
    state.reported.add(key);
    const sceneNote = entry.sceneIndex === null ? '' : ` (scene=${entry.sceneIndex})`;
    issues.push({
      level: 'warning',
      code: 'LONG_TASK',
      videoId: id,
      sceneIndex: entry.sceneIndex,
      durationMs: entry.duration,
      message: `Main thread blocked for ${entry.duration}ms${sceneNote} in ${entry.url || 'page'}`,
    });
  }
  return perf;
}

async function seekFrame(page, time, issues, id, isClosing, syncPerf) {
  if (!Number.isFinite(time)) throw new TypeError('seek time must be finite');
  try {
    const frame = await page.evaluate(t => V.seekToAsync(t), time);
    await syncPerf();
    return frame;
  } catch (error) {
    await syncPerf();
    if (!isClosing()) issues.push({ level: 'error', code: 'FRAME_ERROR', videoId: id, time, message: error.message });
    throw error;
  }
}

function videoHandle(page, metadata, issues, id, pages, syncPerf) {
  let queue = Promise.resolve(), closing = null;
  const pending = new Set();
  const closedError = () => new DOMException(`Audit video "${id}" is closed`, 'AbortError');
  const isClosing = () => Boolean(closing);
  const enqueue = work => {
    if (closing) return Promise.reject(closedError());
    let cancel;
    const stopped = new Promise((_, reject) => { cancel = reject; });
    pending.add(cancel);
    const next = queue.then(() => {
      if (closing) throw closedError();
      return work();
    });
    const result = Promise.race([next, stopped]).finally(() => pending.delete(cancel));
    queue = result.catch(() => {});
    return result;
  };
  const capture = async (time, options = {}) => {
    if (closing) throw closedError();
    const frame = await seekFrame(page, time, issues, id, isClosing, syncPerf);
    if (closing) throw closedError();
    const image = await page.screenshot({ ...options, type: 'png', caret: 'initial' });
    return { frame, image };
  };
  return {
    page, metadata,
    get issues() { return issues.map(issue => ({ ...issue })); },
    getPerf() { return syncPerf(); },
    seek(time) { return enqueue(() => seekFrame(page, time, issues, id, isClosing, syncPerf)); },
    capture(time, options = {}) {
      return enqueue(() => capture(time, options));
    },
    captureMany(points, options = {}) { return enqueue(() => captureBatch(points, options, capture)); },
    close() {
      if (!closing) {
        closing = Promise.resolve().then(() => page.close()).finally(() => pages.delete(page));
        for (const cancel of pending) cancel(closedError());
      }
      return closing;
    },
  };
}

async function openVideo(browser, server, pages, projectRoot, id, options) {
  const { mode = 'record', lang = '', longTaskWarnMs = 200 } = options;
  if (!['record', 'interactive', 'ppt', 'ppt-capture'].includes(mode)) throw new TypeError(`Unknown audit mode: ${mode}`);
  const metadata = readVideoMetadata({ projectRoot, id, lang });
  const cfg = metadata.config;
  const page = await browser.newPage({ viewport: { width: cfg.width || 1920, height: cfg.height || 1080 }, deviceScaleFactor: 1 });
  pages.add(page);
  await page.addInitScript(installPerfObserver);
  const issues = [];
  const perfState = { reported: new Set() };
  const recordMode = mode === 'record' || mode === 'ppt-capture';
  const syncPerf = () => syncLongTaskIssues(page, perfState, issues, id, longTaskWarnMs, recordMode);
  collectIssues(page, issues, id);
  const query = new URLSearchParams({ autoplay: '0' });
  if (mode === 'record') query.set('record', '1');
  if (mode === 'ppt') query.set('ppt', '1');
  if (mode === 'ppt-capture') query.set('capture', 'ppt');
  if (lang) query.set('lang', lang);
  try {
    await page.goto(`${server.origin}/${encodeURIComponent(id)}/?${query}`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.V?.getFrameState?.() && window.__video && !document.getElementById('video-loading'));
    await page.evaluate(async () => { __video.pause(); await document.fonts.ready; });
    await syncPerf();
    return videoHandle(page, await videoMetadata(page, metadata), issues, id, pages, syncPerf);
  } catch (error) { await page.close(); pages.delete(page); throw new Error(`Cannot open video "${id}": ${error.message}; ${issues.map(issue => issue.message).join("; ")}`, { cause: error }); }
}

export async function withAuditSession({ projectRoot = ROOT, headless = true, browser: externalBrowser = null } = {}, callback) {
  projectRoot = path.resolve(projectRoot);
  const server = await startVideoServer({ projectRoot });
  const pages = new Set();
  const browser = externalBrowser || await launchChromium(projectRoot, { headless, webgl: true });
  try {
    return await callback({ origin: server.origin,
      async openPage(pathname = '/', options = {}) {
        const page = await browser.newPage(options);
        try {
          await page.goto(new URL(pathname, server.origin).href, { waitUntil: 'networkidle' });
          await page.evaluate(() => document.fonts.ready);
          return page;
        } catch (error) { await page.close(); throw error; }
      },
      openVideo: (id, options = {}) => openVideo(browser, server, pages, projectRoot, id, options) });
  } finally {
    try {
      await Promise.allSettled([...pages].map(page => page.close()));
      pages.clear();
      if (!externalBrowser) await browser?.close();
    } finally {
      await server.close();
    }
  }
}
