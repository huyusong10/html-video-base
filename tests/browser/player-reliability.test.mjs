// 播放器启动加载、重试恢复、音频缓冲/拖拽、无闪屏 seek、键盘焦点、自动隐藏、风格写节流与导航 API 测试
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { PKG_ROOT, resolveFfmpeg } from '../../tools/lib/paths.mjs';
import { withAuditSession } from '../../tools/audit-session.mjs';
import { withTempDir, makeSilenceWav } from '../helpers/temp-dir.mjs';
import { withSharedBrowser } from '../helpers/browser-pool.mjs';

function setupReliabilityFixtures(root, { withMedia = false } = {}) {
  const dir = path.join(root, 'videos/demo');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'index.html'), '<!doctype html><link rel="stylesheet" href="../base/css/base.css"><body><script src="../base/js/engine.js"></script><script src="video.config.js"></script><script src="scenes.js"></script><script>V.boot()</script>');
  fs.writeFileSync(path.join(dir, 'video.config.js'), 'V.config={ppt:true,homeUrl:"/",width:320,height:180,audioSrc:false,bgm:false,ui:{persist:false,livePause:false},sceneScripts:["scenes.js"]};');
  fs.writeFileSync(path.join(dir, 'scenes.js'), `
window.choice=V.manualState({enabled:frame=>!frame.playing});
window.seekChoice=V.manualState({resetOn:['seek']});
V.use({onPlay(){window.playFrame=V.getFrameState().playing;},onPause(){window.pauseFrame=V.getFrameState().playing;},
onSeek(time){window.seekEvent={time,now:V.player.getState().now};}});
for(let i=0;i<2;i++) V.scene({id:'scene-'+i,duration:4,lines:[],build(){},
update(t,x){window.drawn=seekChoice.resolve('automatic',x.frame);}});
`);

  fs.writeFileSync(path.join(root, 'videos/blank.html'), '<!doctype html><body>Test setup</body>');
  const loadingDir = path.join(root, 'videos/loading');
  fs.mkdirSync(loadingDir);
  fs.writeFileSync(path.join(loadingDir, 'index.html'), `<!doctype html><html lang="zh-CN"><body>
  <script src="../base/js/loading.js"></script><link rel="stylesheet" href="../base/css/base.css">
  <script src="../base/js/engine.js"></script><script src="../demo/video.config.js"></script>
  <script src="../demo/scenes.js"></script>
  <script>
    const startup = new URLSearchParams(location.search);
    if (startup.has('startup-audio')) V.config.audioSrc = '../audio/assets/delayed.wav';
    const source = V.managedSource({ id:'demo-visual', element:()=>document.getElementById('stage'),
      active:frame=>frame.sceneIndex===1, timeoutMs:80,
      startup: startup.has('startup-source'),
      async initialize({signal}) {
        window.loadingOpacityAtInit = getComputedStyle(document.getElementById('buffering-status')).opacity;
        const response = await fetch('visual.txt', {signal});
        if (!response.ok) throw new Error('Visual unavailable');
      },
      prepare(state, frame) {
        if (window.prepareBlocked) return new Promise(() => {});
        window.preparedVisualFrame = frame.id;
      },
    });
    source.setState({});
    V.use({onStart(){window.playerStartedAt=performance.now();}});
    V.boot();
  </script>
`);

  const audioDir = path.join(root, 'videos/audio');
  fs.mkdirSync(path.join(audioDir, 'assets'), { recursive: true });
  fs.writeFileSync(path.join(audioDir, 'index.html'), '<!doctype html><link rel="stylesheet" href="../base/css/base.css"><body><script src="../base/js/engine.js"></script><script src="video.config.js"></script><script>V.boot()</script>');
  fs.writeFileSync(path.join(audioDir, 'video.config.js'), `
V.config={audioSrc:'assets/delayed.wav',bgm:false,ui:{persist:false}};
window.starts=[];
const NativeAudio=Audio;
window.Audio=function(...args){const audio=new NativeAudio(...args);window.testAudio=audio;audio.addEventListener('playing',()=>starts.push(audio.currentTime));return audio;};
V.scene({duration:8,lines:[],build(){},update(){}});
`);
  fs.writeFileSync(path.join(audioDir, 'assets/delayed.wav'), makeSilenceWav(8));

  const media = path.join(root, 'videos/startup-media');
  fs.mkdirSync(media);
  fs.writeFileSync(path.join(media, 'asset.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64" fill="blue"/></svg>');
  if (withMedia) {
    const movie = spawnSync(resolveFfmpeg(PKG_ROOT), [
      '-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=blue:s=64x64:r=8:d=1',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', path.join(media, 'asset.mp4'),
    ], { encoding: 'utf8', timeout: 15000 });
    assert.equal(movie.status, 0, movie.error?.message || movie.stderr);
  }
  fs.writeFileSync(path.join(media, 'index.html'), `<!doctype html><html lang="zh-CN"><body>
<script src="../base/js/loading.js"></script><link rel="stylesheet" href="../base/css/base.css">
<script src="../base/js/engine.js"></script><script>
V.config = {width:320,height:180,audioSrc:false,bgm:false,ui:{livePause:false,persist:false}};
const mode = new URLSearchParams(location.search).get('mode');
V.scene({duration:2,lines:[],build(root){
  const media = {
    image: '<img src="asset.svg" loading="lazy" width="64" height="64">',
    svg: '<svg width="64" height="64"><image href="asset.svg" width="64" height="64"></image></svg>',
    css: '<div style="width:64px;height:64px;background-image:url(asset.svg)"></div>',
    video: '<video muted preload="none" width="64" height="64"><source src="missing-movie.mp4"><source src="asset.mp4"></video>',
  };
  root.innerHTML = '<div style="display:none"><img src="missing-hidden.svg"></div>' +
    '<div data-video-optional style="background:url(missing-background.svg)"><img src="missing-decorative.svg"></div>' +
    (media[mode] || '');
  if (mode === 'clip') root.append(V.u.videoClip('asset.mp4', {style:'width:64px;height:64px'}));
},update(){}});
V.boot();
</script></body></html>`);
  return dir;
}

