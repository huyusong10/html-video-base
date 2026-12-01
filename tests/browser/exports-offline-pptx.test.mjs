// 离线打包 ZIP、PPTX（图片/可编辑/图表）、字幕 VTT 导出与脚手架标题转义浏览器测试
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import JSZip from 'jszip';
import { withAuditSession } from '../../tools/audit-session.mjs';
import { bundleSingleVideo } from '../../tools/bundle.mjs';
import { exportPptx } from '../../tools/pptx.mjs';
import { prepareEditablePage } from '../../tools/lib/pptx-editable.mjs';
import { startEphemeralVideoServer } from '../../tools/lib/http-static.mjs';
import { buildVttContent } from '../../tools/lib/subtitles.mjs';
import { loadVideoSandbox } from '../../tools/lib/paths.mjs';
import { withTempDir } from '../helpers/temp-dir.mjs';
import { withSharedBrowser } from '../helpers/browser-pool.mjs';
import { runCliCmd } from '../helpers/fixtures.mjs';

function makeOfflineFixture(root) {
  const videoDir = path.join(root, 'videos', 'demo');
  fs.mkdirSync(path.join(videoDir, 'js'), { recursive: true });
  fs.writeFileSync(path.join(videoDir, 'index.html'), [
    '<!doctype html><html><head><meta charset="utf-8"><title>Demo</title>',
    '<link rel="stylesheet" href="../base/css/base.css">',
    '<style>#hud,#subs,#start-hint{display:none!important}iframe{width:320px;height:180px;border:0}</style>',
    '</head><body>',
    '<script src="../base/js/engine.js"></script>',
    '<script src="video.config.js"></script>',
    '<script src="js/scenes.js"></script>',
    '<script>V.boot()</script>',
    '</body></html>',
  ].join('\n'), 'utf8');
  fs.writeFileSync(
    path.join(videoDir, 'video.config.js'),
    'V.config={id:"demo",title:"Demo 中文",width:320,height:180,fps:2,audioSrc:false,bgm:false,ui:{persist:false},sceneScripts:["js/scenes.js"]};',
    'utf8'
  );
  fs.writeFileSync(path.join(videoDir, 'js', 'scenes.js'), `
    let host;
    const childSource = V.iframeSource({ id: 'child', src: 'child.html', element: () => host, startup: true });
    V.scene({
      duration: 1,
      lines: [],
      build(rootEl) {
        host = document.createElement('iframe');
        rootEl.append(host);
      },
      update(t) {
        childSource.setState({ color: t < 0.5 ? '#00dd44' : '#ff2255' });
      },
    });
  `, 'utf8');
  fs.writeFileSync(path.join(videoDir, 'child.html'), `<!doctype html><body><script src="../base/js/frame-client.js"></script><script>
    window.client = VFrameClient.connect({
      initialize() { return Promise.resolve(); },
      prepare(state) { document.body.style.background = state.color; },
    });
  </script></body>`, 'utf8');
}

async function extractZipToDir(zipPath, targetDir) {
  const zip = await JSZip.loadAsync(fs.readFileSync(zipPath));
  const names = [];
  for (const [rel, entry] of Object.entries(zip.files)) {
    if (entry.dir) continue;
    names.push(rel);
    const out = path.join(targetDir, rel);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, await entry.async('nodebuffer'));
  }
  return names;
}

async function verifyHttpBundleAndDownload(browser, webRoot, downloadZipPath) {
  const { srv, port } = await startEphemeralVideoServer({ videosDir: webRoot });
  try {
    const page = await browser.newPage({ acceptDownloads: true });
    try {
      await page.goto(`http://127.0.0.1:${port}/default/index.html`, { waitUntil: 'load' });
      assert.equal(await page.locator('[data-act="offline-pack"]').count(), 0);
      await page.goto(`http://127.0.0.1:${port}/optin/index.html`, { waitUntil: 'load' });
      const btn = page.locator('[data-act="offline-pack"]');
      assert.equal(await btn.count(), 1);
      const [download] = await Promise.all([page.waitForEvent('download'), btn.click()]);
      assert.equal(download.suggestedFilename(), 'demo-offline.zip');
      await download.saveAs(downloadZipPath);
    } finally { await page.close(); }
  } finally {
    srv.closeAllConnections();
    await new Promise(resolve => srv.close(resolve));
  }
}

