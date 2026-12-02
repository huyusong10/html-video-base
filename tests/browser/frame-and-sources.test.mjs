// FrameSource、WebGL 实时数据源、Hosted Iframe 状态清理、Audit Session、媒体就绪与输入消费测试
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { PKG_ROOT, resolveFfmpeg } from '../../tools/lib/paths.mjs';
import { createVideoHttpServer, startEphemeralVideoServer } from '../../tools/lib/http-static.mjs';
import { startVideoServer } from '../../tools/server.mjs';
import { withAuditSession } from '../../tools/audit-session.mjs';
import { withTempDir, createSampleMp4 } from '../helpers/temp-dir.mjs';
import { withSharedBrowser } from '../helpers/browser-pool.mjs';

function createVideoBoundaryClip(outMp4) {
  fs.mkdirSync(path.dirname(outMp4), { recursive: true });
  const r = spawnSync(resolveFfmpeg(PKG_ROOT), [
    '-y', '-loglevel', 'error',
    '-f', 'lavfi', '-i', 'color=c=red:s=320x180:d=0.5:r=4',
    '-f', 'lavfi', '-i', 'color=c=blue:s=320x180:d=0.5:r=4',
    '-filter_complex', '[0:v][1:v]concat=n=2:v=1:a=0[v]', '-map', '[v]',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', outMp4,
  ], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
}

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

test('external V.frameSource preparation, timeout/retry, hover UI and MP4 export', { timeout: 120000 }, async () => {
  await withTempDir('frame-interfaces-', async root => {
    const dir = path.join(root, 'videos/demo');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'index.html'), '<!doctype html><link rel="stylesheet" href="../base/css/base.css"><style>#controls,#hud,#subs,#start-hint{display:none!important}iframe{border:0;width:320px;height:180px}</style><body><script src="../base/js/engine.js"></script><script src="video.config.js"></script><script src="scenes.js"></script><script>V.boot()</script>');
    fs.writeFileSync(path.join(dir, 'video.config.js'), 'V.config={width:320,height:180,fps:4,audioSrc:false,bgm:false,ui:{persist:false},sceneScripts:["scenes.js"]};');
    fs.writeFileSync(path.join(dir, 'scenes.js'), `(function(){
V.config={width:320,height:180,fps:4,audioSrc:false,bgm:false,ui:{persist:false},sceneScripts:['scenes.js']};
let screen;
window.framesSeen=[];
const remove=V.frameSource({id:'screen',element:()=>screen,timeoutMs:100,active:()=>!window.inactive,
 async prepare(frame,{signal}){
  if(window.fail) await new Promise(()=>{});
  await new Promise(resolve=>setTimeout(resolve,frame.now<0.5?25:2));
  if(signal.aborted) throw new DOMException('Cancelled','AbortError');
  screen.contentDocument.body.style.background=frame.now<0.5?'#00dd44':'#ff2255';
 }});
window.removeSource=remove;
V.layer({id:'test',update(state,info){window.layerFrame=info.frame;}});
V.use({onRender(info){window.hookFrame=info.frame;}});
V.scene({duration:1,lines:[],build(root){screen=document.createElement('iframe');screen.srcdoc='<body style="margin:0"></body>';root.append(screen);},
 update(t,x){window.sceneFrame=x.frame;window.framesSeen.push(x.frame.id);}});
})();
`);

    await withAuditSession({ projectRoot: root }, async audit => {
      const video = await audit.openVideo('demo');
      await video.page.frames()[1].waitForLoadState();
      const a = await video.capture(0.1);
      const b = await video.capture(0.8);
      assert.ok(!a.image.equals(b.image));
      await video.seek(0.3);
      assert.ok(a.image.equals((await video.capture(0.1)).image));
      assert.equal(await video.page.evaluate(() => sceneFrame === layerFrame && layerFrame === hookFrame && Object.isFrozen(sceneFrame.pointer)), true);
      assert.equal(a.frame.clock, a.frame.now);
      assert.equal(a.frame.uiDt, 0);
      assert.equal(a.frame.pointer.inside, false);
      const race = await video.page.evaluate(async () => {
        const first = V.seekToAsync(0.1).catch(error => error.name);
        const second = V.seekToAsync(0.8);
        return [await first, (await second).now];
      });
      assert.deepEqual(race, ['AbortError', 0.8]);
      await video.page.evaluate(() => { window.fail = true; });
      await assert.rejects(video.seek(0.2), /screen.*scene=0.*time=0.200.*timed out/);
      await video.page.evaluate(() => { window.fail = false; });
      assert.ok(b.image.equals((await video.capture(0.8)).image));
      await video.page.evaluate(() => { removeSource(); removeSource(); });
      await video.seek(0.1);
      await video.page.evaluate(() => {
        V.frameSource({ id: 'screen', element: () => document.querySelector('iframe'), prepare: () => { window.replacementPrepared = true; } });
        removeSource();
      });
      await video.seek(0.8);
      assert.equal(await video.page.evaluate(() => window.replacementPrepared), true);
      const portal = await audit.openPage('/demo/', { viewport: { width: 640, height: 360 } });
      assert.equal(portal.viewportSize().width, 640);
      await portal.close();
    });

    await withAuditSession({ projectRoot: root }, async audit => {
      const video = await audit.openVideo('demo', { mode: 'interactive' });
      await video.page.frames()[1].waitForLoadState();
      const frame = await video.seek(0.1);
      assert.equal(frame.isRecord, false);
      assert.equal(frame.now, 0.1);
      await video.page.evaluate(() => {
        const ui = document.createElement('div');
        ui.dataset.videoUi = '1';
        ui.style.cssText = 'position:fixed;inset:0;z-index:9999';
        document.body.append(ui);
      });
      await video.page.mouse.move(20, 20);
      const overUI = (await video.seek(0.1)).pointer;
      assert.ok(overUI.active && overUI.overUI && !overUI.inside);
      await video.page.mouse.move(-10, -10);
      assert.equal((await video.seek(0.1)).pointer.active, false);
      const reported = video.page.waitForEvent('console', { predicate: message => message.text().includes('Preview fixture') });
      await video.page.evaluate(() => {
        V.frameSource({ id: 'preview-error', element: () => document.body, prepare() { throw new Error('Preview fixture'); } });
        V.seekTo(0.4);
      });
      await reported;
      assert.ok(video.issues.some(issue => issue.code === 'FRAME_ERROR' && issue.message.includes('Preview fixture')));
    });

    const output = path.join(root, 'actual.mp4');
    const ffmpeg = resolveFfmpeg();
    const rendered = spawnSync(process.execPath, [path.join(PKG_ROOT, 'tools/render.mjs'), 'demo', output, '--workers', '1', '--no-cache'], {
      cwd: root, encoding: 'utf8', timeout: 90000, env: { ...process.env, VIDEO_PROJECT_ROOT: root, FFMPEG_BIN: ffmpeg },
    });
    assert.equal(rendered.status, 0, rendered.stdout + rendered.stderr);
    const decoded = spawnSync(ffmpeg, ['-loglevel', 'error', '-i', output, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { maxBuffer: 1024 * 1024 });
    assert.equal(decoded.status, 0);
    assert.equal(decoded.stdout.length, 4 * 320 * 180 * 3);
    const pixel = frame => Array.from(decoded.stdout.subarray(frame * 320 * 180 * 3 + 3000, frame * 320 * 180 * 3 + 3003));
    assert.ok(pixel(0)[1] > 100 && pixel(2)[0] > 100 && pixel(2)[1] < 100);
    const completedVideo = fs.readFileSync(output);
    fs.appendFileSync(path.join(dir, 'scenes.js'), '\nwindow.fail = true;\n');
    const failedRender = spawnSync(process.execPath, [path.join(PKG_ROOT, 'tools/render.mjs'), 'demo', output, '--workers', '1', '--no-cache'], {
      cwd: root, encoding: 'utf8', timeout: 90000, env: { ...process.env, VIDEO_PROJECT_ROOT: root, FFMPEG_BIN: ffmpeg },
    });
    assert.notEqual(failedRender.status, 0);
    assert.match(failedRender.stdout + failedRender.stderr, /screen.*timed out/);
    assert.ok(fs.readFileSync(output).equals(completedVideo));
  });
});