async function checkStartupMedia(audit, mode) {
  const page = await audit.openPage('/blank.html');
  const asset = /\/startup-media\/asset\.(?:svg|mp4)$/;
  let broken = true, release;
  const gate = new Promise(resolve => { release = resolve; });
  await page.route(asset, async route => {
    if (broken) await route.fulfill({ status: 404, body: '' });
    else { await gate; await route.continue(); }
  });
  try {
    const address = audit.origin + '/startup-media/?t=0.42&mode=' + mode;
    await page.goto(address, { waitUntil: 'commit' });
    const startup = page.locator('#video-loading');
    await startup.getByText('加载失败', { exact: true }).waitFor({ timeout: 12000 });
    assert.equal(await page.locator('#viewport').evaluate(el => el.inert), true);
    broken = false;
    const retried = page.waitForRequest(asset);
    await startup.getByRole('button', { name: '重试', exact: true }).click();
    await retried;
    await startup.getByText('正在加载…', { exact: true }).waitFor();
    release();
    await page.waitForFunction(() => window.V?.getFrameState?.() && !document.getElementById('video-loading'));
    assert.equal(page.url(), address);
    assert.equal(await page.evaluate(() => V.getFrameState().now), 0.42);
    if (mode === 'image') assert.equal(await page.locator('img[src="asset.svg"]').evaluate(el => el.naturalWidth), 64);
    if (mode === 'video' || mode === 'clip') assert.ok(await page.locator('video').evaluate(el => el.readyState >= 2));
  } finally { release(); await page.close(); }
}

