// 交互事件、跨幕图层与精确帧的音视频和图片就绪
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { PKG_ROOT, resolveFfmpeg } from '../../tools/lib/paths.mjs';
import { createVideoHttpServer, startEphemeralVideoServer } from '../../tools/lib/http-static.mjs';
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