test('realtime WebGL iframeSource drops stale frames and cancels on seek/cut', { timeout: 60000 }, async () => {
  await withTempDir('realtime-sources-', async project => {
    const course = path.join(project, 'videos/demo');
    fs.mkdirSync(course, { recursive: true });
    fs.writeFileSync(path.join(course, 'index.html'), `<!doctype html><body>
<script src="../base/js/loading.js"></script><link rel="stylesheet" href="../base/css/base.css">
<script src="../base/js/engine.js"></script><script>
V.config = { width: 320, height: 180, audioSrc: false, bgm: false, ui: { persist: false, livePause: false } };
let host;
const source = V.iframeSource({ id: 'slow-3d', src: 'model.html', element: () => host,
  active: frame => frame.sceneIndex === 0 });
V.scene({ duration: 4, lines: [], build() {
  host = document.createElement('iframe');
  host.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;border:0;pointer-events:none';
  document.getElementById('stage').append(host);
}, update(t, ctx) { source.setState({ time: ctx.frame.now }); } });
V.scene({ duration: 2, lines: [], build() {}, update() {} });
V.boot();
</script></body>`);
    fs.writeFileSync(path.join(course, 'model.html'), `<!doctype html><body style="margin:0">
<canvas width="320" height="180"></canvas><script src="../base/js/frame-client.js"></script><script>
const gl = document.querySelector('canvas').getContext('webgl', { preserveDrawingBuffer: true });
if (!gl) throw new Error('This test requires WebGL');
const stats = window.stats = { started: [], committed: [], canceled: [], inFlight: 0, peak: 0 };
function waitForModel(delay, signal) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { signal.removeEventListener('abort', cancel); resolve(); }, delay);
    function cancel() { clearTimeout(timer); reject(signal.reason); }
    if (signal.aborted) cancel();
    else signal.addEventListener('abort', cancel, { once: true });
  });
}
window.client = VFrameClient.connect({
  async prepare(state, frame, { signal }) {
    if (state.time !== frame.now) throw new Error('Frame does not match submitted state');
    const blocked = Boolean(window.blockRealtime && !frame.precise);
    stats.started.push({ id: frame.id, blocked });
    if (!frame.precise) stats.peak = Math.max(stats.peak, ++stats.inFlight);
    try {
      await waitForModel(blocked ? 10000 : 50, signal);
      if (signal.aborted) throw signal.reason;
      gl.clearColor(frame.now / 4, 0.2, 0.3, 1);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      const pixel = new Uint8Array(4);
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
      stats.committed.push({ id: frame.id, now: frame.now, precise: frame.precise, red: pixel[0] });
    } catch (error) {
      if (signal.aborted) stats.canceled.push(frame.id);
      throw error;
    } finally { if (!frame.precise) stats.inFlight--; }
  }
});
</script></body>`);

    const server = await startVideoServer({ projectRoot: project });
    try {
      await withSharedBrowser(async browser => {
        const page = await browser.newPage({ viewport: { width: 640, height: 360 } });
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        try {
          await page.goto(server.origin + '/demo/');
          await page.waitForFunction(() => window.V?.getFrameState?.() && !document.getElementById('video-loading'));
          await page.locator('#viewport').click();
          await page.waitForFunction(() => V.player.getState().now >= 1.5);
          const playback = await page.evaluate(() => {
            const { stats } = document.querySelector('iframe').contentWindow;
            return {
              frames: stats.committed.filter(frame => !frame.precise),
              peak: stats.peak, now: V.player.getState().now, buffering: V.player.getState().buffering,
            };
          });
          assert.ok(playback.frames.length >= 8);
          assert.equal(playback.peak, 1);
          assert.equal(playback.buffering, false);
          const last = playback.frames.at(-1);
          assert.ok(playback.now - last.now < 0.3);
          assert.ok(last.red > playback.frames[0].red + 35);
          assert.ok(playback.frames.slice(1).every((frame, i) => frame.id > playback.frames[i].id));
          assert.ok(playback.frames.slice(1).some((frame, i) => frame.id > playback.frames[i].id + 1));

          await page.evaluate(() => { document.querySelector('iframe').contentWindow.blockRealtime = true; });
          const inFlight = await page.waitForFunction(() => {
            const child = document.querySelector('iframe').contentWindow;
            const started = child.stats.started.at(-1);
            return started.blocked && child.stats.inFlight && started.id;
          });
          const oldId = await inFlight.jsonValue();
          const target = await page.evaluate(async () => { V.player.pause(); return V.seekToAsync(0.25); });
          const afterSeek = await page.evaluate(() => {
            const { stats, client } = document.querySelector('iframe').contentWindow;
            return { canceled: stats.canceled, frame: stats.committed.at(-1), acknowledged: client.frameId };
          });
          assert.ok(afterSeek.canceled.includes(oldId));
          assert.deepEqual(afterSeek.frame, { id: target.id, now: 0.25, precise: true, red: 16 });
          assert.equal(afterSeek.acknowledged, target.id);

          await page.evaluate(() => { V.player.seek(3.6); V.player.play(); });
          const beforeCut = await page.waitForFunction(() => {
            const child = document.querySelector('iframe').contentWindow;
            const started = child.stats.started.at(-1);
            return started.blocked && child.stats.inFlight && started.id;
          });
          const cutId = await beforeCut.jsonValue();
          await page.waitForFunction(id => {
            const host = document.querySelector('iframe');
            return V.getFrameState().sceneIndex === 1 && host.style.display === 'none' && host.contentWindow.stats.canceled.includes(id);
          }, cutId);
          assert.deepEqual(errors, []);
        } finally { await page.close(); }
      }, { webgl: true });
    } finally { await server.close(); }
  });
});