async function checkOptionalLoading(audit) {
  const page = await audit.openPage('/blank.html');
  let release;
  let failEngine = true;
  const gate = new Promise(resolve => { release = resolve; });
  await page.route('**/base/css/base.css', async route => { await gate; await route.continue(); });
  await page.route('**/base/js/engine.js', route => failEngine ? route.abort() : route.continue());
  try {
    await page.goto(audit.origin + '/loading/', { waitUntil: 'commit' });
    const startup = page.locator('#video-loading');
    await startup.getByText('正在加载…').waitFor();
    assert.equal(await startup.evaluate(el => el.getAnimations({ subtree: true }).length), 0);
    await page.waitForFunction(() => performance.getEntriesByName('first-contentful-paint').length > 0);
    assert.equal(await page.locator('#stage').count(), 0);
    release();
    await startup.getByText('加载失败', { exact: true }).waitFor();
    failEngine = false;
    await startup.getByRole('button', { name: '重试' }).click();
    await page.waitForFunction(() => window.V?.getFrameState?.() && !document.getElementById('video-loading'));
    assert.ok(await page.evaluate(() => performance.getEntriesByName('first-contentful-paint')[0].startTime <= playerStartedAt));
    assert.equal(await page.locator('#buffering-status.video-loading-panel').count(), 1);
    await page.goto(audit.origin + '/loading/?capture=1');
    assert.equal(await startup.count(), 0);
    await page.goto(audit.origin + '/demo/');
    assert.equal(await startup.count(), 0);
  } finally { release(); await page.close(); }
}

async function checkStartupAssetsAndRetry(audit) {
  const page = await audit.openPage('/blank.html');
  let releaseAudio, releaseVisual;
  const audio = new Promise(resolve => { releaseAudio = resolve; });
  const visual = new Promise(resolve => { releaseVisual = resolve; });
  await page.route('**/delayed.wav', async route => { await audio; await route.continue(); });
  await page.route('**/visual.txt', async route => { await visual; await route.fulfill({ status: 200, body: '' }); });
  try {
    const visualRequested = page.waitForRequest('**/visual.txt');
    await page.goto(audit.origin + '/loading/?startup-source&startup-audio');
    await visualRequested;
    const startup = page.locator('#video-loading');
    await startup.getByText('正在加载…').waitFor();
    assert.equal(await page.locator('#viewport').evaluate(el => el.inert), true);
    await page.keyboard.press('Space');
    assert.equal(await page.evaluate(() => V.getFrameState().playing), false);
    const visualResponse = page.waitForResponse('**/visual.txt');
    releaseVisual();
    await visualResponse;
    releaseAudio();
    await startup.waitFor({ state: 'detached' });
    assert.equal(await page.locator('#viewport').evaluate(el => el.inert), false);
    await page.mouse.click(120, 120);
    await page.waitForFunction(() => V.getFrameState().now > 0.1);
  } finally { releaseVisual(); releaseAudio(); await page.close(); }

  const retryPage = await audit.openPage('/blank.html');
  let fail = true;
  await retryPage.route('**/visual.txt', route => route.fulfill({ status: fail ? 503 : 200, body: '' }));
  try {
    await retryPage.goto(audit.origin + '/loading/?t=4.2');
    const startup = retryPage.locator('#video-loading');
    await startup.getByText('加载失败', { exact: true }).waitFor();
    fail = false;
    await startup.getByRole('button', { name: '重试' }).click();
    await retryPage.waitForFunction(() => window.preparedVisualFrame && !document.getElementById('video-loading'));
    assert.equal(await retryPage.evaluate(() => V.getFrameState().now), 4.2);
  } finally { await retryPage.close(); }
}