async function verifyExtractedFilePlayback(browser, extractedCourseDir) {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', err => errors.push(err.message));
  try {
    const fileUrl = new URL(`file:///${extractedCourseDir.replaceAll('\\', '/')}/index.html`).toString();
    await page.goto(fileUrl, { waitUntil: 'load' });
    assert.equal(await page.locator('[data-act="offline-pack"]').count(), 0);
    await page.evaluate(() => V.seekToAsync(0.8));
    const childFrame = page.frames().find(f => f !== page.mainFrame());
    assert.ok(childFrame);
    await childFrame.waitForFunction(() => document.body.style.background === 'rgb(255, 34, 85)');
    assert.deepEqual(errors, []);
  } finally { await page.close(); }
}

test('offline pack opt-in, ZIP download, and file:// iframe playback', { timeout: 60000 }, async () => {
  await withTempDir('offline-pack-', async root => {
    makeOfflineFixture(root);
    const webRoot = path.join(root, 'web');
    const defaultOut = path.join(webRoot, 'default');
    const optInOut = path.join(webRoot, 'optin');
    bundleSingleVideo('demo', defaultOut, root);
    assert.equal(fs.existsSync(path.join(defaultOut, 'offline-manifest.json')), false);
    assert.equal(fs.readFileSync(path.join(defaultOut, 'index.html'), 'utf8').includes('data-offline-pack'), false);

    bundleSingleVideo('demo', optInOut, root, { offlinePack: true });
    assert.equal(fs.existsSync(path.join(optInOut, 'offline-manifest.json')), true);
    const optInHtml = fs.readFileSync(path.join(optInOut, 'index.html'), 'utf8');
    assert.ok(optInHtml.includes('data-offline-pack') && optInHtml.includes('data-offline-unzip-guard'));

    await withSharedBrowser(async browser => {
      const zipPath = path.join(root, 'downloaded.zip');
      await verifyHttpBundleAndDownload(browser, webRoot, zipPath);
      const extractDir = path.join(root, 'unzipped');
      const entries = await extractZipToDir(zipPath, extractDir);
      assert.ok(entries.includes('demo-offline/index.html'));
      assert.equal(entries.some(e => e.endsWith('offline-manifest.json')), false);
      assert.deepEqual(
        fs.readFileSync(path.join(extractDir, 'demo-offline/video.config.js')),
        fs.readFileSync(path.join(optInOut, 'video.config.js'))
      );
      await verifyExtractedFilePlayback(browser, path.join(extractDir, 'demo-offline'));
    });
  });
});

async function checkPptxDownloads(page, decks) {
  assert.equal(await page.locator('#controls [data-act=subs]').count(), 0);
  for (const [mode, deck] of Object.entries(decks)) {
    await page.getByRole('button', { name: '下载 PPTX' }).click();
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.locator(`#controls .pptx-download-option[data-pptx-mode="${mode}"]`).click(),
    ]);
    assert.equal(download.suggestedFilename(), mode === 'image' ? 'demo.pptx' : 'demo-editable.pptx');
    assert.deepEqual(fs.readFileSync(await download.path()), deck);
  }
}

async function checkChartPackage(bytes) {
  const deck = await JSZip.loadAsync(bytes);
  const chart = await deck.file(/^ppt\/charts\/chart\d+\.xml$/)[0].async('string');
  const groups = [...chart.matchAll(/<c:lineChart>(.*?)<\/c:lineChart>/gs)].map(([, body]) => body);
  assert.deepEqual(groups.map(body => [...body.matchAll(/<c:ser>/g)].length), [2, 1]);
  assert.ok(groups.every(body => [...body.matchAll(/<c:axId /g)].length === 2));
  assert.match(chart, /<c:pt idx="0"><c:v>0<\/c:v><\/c:pt>/);
  const book = await JSZip.loadAsync(await deck.file(/^ppt\/embeddings\/.*\.xlsx$/)[0].async('nodebuffer'));
  assert.match(await book.file('xl/tables/table1.xml').async('string'), /ref="A1:D4"/);
  const sheet = await book.file('xl/worksheets/sheet1.xml').async('string');
  assert.match(sheet, /<c r="B2"><v>0<\/v><\/c><c r="C2"\/>/);
}