test('managedSource iframe security, disposal, error preservation and abort cleanup', { timeout: 60000 }, async () => {
  await withTempDir('managed-sources-', async root => {
    const videoDir = path.join(root, 'videos/demo');
    fs.mkdirSync(videoDir, { recursive: true });
    fs.writeFileSync(path.join(videoDir, 'index.html'), '<!doctype html><link rel="stylesheet" href="../base/css/base.css"><style>#controls,#hud,#subs,#start-hint{display:none!important}iframe{width:320px;height:180px;border:0}</style><body><script src="../base/js/engine.js"></script><script>if(!V.environment)V.environment={mode:"record",isRecord:true,pptMode:false}</script><script src="video.config.js"></script><script src="scenes.js"></script><script>V.boot()</script>');
    fs.writeFileSync(path.join(videoDir, 'video.config.js'), 'V.config={width:320,height:180,fps:2,audioSrc:false,bgm:false,ui:{persist:false},sceneScripts:["scenes.js"]};');
    fs.writeFileSync(path.join(videoDir, 'error-probe.html'), '<!doctype html><body><script src="../base/js/engine.js"></script><script>V.getSceneEnergy=()=>0;</script>');
    fs.writeFileSync(path.join(videoDir, 'scenes.js'), `
let host;
const managed=V.iframeSource({id:'screen',src:'child.html',element:()=>host,active:()=>!window.sourceHidden});
V.scene({duration:1,lines:[],build(root){host=document.createElement('iframe');root.append(host);},
update(t){managed.setState({color:t<0.5?'#00dd44':'#ff2255',delay:t<0.5?25:1});}});
`);
    fs.writeFileSync(path.join(videoDir, 'child.html'), `<!doctype html><body style="margin:0"><script src="../base/js/frame-client.js"></script><script>
window.applied=0;
window.initializationFailure=new URLSearchParams(location.search).get('failInit');
addEventListener('message',event=>{
 if(event.data?.type==='prepare')window.lastRequest=event.data;
 if(event.data?.type==='hello' && event.ports[0]) {
  event.ports[0].addEventListener('message',event=>{if(event.data?.type==='prepare')window.lastRequest=event.data;});
 }
});
window.client=VFrameClient.connect({initialize(){
 if(window.initializationFailure==='null')throw null;
 if(window.initializationFailure==='text')throw 'text';
 return new Promise(resolve=>setTimeout(resolve,35));
},async prepare(state,frame,{signal}){
 if('failure' in state)throw state.failure;
 const request=window.lastRequest;
 parent.postMessage({...request,type:'complete',requestId:request.requestId+999,frameId:frame.id},location.origin);
 await new Promise(resolve=>setTimeout(resolve,state.delay));
 if(signal.aborted)throw new DOMException('Cancelled','AbortError');
 document.body.style.background=state.color;window.applied++;
}});
</script>`);

    await withAuditSession({ projectRoot: root }, async audit => {
      const video = await audit.openVideo('demo');
      const green = await video.capture(0.1);
      const red = await video.capture(0.8);
      assert.ok(!green.image.equals(red.image));
      await video.page.evaluate(() => { window.sourceHidden = true; });
      await video.seek(0.8);
      assert.equal(await video.page.locator('iframe').evaluate(el => el.style.display), '');
      await video.page.evaluate(() => { window.sourceHidden = false; });
      const forged = await video.page.evaluate(async () => {
        const pending = V.seekToAsync(0.1);
        const child = document.querySelector('iframe').contentWindow;
        while (child.lastRequest.frame.id !== V.getFrameState().id) await new Promise(resolve => setTimeout(resolve, 1));
        const data = { ...child.lastRequest, type: 'complete', frameId: V.getFrameState().id };
        dispatchEvent(new MessageEvent('message', { source: window, origin: location.origin, data }));
        dispatchEvent(new MessageEvent('message', { source: child, origin: 'https://wrong.invalid', data }));
        await pending;
        return child.document.body.style.background;
      });
      assert.equal(forged, 'rgb(0, 221, 68)');
      assert.ok(green.image.equals((await video.capture(0.1)).image));

      const result = await video.page.evaluate(async () => {
        const old = V.seekToAsync(0.1).catch(error => error.name);
        await new Promise(resolve => setTimeout(resolve, 5));
        const frame = await V.seekToAsync(0.8);
        return [await old, frame.now];
      });
      assert.deepEqual(result, ['AbortError', 0.8]);
      await video.page.waitForTimeout(30);
      const child = video.page.frames()[1];
      assert.equal(await child.evaluate(() => document.body.style.background), 'rgb(255, 34, 85)');
      const count = await child.evaluate(() => applied);
      await video.seek(0.8);
      assert.equal(await child.evaluate(() => applied), count + 1);

      const pageErrors = [];
      video.page.on('pageerror', error => pageErrors.push(error.message));
      const detached = await video.page.evaluate(async () => {
        const listeners = new Set();
        const add = window.addEventListener, remove = window.removeEventListener;
        window.addEventListener = function (type, listener, options) {
          if (type === 'message') listeners.add(listener);
          return add.call(this, type, listener, options);
        };
        window.removeEventListener = function (type, listener, options) {
          if (type === 'message') listeners.delete(listener);
          return remove.call(this, type, listener, options);
        };
        try {
          const frame = document.createElement('iframe');
          document.body.append(frame);
          const source = V.iframeSource({ id: 'detached', src: 'child.html', element: () => frame });
          source.setState({ color: '#123456', delay: 50 });
          await source.ready();
          const abortListeners = new Map();
          const addAbort = AbortSignal.prototype.addEventListener, removeAbort = AbortSignal.prototype.removeEventListener;
          AbortSignal.prototype.addEventListener = function (type, listener, options) {
            if (type === 'abort') {
              if (!abortListeners.has(this)) abortListeners.set(this, new Set());
              abortListeners.get(this).add(listener);
            }
            return addAbort.call(this, type, listener, options);
          };
          AbortSignal.prototype.removeEventListener = function (type, listener, options) {
            if (type === 'abort') abortListeners.get(this)?.delete(listener);
            return removeAbort.call(this, type, listener, options);
          };
          let sendFailure, remainingSignalListeners;
          try {
            source.setState({ callback() {} });
            sendFailure = await V.seekToAsync(0.8).then(() => 'resolved', error => error.cause?.name);
            source.setState({ color: '#123456', delay: 1 });
            await V.seekToAsync(0.8);
            remainingSignalListeners = [...abortListeners].filter(([signal]) => !signal.aborted)
              .reduce((total, [, handlers]) => total + handlers.size, 0);
          } finally {
            AbortSignal.prototype.addEventListener = addAbort;
            AbortSignal.prototype.removeEventListener = removeAbort;
          }
          source.setState({ color: '#123456', delay: 50 });
          const cw = frame.contentWindow;
          const pending = V.seekToAsync(0.1).catch(error => error.name);
          const deadline = performance.now() + 1000;
          while (cw.lastRequest?.frame.id !== V.getFrameState().id) {
            if (performance.now() > deadline) throw new Error('Detached fixture timeout');
            await new Promise(resolve => setTimeout(resolve, 1));
          }
          frame.remove();
          const disposing = source.dispose();
          const sharedDisposal = disposing === source.dispose();
          await disposing;
          return { sendFailure, remainingSignalListeners, pending: await pending, sharedDisposal, remainingListeners: listeners.size };
        } finally { window.addEventListener = add; window.removeEventListener = remove; }
      });
      assert.equal(detached.sendFailure, 'DataCloneError');
      assert.equal(detached.remainingSignalListeners, 0);
      assert.equal(detached.pending, 'AbortError');
      assert.equal(detached.sharedDisposal, true);
      assert.equal(detached.remainingListeners, 0);
      assert.deepEqual(pageErrors, []);
      assert.deepEqual(video.issues, []);

      const errorPage = await audit.openPage('/demo/error-probe.html');
      const errorPageErrors = [];
      errorPage.on('pageerror', error => errorPageErrors.push(error.message));
      const errorValues = await errorPage.evaluate(async () => {
        const results = [];
        V.use({ onFrameError() { throw 'Observer failure'; } });
        for (const value of [null, 'text']) {
          const element = document.createElement('iframe');
          document.body.append(element);
          const source = V.iframeSource({ id: `error-${value}`, src: `child.html?failInit=${value}`, element: () => element,
            readyTimeoutMs: 1000, timeoutMs: 1000 });
          const initialization = await source.ready().then(() => 'resolved', error => error.message);
          element.contentWindow.initializationFailure = false;
          await source.retry();
          source.setState({ failure: value });
          const frame = V._frameRuntime.begin({ start: 0 }, 0, 0, 0, 0, { isRecord: true });
          const preparation = await V._frameRuntime.prepare(frame).then(() => 'resolved', error => error.message);
          source.setState({ color: '#123456', delay: 1 });
          const recovered = V._frameRuntime.begin({ start: 0 }, 0, 1, 1, 0, { isRecord: true });
          await V._frameRuntime.prepare(recovered);
          results.push({ value, initialization, preparation, recovered: element.contentWindow.client.frameId === recovered.id });
          await source.dispose();
          element.remove();
        }
        return results;
      });
      for (const result of errorValues) {
        assert.ok(result.initialization.endsWith(String(result.value)));
        assert.ok(result.preparation.endsWith(String(result.value)));
        assert.equal(result.recovered, true);
      }
      assert.deepEqual(errorPageErrors, []);
      await errorPage.close();
    });
  });
});