async function checkBufferingAndAudio(audit) {
  const ppt = await audit.openPage('/blank.html');
  let relPpt, failPpt = true;
  const gatePpt = new Promise(resolve => { relPpt = resolve; });
  await ppt.route('**/visual.txt', async route => { await gatePpt; await route.fulfill({ status: failPpt ? 503 : 200, body: '' }); });
  try {
    await ppt.goto(audit.origin + '/loading/?ppt=1');
    await ppt.waitForFunction(() => window.V?.player && !document.getElementById('video-loading'));
    await ppt.evaluate(() => V.player.nextPage());
    const panel = ppt.locator('#buffering-status');
    await panel.getByText('正在加载…').waitFor();
    assert.equal(await ppt.evaluate(() => document.body.classList.contains('is-buffering-center')), true);
    await ppt.waitForFunction(() => window.loadingOpacityAtInit === '1');
    relPpt();
    await panel.getByText('加载失败', { exact: true }).waitFor();
    failPpt = false;
    await panel.getByRole('button', { name: '重试' }).click();
    await ppt.waitForFunction(() => !V.player.getState().buffering);
    assert.equal(await ppt.evaluate(() => V.getFrameState().sceneIndex), 1);
  } finally { relPpt(); await ppt.close(); }

  const prep = await audit.openPage('/blank.html');
  await prep.route('**/visual.txt', route => route.fulfill({ status: 200, body: '' }));
  try {
    await prep.goto(audit.origin + '/loading/');
    await prep.waitForFunction(() => window.V?.player && !document.getElementById('video-loading'));
    await assert.rejects(prep.evaluate(() => { window.prepareBlocked = true; return V.seekToAsync(4.2); }), /Preparation timed out/);
    const retry = prep.locator('#buffering-status').getByRole('button', { name: '重试' });
    await retry.waitFor();
    await prep.evaluate(() => { window.prepareBlocked = false; });
    await retry.click();
    await prep.waitForFunction(() => window.preparedVisualFrame === V.getFrameState().id && !V.player.getState().buffering);
  } finally { await prep.close(); }

  const aud = await audit.openPage('/blank.html');
  let relAud;
  const gateAud = new Promise(resolve => { relAud = resolve; });
  await aud.route('**/delayed.wav', async route => { await gateAud; await route.fulfill({ contentType: 'audio/wav', body: makeSilenceWav(8) }); });
  try {
    await aud.goto(audit.origin + '/audio/', { waitUntil: 'domcontentloaded' });
    await aud.waitForFunction(() => window.V?.player);
    await aud.evaluate(() => V.player.play());
    await aud.waitForFunction(() => V.player.getState().buffering && V.getFrameState().clock > 0.35);
    const pending = await aud.evaluate(() => ({ state: V.player.getState(), frame: V.getFrameState() }));
    assert.ok(pending.state.now < 0.05 && pending.state.buffering && pending.frame.clock > 0.25);
    relAud();
    await aud.waitForFunction(() => starts.length > 0 && !V.player.getState().buffering);
    assert.ok(await aud.evaluate(() => starts[0] < 0.25));
  } finally { relAud(); await aud.close(); }

  const noFlash = await audit.openPage('/blank.html');
  try {
    await noFlash.goto(audit.origin + '/audio/');
    await noFlash.waitForFunction(() => window.V?.player && window.testAudio);
    await noFlash.evaluate(() => {
      window.bufferingFlashes = 0; window.audioSeekingEvents = 0;
      testAudio.addEventListener('seeking', () => { window.audioSeekingEvents += 1; });
      new MutationObserver(() => { if (document.body.classList.contains('is-buffering')) window.bufferingFlashes += 1; }).observe(document.body, { attributes: true, attributeFilter: ['class'] });
      V.player.play();
    });
    await noFlash.waitForFunction(() => starts.length > 0 && !V.player.getState().buffering);
    await noFlash.keyboard.press('ArrowRight'); await noFlash.waitForTimeout(100);
    await noFlash.keyboard.press('ArrowLeft'); await noFlash.waitForTimeout(100);
    const box = await noFlash.locator('.track').boundingBox();
    await noFlash.mouse.click(box.x + box.width * 0.45, box.y + box.height / 2);
    await noFlash.waitForTimeout(100);
    const res = await noFlash.evaluate(() => ({ flashes: window.bufferingFlashes, seekingEvents: window.audioSeekingEvents, state: V.player.getState() }));
    assert.ok(res.seekingEvents >= 3 && res.flashes === 0 && !res.state.buffering);
  } finally { await noFlash.close(); }

  const failPage = await audit.openPage('/blank.html');
  let failWav = true;
  await failPage.route('**/delayed.wav', route => route.fulfill(failWav ? { status: 404, body: 'missing' } : { contentType: 'audio/wav', body: makeSilenceWav(8) }));
  await failPage.goto(audit.origin + '/audio/');
  await failPage.waitForFunction(() => window.V?.player);
  await failPage.evaluate(() => V.player.play());
  await failPage.waitForFunction(() => V.player.getState().error);
  const frozen = await failPage.evaluate(() => V.player.getState().now);
  await failPage.waitForTimeout(120);
  assert.equal(await failPage.evaluate(() => V.player.getState().now), frozen);
  failWav = false;
  await failPage.locator('#buffering-status button').click();
  await failPage.waitForFunction(time => !V.player.getState().error && V.player.getState().now > time + .1, frozen);
  await failPage.close();

  const scrub = await audit.openPage('/blank.html');
  await scrub.goto(audit.origin + '/audio/');
  await scrub.waitForFunction(() => window.V?.player);
  await scrub.evaluate(() => V.player.play());
  await scrub.waitForFunction(() => starts.length > 0);
  const sbox = await scrub.locator('.track').boundingBox();
  await scrub.mouse.move(sbox.x + sbox.width / 4, sbox.y + sbox.height / 2);
  await scrub.mouse.down();
  await scrub.waitForTimeout(150);
  const held = await scrub.evaluate(() => ({ now: V.player.getState().now, audio: testAudio.currentTime, paused: testAudio.paused }));
  assert.equal(held.paused, true);
  assert.ok(Math.abs(held.audio - held.now) < .05);
  await scrub.mouse.up();
  await scrub.waitForFunction(time => V.player.getState().now > time + .1, held.now);
  await scrub.close();
}