test('PPTX exports image and editable decks with native charts and bundle download bar', { timeout: 180000 }, async () => {
  await withTempDir('pptx-', async root => {
    const course = path.join(root, 'videos/demo');
    fs.mkdirSync(course, { recursive: true });
    fs.writeFileSync(path.join(course, 'index.html'), `<!doctype html><html><head>
      <link rel="stylesheet" href="../base/css/base.css"></head><body>
      <script src="../base/js/engine.js"></script><script src="video.config.js"></script>
      <script src="scenes.js"></script><script>V.boot()</script></body></html>`);
    fs.writeFileSync(path.join(course, 'video.config.js'), `V.config = {
      id: 'demo', lang: 'zh-CN', ppt: true, width: 640, height: 360, audioSrc: false, bgm: false,
      ui: { controlsMode: 'docked', persist: false }, sceneScripts: ['scenes.js']
    };`);
    fs.writeFileSync(path.join(course, 'scenes.js'), `
      V.scene({ title: 'Hidden', pptSkip: true, lines: [], build() {}, update() {} });
      V.scene({ title: 'Demo', lines: ['One', 'Two'],
        pptFrames: [{ lt: 0.1, text: 'First note' }, { lt: 0.2, text: 'Second note' }],
        build(root) {
          root.innerHTML = '<span data-pptx-native="text">Slide fixture</span>'
            + '<svg data-pptx-native="svg" width="160" height="90"><rect x="5" y="5" width="75" height="40" fill="#4488aa"/></svg>'
            + '<div data-pptx-native="chart" style="width:240px;height:100px"></div>';
          root.querySelector('[data-pptx-native=chart]').dataset.pptxChart = JSON.stringify({
            labels: ['A', 'B', 'C'],
            axes: [{ min: 0, max: 10, step: 2, unit: '°C' }, { min: 0, max: 100, step: 20, unit: '%' }],
            series: [
              { name: 'Primary A', color: '4488AA', values: [0, 1, 2] },
              { name: 'Primary B', color: '8844AA', values: [null, 4, 8] },
              { name: 'Secondary', color: 'AA8844', values: [10, 40, 80], axis: 1 },
            ],
          });
        },
        update() {} });
    `);

    await withAuditSession({ projectRoot: root }, async audit => {
      const video = await audit.openVideo('demo', { mode: 'ppt-capture' });
      const pages = await video.page.evaluate(() => V.player.getPptPages());
      assert.deepEqual(pages.map(page => page.text), ['First note', 'Second note']);
      const { frame } = await video.capture(pages[1].globalT);
      assert.equal(frame.isRecord, true);
      assert.equal(frame.pptMode, true);
      assert.equal(frame.sceneIndex, 1);
      const captured = await video.page.evaluateHandle(prepareEditablePage);
      assert.deepEqual(await captured.evaluate(result => result.objects.map(object => object.type)), ['text', 'shape', 'chart']);
      const tag = video.page.locator('span[data-pptx-native]');
      assert.equal(await tag.isVisible(), false);
      await captured.evaluate(result => result.restore());
      await captured.dispose();
      assert.equal(await tag.isVisible(), true);
      const preview = await audit.openPage('/demo/?ppt=1');
      assert.equal(await preview.locator('#controls .ctrl-pptx-download').count(), 0);
      assert.equal(await preview.locator('#controls [data-act=subs]').count(), 0);
    });

    const output = path.join(course, 'assets/presentation.pptx');
    assert.equal(await exportPptx({ projectRoot: root, videoId: 'demo', output, pages: '2' }), 1);
    const editableOutput = path.join(course, 'assets/presentation-editable.pptx');
    assert.equal(await exportPptx({ projectRoot: root, videoId: 'demo', output: editableOutput, pages: '2', mode: 'editable' }), 1);
    const decks = { image: fs.readFileSync(output), editable: fs.readFileSync(editableOutput) };
    assert.equal(decks.image.readUInt32LE(0), 0x04034b50);
    assert.equal(decks.editable.readUInt32LE(0), 0x04034b50);
    await checkChartPackage(decks.editable);

    await withAuditSession({ projectRoot: root }, async audit => {
      await checkPptxDownloads(await audit.openPage('/demo/?ppt=1'), decks);
      const video = await audit.openPage('/demo/');
      assert.equal(await video.locator('#controls .ctrl-pptx-download, #controls .pptx-wrap').count(), 0);
      const subs = video.locator('#controls [data-act=subs]');
      assert.equal(await subs.getAttribute('title'), '字幕');
      const icon = await subs.innerHTML();
      await subs.evaluate(button => button.click());
      assert.equal(await subs.getAttribute('aria-expanded'), 'true');
      assert.equal(await video.evaluate(() => V.getFrameState().subsEnabled), true);
      await video.getByRole('checkbox', { name: '显示字幕' }).uncheck();
      assert.equal(await video.evaluate(() => V.getFrameState().subsEnabled), false);
      assert.notEqual(await subs.innerHTML(), icon);
    });

    const publishRoot = path.join(root, 'publish');
    const bundled = bundleSingleVideo('demo', path.join(publishRoot, 'videos/demo'), root);
    const entry = fs.readFileSync(path.join(bundled, 'index.html'), 'utf8');
    assert.match(entry, /data-pptx-mode="image".*presentation\.pptx/);
    assert.match(entry, /data-pptx-mode="editable".*presentation-editable\.pptx/);
    await withAuditSession({ projectRoot: publishRoot }, async audit => {
      await checkPptxDownloads(await audit.openPage('/demo/?ppt=1'), decks);
      const v = await audit.openPage('/demo/');
      assert.equal(await v.locator('#controls .ctrl-pptx-download, #controls .pptx-wrap').count(), 0);
    });
  });
});