async function checkConsumedInputEvents(root, browser, port) {
  const dir = path.join(root, 'videos/consumed-input');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'index.html'), '<!doctype html><html><head><link rel="stylesheet" href="../base/css/base.css"></head><body><script src="../base/js/engine.js"></script><script src="video.config.js"></script><script src="scenes.js"></script><script>V.boot();</script></body></html>');
  fs.writeFileSync(path.join(dir, 'video.config.js'), 'V.config={width:640,height:360,audioSrc:false,bgm:false,ppt:true,ui:{hud:false,persist:false,livePause:false},sceneScripts:["scenes.js"]};');
  fs.writeFileSync(path.join(dir, 'scenes.js'), `for(let i=0;i<3;i++)V.scene({title:'Widget '+i,duration:10,lines:[],build(root){
const widget=V.u.interactive(V.u.h('div',{id:'input-widget',tabindex:'0',role:'listbox',style:'position:absolute;inset:40px;background:white;color:black'},'Component input'),{
keydown(e){if(['ArrowRight','/',' ','Escape'].includes(e.key)){e.preventDefault();this.dataset.handled=e.key;}},
wheel(e){e.preventDefault();this.dataset.wheeled='yes';}
});root.append(widget);},update(){}});`);
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  try {
    for (const mode of ['video', 'ppt']) {
      await page.goto(`http://127.0.0.1:${port}/consumed-input/${mode === 'ppt' ? '?ppt=1' : ''}`, { waitUntil: 'networkidle' });
      await page.waitForFunction(() => window.__video);
      const before = await page.evaluate(() => ({ now: __video.getSyncState().now, page: __video.page }));
      await page.locator('#input-widget').focus();
      for (const key of ['ArrowRight', 'Space']) {
        await page.keyboard.press(key);
        const after = await page.evaluate(() => ({ now: __video.getSyncState().now, page: __video.page, playing: __video.getSyncState().playing }));
        assert.equal(after.now, before.now);
        assert.equal(after.page, before.page);
        assert.equal(after.playing, false);
      }
      await page.keyboard.press('/');
      assert.equal(await page.evaluate(() => document.activeElement.id), 'input-widget');
      await page.evaluate(() => V._playerCtl.setOpenMenu('chap'));
      await page.keyboard.press('Escape');
      assert.equal(await page.evaluate(() => document.getElementById('controls').dataset.menu), 'chap');
      await page.evaluate(() => { V._playerCtl.setOpenMenu(''); document.activeElement.blur(); });
      await page.keyboard.press('/');
      assert.equal(await page.evaluate(() => document.activeElement.tagName), 'INPUT');
      await page.keyboard.press('Escape');
      await page.keyboard.press('ArrowRight');
      const navigated = await page.evaluate(() => ({ now: __video.getSyncState().now, page: __video.page }));
      if (mode === 'video') {
        assert.ok(Math.abs(navigated.now - before.now - 5) < 0.001);
      } else {
        assert.equal(navigated.page, 2);
        await page.evaluate(() => { __video.goToPage(1); window.__wheelTarget = document.getElementById('input-widget'); });
        const box = await page.locator('#input-widget').boundingBox();
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        await page.mouse.wheel(0, 120);
        await page.waitForFunction(() => window.__wheelTarget.dataset.wheeled === 'yes');
        assert.equal(await page.evaluate(() => __video.page), 1);
        const stage = await page.locator('#stage').boundingBox();
        await page.mouse.move(stage.x + 5, stage.y + 5);
        await page.mouse.wheel(0, 120);
        await page.waitForFunction(() => window.__video.page === 2);
      }
    }
  } finally { await page.close(); }
}

