import { startVideoServer } from '../server.mjs';
import { launchChromium } from './browser.mjs';
import { ROOT } from './env-probe.mjs';

// 页面、浏览器和服务按所有权逆序释放。清理异常不能覆盖采集时的原始故障。
export async function withVideoBrowser(work, { projectRoot = ROOT, headless = true, browser: external } = {}) {
  const server = await startVideoServer({ projectRoot });
  const pages = new Set();
  let browser, failure;
  try {
    browser = external || await launchChromium(projectRoot, { headless, webgl: true });
    return await work({ browser, server, pages });
  } catch (error) {
    failure = error;
    throw error;
  } finally {
    const errors = [];
    const close = async resource => {
      try { await resource?.close(); } catch (error) { errors.push(error); }
    };
    await Promise.all(Array.from(pages, close));
    pages.clear();
    if (!external) await close(browser);
    await close(server);
    if (errors.length && !failure) throw new AggregateError(errors, 'Failed to release browser resources');
  }
}

// 同一函数在 VM 和真实页面各运行一次，注入页面时不能引用模块闭包。
export function captureLayout(V = window.V) {
  const cfg = V.getCfg();
  const cue = c => [c.start, c.end, c.text];
  return {
    lang: V.getActiveLang() || V.getBaseLang() || 'zh-CN',
    width: Number(cfg.width || 1920), height: Number(cfg.height || 1080),
    source: V.layoutInfo?.source || 'unknown',
    chapters: (V.chapters || []).map(ch => [ch.start, ch.title]),
    scenes: V.scenes.map((sc, i) => ({
      id: sc.id || '#' + i, start: sc.start, end: sc.start + sc.duration,
      cues: sc.cues.map(cue), subtitles: sc.subCues.map(cue),
    })),
    duration: V.duration,
  };
}

export async function assertPageLayout(page, expected, fps, id) {
  const actual = await page.evaluate(captureLayout);
  function compare(key, a, b) {
    if (a !== b) throw new Error('[' + id + '/index.html] layout mismatch at ' + key + ': VM ' + a + ', browser ' + b + '. Check sceneScripts and static script order.');
  }
  function time(key, a, b, round = Math.round) {
    // 固化时间轴保存毫秒，边界落在不同帧时即使毫秒相同也不能复用。
    compare(key, Math.round(a * 1000), Math.round(b * 1000));
    compare(key + ' frame', round(a * fps), round(b * fps));
  }
  function compareCues(key, left, right) {
    compare(key + ' count', left.length, right.length);
    left.forEach(([start, end, text], i) => {
      time(key + i + ' start', start, right[i][0]);
      time(key + i + ' end', end, right[i][1]);
      compare(key + i + ' text', text, right[i][2]);
    });
  }
  for (const key of ['lang','width','height','source']) compare(key, expected[key], actual[key]);
  compare('scenes', expected.scenes.length, actual.scenes.length);
  expected.scenes.forEach((sc, i) => {
    const other = actual.scenes[i];
    compare('scene ' + i + ' id', sc.id, other.id);
    time('scene ' + i + ' start', sc.start, other.start);
    time('scene ' + i + ' end', sc.end, other.end);
    compareCues('scene ' + i + ' cue ', sc.cues, other.cues);
    compareCues('scene ' + i + ' subtitle ', sc.subtitles, other.subtitles);
  });
  compare('chapters', expected.chapters.length, actual.chapters.length);
  expected.chapters.forEach(([start, title], i) => {
    time('chapter ' + i + ' start', start, actual.chapters[i][0]);
    compare('chapter ' + i + ' title', title, actual.chapters[i][1]);
  });
  time('duration', expected.duration, actual.duration, Math.ceil);
}

export async function loadRecordPage(page, origin, id, lang, layout, fps, extra = {}) {
  const query = new URLSearchParams({ record: '1', ...extra });
  if (lang) query.set('lang', lang);
  await page.goto(origin + '/' + encodeURIComponent(id) + '/?' + query, { waitUntil: 'networkidle' });
  await page.waitForFunction(() => window.__video && window.V?.seekToAsync, null, { timeout: 15000 });
  await assertPageLayout(page, layout, fps, id);
  await page.evaluate(() => document.fonts?.ready);
}