test('browser WebVTT subtitle parsing and CLI init special title escaping', { timeout: 90000 }, async () => {
  await withTempDir('subs-title-', async root => {
    const items = [
      { start: 0, end: 1, text: '普通中文字幕与 English captions。', speaker: '' },
      { start: 1, end: 2, text: '比较 a < b 且 c > d，A --> B。', speaker: '' },
      { start: 2, end: 3, text: '标签 <b>重点</b>、<i>斜体</i>、<00:00:02.500> 与 <未知标签>。', speaker: '' },
      { start: 3, end: 4, text: '字面实体 &amp; &lt; &gt; &nbsp; &#65; 与普通 &。', speaker: '' },
      { start: 4, end: 5, text: '引号 "原样" 与单行换行\n下一行。', speaker: '讲者甲' },
      { start: 5, end: 6, text: '讲者名称不应混入字幕正文。', speaker: '讲者 > 甲 <乙> &amp; "丙"' },
    ];
    await withSharedBrowser(async browser => {
      const vttPage = await browser.newPage();
      try {
        const parsed = await vttPage.evaluate(async (vtt) => {
          const video = document.createElement('video');
          const track = document.createElement('track');
          track.kind = 'subtitles';
          const url = URL.createObjectURL(new Blob([vtt], { type: 'text/vtt' }));
          let timer;
          try {
            const loaded = new Promise((resolve, reject) => {
              timer = setTimeout(() => reject(new Error('Subtitle track did not load')), 10000);
              track.onload = resolve;
              track.onerror = () => reject(new Error('Browser rejected the exported VTT'));
            });
            track.src = url; video.append(track); document.body.append(video);
            track.track.mode = 'hidden';
            await loaded;
            return Array.from(track.track.cues, cue => {
              const html = cue.getCueAsHTML();
              const speaker = html.querySelector('span[title]');
              return { start: cue.startTime, end: cue.endTime, text: html.textContent, speaker: speaker ? speaker.title : '' };
            });
          } finally { clearTimeout(timer); video.remove(); URL.revokeObjectURL(url); }
        }, buildVttContent(items));
        assert.equal(parsed.length, items.length);
        for (let i = 0; i < items.length; i++) assert.deepEqual(parsed[i], items[i]);
      } finally { await vttPage.close(); }

      const { srv, port } = await startEphemeralVideoServer({ videosDir: path.join(root, 'videos') });
      try {
        const cases = [
          ['title-special', 'O\'Reilly "HTML" &amp; <Video>'],
          ['title-literal', '第一行\n第二行\\ ` ${literal} $& $$ $\' $` __VIDEO_ID__ __STAGE_WIDTH__'],
        ];
        for (const [id, title] of cases) {
          runCliCmd(['init', id, '--title', title], root);
          const { sandbox } = loadVideoSandbox(root, id);
          assert.equal(sandbox.V.config.title, title);
          const html = fs.readFileSync(path.join(root, 'videos', id, 'index.html'), 'utf8');
          const page = await browser.newPage({ viewport: { width: 640, height: 360 } });
          try {
            const parsedTitle = await page.evaluate(h => new DOMParser().parseFromString(h, 'text/html').querySelector('title').textContent, html);
            assert.equal(parsedTitle, title);
            await page.goto(`http://127.0.0.1:${port}/${id}/?record=1`, { waitUntil: 'networkidle' });
            await page.waitForFunction(() => window.V?.seekToAsync);
            assert.equal(await page.locator('h1.tpl-title').textContent(), title);
          } finally { await page.close(); }
        }
      } finally {
        srv.closeAllConnections();
        await new Promise(resolve => srv.close(resolve));
      }
    });
  });
});