async function checkPersistentLayerFrameContext(root, browser, port) {
  const dir = path.join(root, 'videos/layer-frame-context');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'index.html'), '<!doctype html><html><head><link rel="stylesheet" href="../base/css/base.css"></head><body><script src="../base/js/engine.js"></script><script src="video.config.js"></script><script src="scenes.js"></script><script>V.boot();</script></body></html>');
  fs.writeFileSync(path.join(dir, 'video.config.js'), 'V.config={width:320,height:180,audioSrc:false,bgm:false,transitionDur:0,ui:{hud:false},sceneScripts:["scenes.js"]};');
  fs.writeFileSync(path.join(dir, 'scenes.js'), `function frameState(x,sc,si){return{tone:20+x.clock*50+si*30,clock:x.clock,alive:x.alive,sceneClock:x.sceneClock,dur:x.dur};}
V.layer({id:'context',prop:'host',blendDur:0.5,zIndex:50,create(){},update(st,info){info.el.style.background='rgb('+Math.round(st.tone)+',0,0)';window.__layerPrevious={...info.prev};}});
for(let i=0;i<3;i++)V.scene({duration:1,lines:[],host:frameState,build(){},update(){}});`);
  const page = await browser.newPage({ viewport: { width: 320, height: 180 } });
  try {
    for (const [target, prior] of [[1.1, 0.8], [2.1, 1.8]]) {
      await page.goto(`http://127.0.0.1:${port}/layer-frame-context/?record=1`, { waitUntil: 'networkidle' });
      await page.waitForFunction(() => window.V?.seekToAsync);
      await page.evaluate(t => V.seekToAsync(t), target);
      const direct = await page.evaluate(() => window.__layerPrevious);
      const first = await page.screenshot();
      await page.evaluate(async ({ prior, target }) => { await V.seekToAsync(prior); await V.seekToAsync(target); }, { prior, target });
      assert.deepEqual(await page.evaluate(() => window.__layerPrevious), direct);
      assert.ok(first.equals(await page.screenshot()));
      assert.equal(direct.clock, target);
      assert.equal(direct.alive, target);
      assert.ok(Math.abs(direct.sceneClock - 1.1) < 0.000001);
    }
    const resized = await page.evaluate(async () => {
      V.scenes[0]._explicitDuration = 1.4;
      V.layout();
      await V.seekToAsync(V.scenes[1].start + 0.1);
      return { actual: window.__layerPrevious.dur, expected: V.scenes[0].duration };
    });
    assert.equal(resized.actual, resized.expected);
  } finally { await page.close(); }
}

async function checkPausedVideoMetadata(root, browser, port) {
  const dir = path.join(root, 'videos/paused-video-metadata');
  fs.mkdirSync(dir, { recursive: true });
  createVideoBoundaryClip(path.join(dir, 'assets/boundary.mp4'));
  fs.writeFileSync(path.join(dir, 'index.html'), '<!doctype html><html><head><link rel="stylesheet" href="../base/css/base.css"><style>#controls,#osd,#start-hint{display:none!important}</style></head><body><script src="../base/js/engine.js"></script><script src="video.config.js"></script><script src="scenes.js"></script><script>V.boot();</script></body></html>');
  fs.writeFileSync(path.join(dir, 'video.config.js'), 'V.config={width:320,height:180,audioSrc:false,bgm:false,sceneScripts:["scenes.js"],ui:{persist:false,livePause:false,hud:false}};');
  fs.writeFileSync(path.join(dir, 'scenes.js'), 'V.scene({duration:1,lines:[],build(){},update(){}});V.scene({duration:3,lines:[],build(root){this.clip=V.u.videoClip("assets/boundary.mp4",{loop:new URLSearchParams(location.search).has("loop"),style:{width:"320px",height:"180px"}});root.append(this.clip);},update(t){V.u.syncVideoClip(this.clip,t);}});');
  for (const action of [
    { lt: 0.6, loop: false, expected: 0.6, pause: false },
    { lt: 2.5, loop: false, expected: 0.99, pause: false },
    { lt: 2.5, loop: true, expected: 0.5, pause: false },
    { lt: 0.6, loop: false, pause: true },
  ]) {
    const page = await browser.newPage({ viewport: { width: 320, height: 180 } });
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    try {
      await page.route('**/boundary.mp4', async route => { await gate; await route.continue(); });
      await page.goto(`http://127.0.0.1:${port}/paused-video-metadata/${action.loop ? '?loop=1' : ''}`, { waitUntil: 'networkidle' });
      await page.waitForFunction(() => window.__video);
      const requested = page.waitForRequest('**/boundary.mp4', { timeout: 10000 });
      await page.evaluate(t => __video.seek(t), 1 + action.lt);
      await requested;
      if (action.pause) {
        await page.evaluate(() => __video.play());
        await page.waitForFunction(() => !document.querySelector('video').paused);
        await page.evaluate(() => __video.pause());
      }
      const at = await page.evaluate(() => __video.getSyncState().now);
      release();
      await page.waitForFunction(() => { const v = document.querySelector('video'); return v.readyState >= 2 && !v.seeking; });
      const loaded = await page.locator('video').evaluate(v => ({ time: v.currentTime, paused: v.paused }));
      assert.ok(Math.abs(loaded.time - (action.expected ?? (at - 1))) < 0.000001);
      assert.equal(loaded.paused, true);
      const ordinary = await page.locator('video').screenshot();
      await page.evaluate(t => V.seekToAsync(t), at);
      assert.ok(ordinary.equals(await page.locator('video').screenshot()));
    } finally { release(); await page.close(); }
  }
}

