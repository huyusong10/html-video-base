// 巡检会话的异常关闭、任务取消与长任务观测
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { PKG_ROOT } from '../../tools/lib/paths.mjs';
import { withAuditSession } from '../../tools/audit-session.mjs';
import { withTempDir } from '../helpers/temp-dir.mjs';

test('audit session issue reporting, failed open cleanup and capture cancellation', { timeout: 60000 }, async () => {
  await withTempDir('audit-session-', async root => {
    const videoDir = path.join(root, 'videos/demo');
    fs.mkdirSync(videoDir, { recursive: true });
    fs.writeFileSync(path.join(videoDir, 'index.html'), '<!doctype html><link rel="stylesheet" href="../base/css/base.css"><body><script src="../base/js/engine.js"></script><script src="video.config.js"></script><script src="scenes.js"></script><script>V.boot()</script>');
    fs.writeFileSync(path.join(videoDir, 'video.config.js'), "V.config={width:320,height:180,fps:4,audioSrc:false,bgm:false,ui:{persist:false},sceneScripts:['scenes.js']};");
    fs.writeFileSync(path.join(videoDir, 'scenes.js'), "V.scene({id:'only',title:'Only',duration:1,lines:[],build(root){root.textContent='Tiny fixture';},update(){}});");

    async function failedImage(page, pathname, reason) {
      await page.route('**' + pathname, route => route.abort(reason));
      const failed = page.waitForEvent('requestfailed', { predicate: request => request.url().endsWith(pathname) });
      await page.evaluate(source => new Promise(resolve => {
        const image = document.createElement('img');
        image.onerror = () => resolve();
        image.src = source;
        document.getElementById('stage').appendChild(image);
      }), pathname);
      await failed;
    }

    let origin;
    await withAuditSession({ projectRoot: root }, async audit => {
      origin = audit.origin;
      const network = await audit.openVideo('demo');
      await failedImage(network.page, '/required-network.png', 'failed');
      assert.ok(network.issues.some(issue => issue.code === 'REQUEST_FAILED' && issue.message.includes('required-network.png')));
      const count = network.issues.length;
      await failedImage(network.page, '/cancelled.png', 'aborted');
      await failedImage(network.page, '/soundtrack.m4a', 'failed');
      assert.equal(network.issues.length, count);
      const browser = network.page.context().browser();
      await network.close();
      const contexts = browser.contexts().length;
      await assert.rejects(audit.openPage('http://127.0.0.1:0/'), /page.goto:/);
      assert.equal(browser.contexts().length, contexts);

      const hanging = await audit.openVideo('demo');
      await hanging.page.evaluate(() => {
        V.frameSource({ id: 'hanging', element: () => document.getElementById('stage'), timeoutMs: 10000,
          prepare() { window.fixtureFrameStarted = true; return new Promise(() => {}); } });
      });
      const active = hanging.seek(0.25);
      await hanging.page.waitForFunction(() => window.fixtureFrameStarted);
      const queued = hanging.capture(0.75);
      const closing = hanging.close();
      assert.equal(hanging.close(), closing);
      await Promise.all([assert.rejects(active, { name: 'AbortError' }), assert.rejects(queued, { name: 'AbortError' }), closing]);
      assert.equal(hanging.page.isClosed(), true);
      await assert.rejects(hanging.seek(0.2), { name: 'AbortError' });
      await assert.rejects(hanging.capture(0.2), { name: 'AbortError' });
      await assert.rejects(hanging.captureMany([0.2]), { name: 'AbortError' });

      const callback = await audit.openVideo('demo');
      const outDir = path.join(root, 'saved-before-close');
      let callbacks = 0;
      await assert.rejects(callback.captureMany([0.1, 0.2], {
        outDir,
        onCapture() { callbacks++; return callback.close(); },
      }), { name: 'AbortError' });
      await callback.close();
      assert.equal(callback.page.isClosed(), true);
      assert.equal(callbacks, 1);
      const saved = fs.readdirSync(outDir);
      assert.equal(saved.length, 1);
      assert.ok(fs.statSync(path.join(outDir, saved[0])).size > 0);
    });
    await assert.rejects(fetch(origin));

    const invalidBrowser = path.join(root, 'invalid-browser.txt');
    fs.writeFileSync(invalidBrowser, 'not a browser', 'utf8');
    const auditUrl = pathToFileURL(path.join(PKG_ROOT, 'tools/audit-visual.mjs')).href;
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', `import assert from "node:assert/strict";import { auditVideos } from ${JSON.stringify(auditUrl)};await assert.rejects(auditVideos(["demo"]), /browserType.launch/);`], {
      cwd: root, encoding: 'utf8', timeout: 15000,
      env: { ...process.env, VIDEO_PROJECT_ROOT: root, CHROME_BIN: invalidBrowser },
    });
    assert.equal(r.status, 0, r.stderr);
  });
});

test('auditSession captures LongTask warnings in interactive mode and exempts record mode', { timeout: 60000 }, async () => {
  await withTempDir('audit-longtask-', async root => {
    const dir = path.join(root, 'videos/heavy');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'index.html'), '<!doctype html><link rel="stylesheet" href="../base/css/base.css"><body><script src="../base/js/engine.js"></script><script src="scenes.js"></script><script>V.boot()</script>');
    fs.writeFileSync(path.join(dir, 'scenes.js'), `
      V.config = { width: 320, height: 180, fps: 4, audioSrc: false, bgm: false, ui: { persist: false, livePause: false } };
      function burnMainThread(ms) { const end = performance.now() + ms; while (performance.now() < end) {} }
      let host;
      const src = V.managedSource({
        id: 'heavy-3d',
        element: () => host,
        // 通过正常浏览器定时器/初始化路径执行同步重任务（模拟 3D 同步建模与冷编译），验证 PerformanceObserver 捕获。
        initialize() { return new Promise(resolve => setTimeout(() => { burnMainThread(260); resolve(); }, 0)); },
        prepare() {},
      });
      V.scene({
        id: 's0', title: 'Heavy', duration: 2, lines: [],
        build(root) { host = document.createElement('div'); root.appendChild(host); },
        update(t) { src.setState({ t }); },
      });
    `);
    await withAuditSession({ projectRoot: root }, async audit => {
      const interactive = await audit.openVideo('heavy', { mode: 'interactive', longTaskWarnMs: 180 });
      await interactive.seek(0.5);
      const perf = await interactive.getPerf();
      assert.ok(perf.maxLongTaskMs >= 200, `Expected maxLongTaskMs >= 200, got ${perf.maxLongTaskMs}`);
      assert.ok(interactive.issues.some(i => i.code === 'LONG_TASK' && i.level === 'warning' && i.durationMs >= 180));
      await interactive.close();

      const recorded = await audit.openVideo('heavy', { mode: 'record', longTaskWarnMs: 180 });
      await recorded.seek(0.5);
      const recPerf = await recorded.getPerf();
      assert.ok(recPerf.maxLongTaskMs >= 200);
      assert.equal(recorded.issues.some(i => i.code === 'LONG_TASK'), false);
      await recorded.close();
    });
  });
});