async function checkControlsUiAndAutoHide(audit, dir) {
  const interactive = await audit.openVideo('demo', { mode: 'interactive' });
  await interactive.page.evaluate(() => {
    window.activations = 0;
    const button = V.u.h('div', { id: 'keyboard-test' }, 'Choose');
    V.u.interactive(button, () => activations++);
    document.getElementById('stage').append(button);
  });
  await interactive.page.locator('#keyboard-test').focus();
  await interactive.page.keyboard.press('Space');
  await interactive.page.keyboard.press('Enter');
  assert.equal(await interactive.page.evaluate(() => activations), 2);
  assert.equal(await interactive.page.evaluate(() => V.player.getState().playing), false);
  const track = interactive.page.locator('#controls .track');
  await interactive.page.evaluate(() => V.player.seek(0.5));
  await track.focus();
  const volume = await interactive.page.evaluate(() => V.getVolume());
  await interactive.page.keyboard.press('ArrowUp');
  assert.equal(await interactive.page.evaluate(() => V.getFrameState().now), 5.5);
  await interactive.page.keyboard.press('Shift+ArrowDown');
  assert.equal(await interactive.page.evaluate(() => V.getFrameState().now), 4.5);
  assert.equal(await interactive.page.evaluate(() => V.getVolume()), volume);
  for (const [trig, ch] of [['.chap-trigger', '.chap-item'], ['.rate-trigger', '.rate-item']]) {
    const trigger = interactive.page.locator(trig);
    await trigger.focus(); await interactive.page.keyboard.press('Enter');
    await interactive.page.locator(ch).first().focus(); await interactive.page.keyboard.press('Escape');
    assert.ok(await trigger.evaluate(el => el === document.activeElement));
  }
  await interactive.page.addStyleTag({ content: ':root { --ctrl-chap-w: 248px; }' });
  for (const width of [650, 540, 390, 320]) {
    await interactive.page.setViewportSize({ width, height: 460 });
    const full = await interactive.page.locator('[data-act=full]').boundingBox();
    assert.ok(full && full.x + full.width <= width);
  }
  await interactive.close();

  const subsPage = await audit.openPage('/blank.html');
  const fixture = fs.readFileSync(path.join(dir, 'video.config.js'), 'utf8');
  await subsPage.route('**/demo/video.config.js', route => route.fulfill({ contentType: 'application/javascript', body: fixture.replace('persist:false', 'persist:true') }));
  try {
    await subsPage.goto(audit.origin + '/demo/');
    await subsPage.waitForFunction(() => window.V?.player);
    const trigger = subsPage.getByRole('button', { name: '字幕', exact: true });
    await trigger.focus(); await subsPage.keyboard.press('Enter');
    await subsPage.getByRole('radio', { name: '大', exact: true }).check();
    await subsPage.getByRole('radio', { name: '靠左', exact: true }).check();
    await subsPage.getByRole('checkbox', { name: '显示字幕' }).uncheck();
    await subsPage.reload();
    await subsPage.waitForFunction(() => window.V?.player);
    assert.equal(await subsPage.locator('#subs .sub-text').evaluate(el => parseFloat(getComputedStyle(el).fontSize)), 39);
    assert.equal(await subsPage.locator('#subs').getAttribute('data-sub-pos'), 'left');
    assert.equal(await subsPage.evaluate(() => V.getFrameState().subsEnabled), false);
  } finally { await subsPage.close(); }

  const stylePage = await audit.openPage('/blank.html');
  await stylePage.route('**/demo/video.config.js', route => route.fulfill({ contentType: 'application/javascript', body: fixture.replace('persist:false', 'persist:false,idleHideDelay:200') }));
  try {
    await stylePage.goto(audit.origin + '/demo/');
    await stylePage.waitForFunction(() => window.V?.player);
    const sw = await stylePage.evaluate(() => {
      const node = document.createElement('div'); document.body.append(node);
      V.u.set(node, { x: 1, o: 1 });
      const observer = new MutationObserver(() => {}); observer.observe(node, { attributes: true });
      for (let i = 0; i < 10; i++) V.u.set(node, { x: 1, o: 1 });
      const unchanged = observer.takeRecords().length;
      node.style.transform = 'translateX(20px)';
      V.u.set(node, { x: 1, o: 1 });
      observer.disconnect(); node.remove();
      return { unchanged, transform: node.style.transform };
    });
    assert.equal(sw.unchanged, 0);
    assert.match(sw.transform, /translate\(1px/);
    await stylePage.locator('[data-act=play]').click();
    await stylePage.mouse.move(0, 0);
    await stylePage.waitForFunction(() => getComputedStyle(document.getElementById('controls')).opacity === '0', null, { timeout: 3000 });
    await stylePage.keyboard.press('Tab');
    await stylePage.waitForTimeout(320);
    assert.equal(await stylePage.locator('#controls').evaluate(el => getComputedStyle(el).opacity), '1');
  } finally { await stylePage.close(); }

  const autoPage = await audit.openPage('/blank.html', { viewport: { width: 960, height: 540 } });
  await autoPage.route('**/demo/video.config.js', route => route.fulfill({ contentType: 'application/javascript', body: fixture.replace('persist:false', 'persist:false,idleHideDelay:180,leaveHideDelay:40') }));
  const waitBar = shown => autoPage.waitForFunction(v => {
    const o = Number(getComputedStyle(document.getElementById('controls')).opacity);
    return v ? o >= 0.95 : o <= 0.05;
  }, shown, { polling: 40, timeout: 5000 });
  try {
    await autoPage.goto(audit.origin + '/demo/');
    await autoPage.waitForFunction(() => window.__video && V.getFrameState());
    await autoPage.mouse.move(240, 140); await waitBar(true); await waitBar(false);
    await autoPage.mouse.move(400, 525); await waitBar(true); await waitBar(false);
    await autoPage.mouse.move(410, 525); await waitBar(true);
    await autoPage.mouse.move(970, 525); await waitBar(false);
  } finally { await autoPage.close(); }
}

async function checkSeekSnapshotsAndNavigationApi(audit) {
  const video = await audit.openVideo('demo', { mode: 'interactive' });
  const initial = await video.page.evaluate(() => V.getFrameState().id);
  await assert.rejects(video.page.evaluate(() => V.seekToAsync(NaN)), /seek time must be finite/);
  assert.equal(await video.page.evaluate(() => V.getFrameState().id), initial);
  await video.page.evaluate(() => V.player.play());
  await video.page.waitForFunction(() => V.getFrameState().playing);
  const paused = await video.page.evaluate(() => {
    V.player.pause(); choice.set('chosen');
    const pauseChoice = choice.resolve('automatic');
    seekChoice.set('old choice'); V.player.seek(0.4);
    return { playing: V.getFrameState().playing, choice: choice.resolve('automatic'), pauseChoice, playFrame, pauseFrame, drawn, seekEvent };
  });
  assert.equal(paused.playing, false);
  assert.equal(paused.playFrame, true);
  assert.equal(paused.pauseFrame, false);
  assert.equal(paused.pauseChoice, 'chosen');
  assert.equal(paused.choice, 'automatic');
  assert.equal(paused.drawn, 'automatic');
  assert.equal(paused.seekEvent.now, paused.seekEvent.time);
  assert.equal(await video.page.evaluate(async () => { seekChoice.set('visual choice'); await V.seekToAsync(0.8); return drawn; }), 'visual choice');

  await video.page.clock.install();
  await video.page.evaluate(() => {
    const img = document.createElement('img');
    img.id = 'blocked-decode'; img.decode = () => new Promise(() => {});
    document.getElementById('stage').appendChild(img);
    window.oldSeek = 'pending';
    V.seekToAsync(0.5).then(() => { oldSeek = 'resolved'; }, error => { oldSeek = error.name; });
  });
  await video.page.evaluate(async () => { document.getElementById('blocked-decode').remove(); await V.seekToAsync(0.9); });
  assert.equal(await video.page.evaluate(() => oldSeek), 'AbortError');
  await video.page.evaluate(() => {
    const img = document.createElement('img'); img.id = 'blocked-decode'; img.decode = () => new Promise(() => {});
    document.getElementById('stage').appendChild(img);
    window.assetFailure = 'pending';
    V.seekToAsync(1).then(() => { assetFailure = 'resolved'; }, error => { assetFailure = error.message; });
  });
  await video.page.clock.fastForward(30001);
  assert.match(await video.page.evaluate(() => assetFailure), /asset preparation timed out/);
  assert.equal(await video.page.evaluate(() => V._frameRuntime.isHeld()), false);
  await video.page.evaluate(async () => { document.getElementById('blocked-decode').remove(); await V.seekToAsync(1.2); });
  assert.equal(await video.page.evaluate(() => V.getFrameState().now), 1.2);
  await video.close();

  const ppt = await audit.openVideo('demo', { mode: 'ppt' });
  assert.equal(await ppt.page.evaluate(() => V.player.goToScene('scene-1').sceneIndex), 1);
  assert.equal(await ppt.page.evaluate(() => V.player.goToPage(1).page), 1);
  assert.equal(await ppt.page.evaluate(() => V.player.play().playing), false);
  await assert.rejects(ppt.page.evaluate(() => V.player.goToScene('missing')), /Unknown scene/);
  await ppt.close();

  const record = await audit.openVideo('demo');
  assert.equal(await record.page.evaluate(() => V.environment.mode === 'record' && Object.isFrozen(V.environment)), true);
  await record.close();
}

test('player optional loading overlay and startup media recovery', { timeout: 90000 }, async () => {
  await withTempDir('player-rel-startup-', async root => {
    setupReliabilityFixtures(root, { withMedia: true });
    await withSharedBrowser(browser => withAuditSession({ projectRoot: root, browser }, async audit => {
      await checkOptionalLoading(audit);
      await checkStartupAssetsAndRetry(audit);
      for (const mode of ['image', 'svg', 'css', 'clip', 'video']) await checkStartupMedia(audit, mode);
    }), { webgl: true });
  });
});

test('player audio buffering, no-flash seek, error retry and scrub pause', { timeout: 60000 }, async () => {
  await withTempDir('player-rel-audio-', async root => {
    setupReliabilityFixtures(root);
    await withSharedBrowser(browser => withAuditSession({ projectRoot: root, browser }, checkBufferingAndAudio), { webgl: true });
  });
});

test('player keyboard accessibility, subtitle persistence, auto-hide and seek snapshots', { timeout: 60000 }, async () => {
  await withTempDir('player-rel-ui-', async root => {
    const dir = setupReliabilityFixtures(root);
    await withSharedBrowser(browser => withAuditSession({ projectRoot: root, browser }, async audit => {
      await checkControlsUiAndAutoHide(audit, dir);
      await checkSeekSnapshotsAndNavigationApi(audit);
    }), { webgl: true });
  });
});