async function checkAsyncVideoFrameReadiness(root, browser, port) {
  const assetDir = path.join(root, 'slow-video-assets');
  createSampleMp4(path.join(assetDir, 'clip.mp4'));
  const slow = createVideoHttpServer({ videosDir: assetDir });
  const serveAsset = slow.listeners('request')[0];
  slow.removeAllListeners('request');
  slow.on('request', (req, res) => {
    const timer = setTimeout(() => serveAsset.call(slow, req, res), 250);
    res.once('close', () => clearTimeout(timer));
  });
  await new Promise(resolve => slow.listen(0, '127.0.0.1', resolve));
  const id = 'delayed-video';
  const dir = path.join(root, 'videos', id);
  fs.mkdirSync(path.join(dir, 'js'), { recursive: true });
  createVideoBoundaryClip(path.join(dir, 'assets/boundary.mp4'));
  fs.writeFileSync(path.join(dir, 'index.html'), '<!doctype html><html><head><link rel="stylesheet" href="../base/css/base.css"></head><body><script src="../base/js/engine.js"></script><script src="video.config.js"></script><script src="js/scenes.js"></script><script>V.boot();</script></body></html>');
  fs.writeFileSync(path.join(dir, 'video.config.js'), 'V.config={width:320,height:180,fps:4,audioSrc:false,bgm:false,ui:{hud:false},sceneScripts:["js/scenes.js"]};');
  const goodSrc = `http://127.0.0.1:${slow.address().port}/clip.mp4`;
  const badSrc = `http://127.0.0.1:${port}/${id}/missing.mp4`;
  const precisionSrc = `http://127.0.0.1:${port}/${id}/assets/boundary.mp4`;
  fs.writeFileSync(path.join(dir, 'js/scenes.js'), `V.scene({duration:1,lines:[],build(root){root.textContent='First';},update(){}});
V.scene({duration:3,lines:[],build(root){const params=new URLSearchParams(location.search);const src=params.has('broken')?${JSON.stringify(badSrc)}:(params.has('precision')?${JSON.stringify(precisionSrc)}:${JSON.stringify(goodSrc)});this.clip=V.u.videoClip(src,{loop:params.has('loop'),style:{width:'320px',height:'180px'}});root.append(this.clip);},update(t){V.u.syncVideoClip(this.clip,t);}});`);
  const page = await browser.newPage({ viewport: { width: 320, height: 180 } });
  try {
    await page.goto(`http://127.0.0.1:${port}/${id}/?record=1`, { waitUntil: 'networkidle' });
    await page.waitForFunction(() => window.V?.seekToAsync);
    const state = await page.evaluate(async () => {
      await V.seekToAsync(V.scenes[1].start + 0.6);
      const v = document.querySelector('video');
      return { ready: v.readyState, seeking: v.seeking, time: v.currentTime, target: v._vclip.targetTime };
    });
    assert.ok(state.ready >= 2 && !state.seeking);
    assert.ok(Math.abs(state.time - state.target) < 0.008);
    const first = await page.screenshot();
    await page.evaluate(() => V.seekToAsync(V.scenes[1].start + 0.6));
    assert.ok(first.equals(await page.screenshot()));
    const dataWait = await page.evaluate(async () => {
      const v = document.querySelector('video');
      let ready = 1;
      Object.defineProperty(v, 'readyState', { configurable: true, get: () => ready });
      const timer = setTimeout(() => { ready = 2; v.dispatchEvent(new Event('loadeddata')); }, 120);
      const start = performance.now();
      try { await V.seekToAsync(V.scenes[1].start + 0.6); return performance.now() - start; }
      finally { clearTimeout(timer); delete v.readyState; }
    });
    assert.ok(dataWait >= 80);
    for (const loop of [false, true]) {
      await page.goto(`http://127.0.0.1:${port}/${id}/?record=1${loop ? '&loop=1' : ''}`, { waitUntil: 'networkidle' });
      await page.waitForFunction(() => window.V?.seekToAsync);
      const end = await page.evaluate(async () => {
        await V.seekToAsync(V.scenes[1].start + 2.5);
        const v = document.querySelector('video');
        return { time: v.currentTime, target: v._vclip.targetTime, duration: v.duration };
      });
      const expected = loop ? 2.5 % end.duration : end.duration - 0.01;
      assert.ok(Math.abs(end.time - expected) < 0.008);
      assert.ok(Math.abs(end.time - end.target) < 0.008);
    }
    await page.goto(`http://127.0.0.1:${port}/${id}/?record=1&broken=1`, { waitUntil: 'networkidle' });
    await page.waitForFunction(() => window.V?.seekToAsync);
    await assert.rejects(page.evaluate(() => V.seekToAsync(V.scenes[1].start + 0.6)), /embedded video/i);
    await page.goto(`http://127.0.0.1:${port}/${id}/?broken=1`, { waitUntil: 'networkidle' });
    await page.waitForFunction(() => window.V?.seekToAsync);
    await page.evaluate(() => V.seekToAsync(V.scenes[1].start + 0.6));

    // 视频精确帧边界 seek
    await page.goto(`http://127.0.0.1:${port}/${id}/?record=1&precision=1`, { waitUntil: 'networkidle' });
    await page.waitForFunction(() => window.V?.seekToAsync);
    await page.evaluate(() => V.seekToAsync(V.scenes[1].start + 0.499));
    const before = await page.locator('video').screenshot();
    await page.evaluate(() => V.seekToAsync(V.scenes[1].start + 0.501));
    assert.ok(Math.abs((await page.locator('video').evaluate(v => v.currentTime)) - 0.501) < 0.00001);
    assert.ok(!before.equals(await page.locator('video').screenshot()));
    await page.evaluate(() => V.seekToAsync(V.scenes[1].start + 0.499));
    assert.ok(before.equals(await page.locator('video').screenshot()));
  } finally {
    await page.close();
    slow.closeAllConnections();
    await new Promise(resolve => slow.close(resolve));
  }
}

async function checkSceneAndShadowImageReadiness(root, browser, port) {
  const completed = new Set();
  const requested = new Set();
  const assets = http.createServer((req, res) => {
    requested.add(req.url);
    const timer = setTimeout(() => {
      const color = (req.url.includes('later') || req.url.includes('green')) ? 'green' : 'red';
      res.writeHead(200, { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'public, max-age=3600' });
      res.end(`<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180"><rect width="320" height="180" fill="${color}"/></svg>`);
      completed.add(req.url);
    }, 50);
    res.once('close', () => clearTimeout(timer));
  });
  await new Promise(resolve => assets.listen(0, '127.0.0.1', resolve));
  const assetPort = assets.address().port;
  try {
    const cssDir = path.join(root, 'videos/css-image-readiness');
    fs.mkdirSync(path.join(cssDir, 'js'), { recursive: true });
    fs.writeFileSync(path.join(cssDir, 'index.html'), '<!doctype html><html><head><link rel="stylesheet" href="../base/css/base.css"><style>.probe,.probe::before{position:absolute;inset:0;background-image:var(--probe-image);background-size:cover}.probe.as-pseudo{background-image:none}.probe.as-pseudo::before{content:""}</style></head><body><script src="../base/js/engine.js"></script><script src="video.config.js"></script><script src="js/scenes.js"></script><script>V.boot();</script></body></html>');
    fs.writeFileSync(path.join(cssDir, 'video.config.js'), 'V.config={width:320,height:180,fps:4,audioSrc:false,bgm:false,ui:{hud:false},sceneScripts:["js/scenes.js"]};');
    fs.writeFileSync(path.join(cssDir, 'js/scenes.js'), `V.scene({duration:1,lines:[],build(){},update(){}});
V.scene({duration:2,lines:[],build(root){
  this.mode=new URLSearchParams(location.search).get('image')||'element';
  if(this.mode==='svg'){
    const svg=V.u.svg('<image width="320" height="180"/>','width="320" height="180"');
    this.probe=svg.querySelector('image');root.append(svg);
  }else{
    this.probe=V.u.h(this.mode==='html'?'img':'div',{class:'probe'+(this.mode==='pseudo'?' as-pseudo':'')});root.append(this.probe);
  }
  if(['stylesheet','adopted'].includes(this.mode)){
    if(this.mode==='adopted'){
      this.sheet=new CSSStyleSheet();document.adoptedStyleSheets=[...document.adoptedStyleSheets,this.sheet];
    }else{
      const style=document.createElement('style');document.head.append(style);this.sheet=style.sheet;
    }
    this.sheet.insertRule('.probe{background-image:none}');
  }
  if(!this.sheet){
    const hidden=V.u.h('div',{style:{display:'none'}});
    hidden.append(V.u.h('div',{style:{backgroundImage:'url("http://127.0.0.1:${assetPort}/'+this.mode+'/unused.svg")'}}));
    root.append(hidden);
  }
},update(t){
  const prefix='http://127.0.0.1:${assetPort}/'+this.mode+'/';
  const src=t>=0.5?'later(green).svg':'initial(red).svg';
  if(this.mode==='svg'){this.probe.setAttribute('href',prefix+src);return;}
  if(this.mode==='html'){this.probe.src=prefix+src;return;}
  if(this.sheet){this.sheet.cssRules[0].style.backgroundImage='url("'+prefix+src+'"),url("'+prefix+'layer.svg")';return;}
  this.probe.style.setProperty('--probe-image','url("'+prefix+src+'"), url("'+prefix+'layer.svg")');
}});`);

    const shadowDir = path.join(root, 'videos/shadow-image-readiness');
    fs.mkdirSync(shadowDir, { recursive: true });
    fs.writeFileSync(path.join(shadowDir, 'index.html'), '<!doctype html><html><head><link rel="stylesheet" href="../base/css/base.css"><style>#controls,#osd,#start-hint,#subs{display:none!important}</style></head><body><script src="../base/js/engine.js"></script><script src="video.config.js"></script><script src="scenes.js"></script><script>V.boot()</script></body></html>');
    fs.writeFileSync(path.join(shadowDir, 'video.config.js'), 'V.config={width:320,height:180,audioSrc:false,bgm:false,ui:{hud:false,livePause:false},sceneScripts:["scenes.js"]};');
    fs.writeFileSync(path.join(shadowDir, 'scenes.js'), `V.scene({duration:1,lines:[],build(){},update(){}});
V.scene({duration:2,lines:[],build(root){
  this.mode=new URLSearchParams(location.search).get('image');
  const host=V.u.h('div',{style:{position:'absolute',inset:'0',background:'black'}});root.append(host);
  let shadow=host.attachShadow({mode:'open'});
  if(this.mode==='nested'){
    const nested=V.u.h('div',{style:{position:'absolute',inset:'0'}});shadow.append(nested);
    shadow=nested.attachShadow({mode:'open'});
  }
  shadow.append(V.u.h('style',null,'.probe{position:absolute;inset:0;width:320px;height:180px;background-size:cover}.probe.pseudo::before{content:"";position:absolute;inset:0;background-image:var(--image);background-size:cover}'));
  if(this.mode==='svg'){
    const svg=V.u.svg('<image width="320" height="180"/>','class="probe" width="320" height="180"');
    this.probe=svg.querySelector('image');shadow.append(svg);
  }else{
    this.probe=V.u.h(['html','nested'].includes(this.mode)?'img':'div',{class:'probe '+this.mode});
    shadow.append(this.probe);
  }
  const hidden=V.u.h('div',{style:{display:'none'}});
  hidden.append(V.u.h('div',{style:{backgroundImage:'url("http://127.0.0.1:${assetPort}/shadow-'+this.mode+'/unused.svg")'}}));
  shadow.append(hidden);
},update(t){
  const src='http://127.0.0.1:${assetPort}/shadow-'+this.mode+'/'+(t>=0.5?'green':'red')+'.svg';
  if(this.mode==='svg'){this.probe.setAttribute('href',src);return;}
  if(['html','nested'].includes(this.mode)){this.probe.src=src;return;}
  this.probe.style.setProperty('--image','url("'+src+'")');
  if(this.mode==='css')this.probe.style.backgroundImage='var(--image)';
}});`);

    const page = await browser.newPage({ viewport: { width: 320, height: 180 } });
    try {
      for (const mode of ['element', 'pseudo', 'html', 'svg', 'stylesheet', 'adopted']) {
        await page.goto(`http://127.0.0.1:${port}/css-image-readiness/?record=1&image=${mode}`, { waitUntil: 'networkidle' });
        await page.waitForFunction(() => window.V?.seekToAsync);
        await page.evaluate(() => V.seekToAsync(V.scenes[1].start + 0.4));
        const files = ['html', 'svg'].includes(mode) ? ['initial(red).svg'] : ['initial(red).svg', 'layer.svg'];
        for (const file of files) assert.ok(completed.has(`/${mode}/${file}`));
        assert.equal(requested.has(`/${mode}/unused.svg`), false);
        const first = await page.screenshot();
        await page.evaluate(() => V.seekToAsync(V.scenes[1].start + 0.6));
        assert.ok(completed.has(`/${mode}/later(green).svg`));
        assert.ok(!first.equals(await page.screenshot()));
        await page.evaluate(() => V.seekToAsync(V.scenes[1].start + 0.4));
        assert.ok(first.equals(await page.screenshot()));
      }
      for (const mode of ['html', 'svg', 'css', 'pseudo', 'nested']) {
        await page.goto(`http://127.0.0.1:${port}/shadow-image-readiness/?record=1&image=${mode}`, { waitUntil: 'networkidle' });
        await page.waitForFunction(() => window.V?.seekToAsync);
        await page.evaluate(() => V.seekToAsync(V.scenes[1].start + 0.4));
        assert.ok(completed.has(`/shadow-${mode}/red.svg`));
        const first = await page.screenshot();
        await page.evaluate(() => V.seekToAsync(V.scenes[1].start + 0.6));
        assert.ok(completed.has(`/shadow-${mode}/green.svg`));
        assert.ok(!first.equals(await page.screenshot()));
        await page.evaluate(() => V.seekToAsync(V.scenes[1].start + 0.4));
        assert.ok(first.equals(await page.screenshot()));
        assert.equal(requested.has(`/shadow-${mode}/unused.svg`), false);
      }
    } finally { await page.close(); }
  } finally {
    assets.closeAllConnections();
    await new Promise(resolve => assets.close(resolve));
  }
}

async function withEphemeralServer(fn) {
  await withTempDir('frame-readiness-', async root => {
    fs.mkdirSync(path.join(root, 'videos'), { recursive: true });
    const { srv, port } = await startEphemeralVideoServer({ videosDir: path.join(root, 'videos') });
    try {
      await withSharedBrowser(browser => fn(root, browser, port));
    } finally {
      srv.closeAllConnections();
      await new Promise(resolve => srv.close(resolve));
    }
  });
}

test('consumed input events, persistent layer frameContext and paused video metadata', { timeout: 60000 }, async () => {
  await withEphemeralServer(async (root, browser, port) => {
    await checkConsumedInputEvents(root, browser, port);
    await checkPersistentLayerFrameContext(root, browser, port);
    await checkPausedVideoMetadata(root, browser, port);
  });
});

test('async video frame readiness, loop bounds and precision seek', { timeout: 60000 }, async () => {
  await withEphemeralServer(checkAsyncVideoFrameReadiness);
});

test('scene and shadow DOM image readiness across CSS, SVG and adopted stylesheets', { timeout: 60000 }, async () => {
  await withEphemeralServer(checkSceneAndShadowImageReadiness);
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

test('iframeSource initialize streams step progress to loading overlay and playback snapshot', { timeout: 60000 }, async () => {
  await withTempDir('source-progress-', async root => {
    const dir = path.join(root, 'videos/demo');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'index.html'), '<!doctype html><link rel="stylesheet" href="../base/css/base.css"><body><script src="../base/js/loading.js"></script><script src="../base/js/engine.js"></script><script src="scenes.js"></script><script>V.boot()</script>');
    fs.writeFileSync(path.join(dir, 'child.html'), `<!doctype html><body><script src="../base/js/frame-client.js"></script><script>
      const step = new URLSearchParams(location.search).get('label') || 'meshes';
      VFrameClient.connect({
        async initialize({ runSteps, reportProgress }) {
          await runSteps([1, 2, 3], async (_item, idx) => {
            reportProgress((idx + 1) / 3, step);
            await new Promise(resolve => setTimeout(resolve, idx === 1 ? 140 : 20));
          }, { budgetMs: 0.001 });
        },
        prepare() {},
      });
    </script>`);
    fs.writeFileSync(path.join(dir, 'scenes.js'), `
      window.__loadingEvents = [];
      const statusObserver = new MutationObserver(() => {
        const el = document.getElementById('video-loading');
        const st = el?.querySelector('[data-loading-status], [role="status"]');
        const bar = el?.querySelector('[data-loading-bar], [role="progressbar"]');
        if (el) window.__loadingEvents.push({
          text: st?.textContent || '',
          mode: el.dataset.progressMode,
          pct: el.style.getPropertyValue('--vl-progress'),
          now: bar?.getAttribute('aria-valuenow'),
        });
      });
      statusObserver.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true });
      V.config = { width: 320, height: 180, fps: 4, audioSrc: false, bgm: false, ui: { persist: false, livePause: false, controlsMode: 'external' } };
      let bootHost, lazyHost;
      window.bootSource = V.iframeSource({ id: 'boot-3d', src: 'child.html?label=boot-meshes', element: () => bootHost, startup: true });
      window.lazySource = V.iframeSource({ id: 'lazy-3d', src: 'child.html?label=scene-shaders', element: () => lazyHost, active: f => f.sceneIndex === 1 });
      V.scene({ id: 's0', title: 'S0', duration: 1, lines: [], build(root) { bootHost = document.createElement('iframe'); root.appendChild(bootHost); }, update(t) { bootSource.setState({ t }); } });
      V.scene({ id: 's1', title: 'S1', duration: 1, lines: [], build(root) { lazyHost = document.createElement('iframe'); root.appendChild(lazyHost); }, update(t) { lazySource.setState({ t }); } });
    `);
    fs.writeFileSync(path.join(dir, 'custom.html'), `<!doctype html><body>
      <div id="video-loading"><span data-loading-status>Preparing...</span><div data-loading-bar role="progressbar"></div><button type="button" data-loading-retry>Retry</button></div>
      <script src="../base/js/loading.js"></script><link rel="stylesheet" href="../base/css/base.css"><script src="../base/js/engine.js"></script><script src="scenes.js"></script><script>V.boot()</script>
    </body>`);
    const server = await startVideoServer({ projectRoot: root });
    try {
      await withSharedBrowser(async browser => {
        const page = await browser.newPage({ viewport: { width: 480, height: 320 } });
        try {
          await page.goto(`${server.origin}/demo/?controls=external`);
          const progressSeen = await page.evaluate(async () => {
            const p = await V.whenPlayerReady();
            const snapshots = [];
            const bufStates = [];
            const bufEl = document.getElementById('buffering-status');
            const bufObs = new MutationObserver(() => {
              if (bufEl.dataset.hasProgress === '1') bufStates.push(bufEl.style.getPropertyValue('--buf-progress'));
            });
            bufObs.observe(bufEl, { attributes: true, attributeFilter: ['data-has-progress', 'style'] });
            const stop = p.playback.subscribe(st => {
              if (st.loadingProgress !== null) snapshots.push({ progress: st.loadingProgress, label: st.loadingLabel, buffering: st.buffering });
            });
            V.player.chapters.select(1);
            await new Promise(resolve => {
              const timer = setInterval(() => { if (window.lazySource?.status === 'ready') { clearInterval(timer); resolve(); } }, 20);
            });
            await new Promise(resolve => setTimeout(resolve, 40));
            stop();
            bufObs.disconnect();
            return {
              loadingEvents: window.__loadingEvents,
              snapshots,
              bufStates,
              finalHasProgress: bufEl.dataset.hasProgress || null,
              finalPlayback: p.playback.getSnapshot(),
            };
          });
          assert.ok(progressSeen.loadingEvents.some(e => e.mode === 'determinate' && /\d+%/.test(e.pct) && e.now && e.text.includes('boot-meshes')));
          assert.ok(progressSeen.snapshots.some(s => s.buffering === true && s.label === 'scene-shaders' && s.progress > 0));
          assert.ok(progressSeen.bufStates.some(v => /^\d+%$/.test(v)));
          assert.equal(progressSeen.finalHasProgress, null);
          assert.equal(progressSeen.finalPlayback.loadingProgress, null);
          assert.equal(progressSeen.finalPlayback.loadingLabel, null);

          await page.goto(`${server.origin}/demo/custom.html`);
          const customResult = await page.evaluate(async () => {
            await V.whenPlayerReady();
            return {
              hasDefaultStyle: Boolean(document.getElementById('video-loading-default-style')),
              events: window.__loadingEvents,
            };
          });
          assert.equal(customResult.hasDefaultStyle, false);
          assert.ok(customResult.events.some(e => e.mode === 'determinate' && /\d+%/.test(e.pct) && e.text.includes('boot-meshes')));
        } finally { await page.close(); }
      });
    } finally { await server.close(); }
  });
});
