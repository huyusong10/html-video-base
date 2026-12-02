// 多语种热切、并发切换恢复、延迟加载断点、双语续播、单语安全退避、sharedVoice 章节与 PPT 幻灯片模式浏览器测试
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { PKG_ROOT, resolveFfmpeg, loadVideoSandbox, probeSceneAnchors } from '../../tools/lib/paths.mjs';
import { spokenInputDigest } from '../../tools/lib/speech-input.mjs';
import { startEphemeralVideoServer } from '../../tools/lib/http-static.mjs';
import { stampBakedLayout } from '../../tools/verify-sync.mjs';
import { withAuditSession } from '../../tools/audit-session.mjs';
import { withTempDir } from '../helpers/temp-dir.mjs';
import { withSharedBrowser } from '../helpers/browser-pool.mjs';
import { runCliCmd, setupBuiltDemoProject } from '../helpers/fixtures.mjs';

async function checkHotSwitchAndConcurrency(page, browser, port) {
  await page.goto(`http://127.0.0.1:${port}/demo/`, { waitUntil: 'networkidle' });
  const before = await page.evaluate(() => {
    const s2 = window.V.scenes[1], c0 = s2.cues[0];
    window.__video.seek(s2.start + (c0.start + c0.end) * 0.5);
    return {
      langCount: document.querySelectorAll('.lang-item').length,
      langCur: document.querySelector('.lang-item.on')?.dataset.lang,
      isIconBtn: Boolean(document.querySelector('#controls .lang-trigger.ctrl-icon-btn')),
      title: document.title,
      box: document.querySelector('.s2-box')?.textContent,
    };
  });
  assert.deepEqual(before, { langCount: 3, langCur: 'zh-CN', isIconBtn: true, title: '微内核自检演示', box: 'PURE F(T)' });

  await page.locator('#controls .lang-trigger').click();
  assert.equal(await page.evaluate(() => document.getElementById('controls').classList.contains('lang-open')), true);
  await page.locator('#controls .lang-trigger').click();

  const en = await page.evaluate(async () => {
    await window.__video.setLang('en');
    const st = window.__video.getSyncState();
    return {
      lang: st.lang,
      langCur: document.querySelector('.lang-item.on')?.dataset.lang,
      htmlLang: document.documentElement.getAttribute('lang'),
      title: document.title,
      box: document.querySelector('.s2-box')?.textContent,
      deepLink: window.__video.getDeepLink(),
    };
  });
  assert.deepEqual([en.lang, en.langCur, en.htmlLang, en.title, en.box], ['en', 'en', 'en', 'Microkernel Demo EN', 'PURE F(T) EN']);
  assert.ok(en.deepLink.includes('lang=en'));

  const back = await page.evaluate(async () => { await window.__video.setLang('zh-CN'); return { lang: window.__video.getSyncState().lang, link: window.__video.getDeepLink() }; });
  assert.equal(back.lang, 'zh-CN');
  assert.equal(back.link.includes('lang='), false);
  assert.equal(await page.evaluate(() => window.__video.setLang('nonexistent')), 'zh-CN');

  // Concurrent switch race + error recovery
  await page.goto(`http://127.0.0.1:${port}/demo/`, { waitUntil: 'networkidle' });
  const baseBefore = await page.evaluate(() => ({ duration: V.duration, lang: V.getActiveLang(), title: document.title }));
  let release, markReq;
  const gate = new Promise(resolve => { release = resolve; });
  const reqPromise = new Promise(resolve => { markReq = resolve; });
  const handler = async route => { markReq(); await gate; await route.continue(); };
  await page.route('**/timings.en.js', handler);
  try {
    await page.evaluate(() => { window.__firstSwitch = V.setLang('en'); });
    await reqPromise;
    await page.evaluate(() => { window.__secondSwitch = V.setLang('zh-CN'); });
    release();
    await page.evaluate(() => Promise.all([window.__firstSwitch, window.__secondSwitch]));
    assert.equal(await page.evaluate(() => V.getActiveLang()), baseBefore.lang);
    assert.equal(await page.evaluate(() => V.duration), baseBefore.duration);
    await page.waitForFunction(() => window.__video.getSyncState().readyState >= 1, null, { timeout: 10000 });
    const rec = await page.evaluate(async () => {
      let failOnce = true;
      V.use({ name: 'locale-switch-error', onLocaleChange() { if (failOnce) { failOnce = false; throw new Error('Locale hook failed'); } } });
      const res = await Promise.allSettled([V.setLang('en'), V.setLang('zh-CN')]);
      return { statuses: res.map(r => r.status), lang: V.getActiveLang() };
    });
    assert.deepEqual(rec.statuses, ['rejected', 'fulfilled']);
    assert.equal(rec.lang, baseBefore.lang);
  } finally { release(); await page.unroute('**/timings.en.js', handler); }

  // Unlisted & single-lang opt-out safety
  const ctx = await browser.newContext({ viewport: { width: 640, height: 360 } });
  try {
    const p = await ctx.newPage();
    const probed = [];
    p.on('request', req => { if (/\/locales\/|timings\.[a-z-]+\.js/i.test(req.url())) probed.push(req.url()); });
    await p.goto(`http://127.0.0.1:${port}/demo/?lang=fr`, { waitUntil: 'networkidle' });
    assert.equal(probed.length, 0);
    assert.equal(await p.evaluate(() => window.__video.getSyncState().lang), 'zh-CN');
    await p.route('**/demo/video.config.js', async route => {
      const resp = await route.fetch();
      await route.fulfill({ response: resp, body: (await resp.text()).replace(/locales:\s*\[[^\]]*\],?\s*/g, '') });
    });
    await p.goto(`http://127.0.0.1:${port}/demo/?lang=en`, { waitUntil: 'networkidle' });
    assert.equal(probed.length, 0);
    assert.equal(await p.evaluate(() => window.__video.getSyncState().lang), 'zh-CN');
  } finally { await ctx.close(); }
}

async function checkPptModeAndOptIn(page, browser, port) {
  await page.goto(`http://127.0.0.1:${port}/demo/?ppt=1`, { waitUntil: 'networkidle' });
  const init = await page.evaluate(() => ({
    st: window.__video.getSyncState(),
    hasVideoCtrls: Boolean(document.querySelector('[data-act="play"], [data-act="rate"], [data-act="mute"]')),
    hasToVideo: Boolean(document.querySelector('[data-act="to-video"]')),
    pageTxt: document.querySelector('.ppt-page-num').textContent,
  }));
  assert.deepEqual([init.st.pptMode, init.st.subsEnabled, init.st.page, init.hasVideoCtrls, init.hasToVideo, init.pageTxt],
    [true, false, 1, false, true, '1 / 2']);

  await page.evaluate(() => { window.V.scenes[1].pptFrames = [0.6, 1.8]; window.V._pptRuntime.rebuildPages(); window.V._pptRuntime.syncUI(); });
  await page.locator('[data-ppt-act="next"]').click();
  assert.equal(await page.evaluate(() => window.__video.page), 2);
  await page.keyboard.press('ArrowRight');
  assert.equal(await page.evaluate(() => window.__video.page), 3);
  await page.keyboard.press('Home');
  assert.equal(await page.evaluate(() => window.__video.page), 1);

  await Promise.all([page.waitForNavigation({ waitUntil: 'networkidle' }), page.locator('[data-act="to-video"]').click()]);
  assert.equal(await page.evaluate(() => window.__video.getSyncState().pptMode), false);
  await Promise.all([page.waitForNavigation({ waitUntil: 'networkidle' }), page.locator('[data-act="to-ppt"]').click()]);
  assert.equal(await page.evaluate(() => window.__video.getSyncState().pptMode), true);

  const ctx = await browser.newContext({ viewport: { width: 640, height: 360 } });
  try {
    const p = await ctx.newPage();
    await p.route('**/demo/video.config.js', async route => {
      const resp = await route.fetch();
      await route.fulfill({ response: resp, body: (await resp.text()).replace(/ppt:\s*true,?\s*/g, '') });
    });
    await p.goto(`http://127.0.0.1:${port}/demo/?ppt=1`, { waitUntil: 'networkidle' });
    assert.equal(await p.evaluate(() => Boolean(window.__video && window.__video.pptMode)), false);
  } finally { await ctx.close(); }
}

async function checkDelayedPlaybackAndResume(root, browser, port) {
  const lpDir = path.join(root, 'videos/locale-playback');
  fs.mkdirSync(path.join(lpDir, 'assets/voice'), { recursive: true });
  fs.mkdirSync(path.join(lpDir, 'locales'), { recursive: true });
  fs.writeFileSync(path.join(lpDir, 'index.html'), '<!doctype html><html lang="zh-CN"><head><link rel="stylesheet" href="../base/css/base.css"></head><body><script src="../base/js/engine.js"></script><script src="video.config.js"></script><script src="assets/voice/timings.js"></script><script src="scenes.js"></script><script>V.boot();</script></body></html>');
  fs.writeFileSync(path.join(lpDir, 'video.config.js'), 'V.config={width:640,height:360,lang:"zh-CN",locales:["zh-CN","en"],lead:0,tail:0,gap:0,bgm:false,sceneScripts:["scenes.js"],ui:{persist:false,livePause:false,hud:false}};');
  fs.writeFileSync(path.join(lpDir, 'scenes.js'), 'V.scene({id:"intro",lines:["中文配音。"],build(root){this.clip=V.u.videoClip("assets/clip.mp4",{loop:true,style:{width:"160px",height:"90px"}});root.append(this.clip);},update(t){V.u.syncVideoClip(this.clip,t);}});');
  fs.writeFileSync(path.join(lpDir, 'locales/en.js'), 'V.locale("en",{scenes:{intro:{lines:["English narration."]}}});');
  const ffmpeg = resolveFfmpeg(PKG_ROOT);
  for (const [lang, name, dur] of [['zh-CN', 'base', 3], ['en', 'en', 30]]) {
    spawnSync(ffmpeg, ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', `sine=frequency=440:duration=${dur}`, path.join(lpDir, 'assets', name + '.wav')]);
    fs.writeFileSync(path.join(lpDir, 'assets/voice', lang === 'en' ? 'timings.en.js' : 'timings.js'), 'V.voice=' + JSON.stringify({ lang, src: `assets/${name}.wav`, durations: [[dur]] }) + ';');
  }
  spawnSync(ffmpeg, ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=blue:s=160x90:d=3:r=4', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', path.join(lpDir, 'assets/clip.mp4')]);

  for (const action of [
    { kind: 'keep', at: 2.5, playing: true, target: 'en', lang: 'en', mapped: 25 },
    { kind: 'pause', at: 2.5, playing: false, target: 'en', lang: 'en', mapped: 25 },
    { kind: 'seek', at: 1.5, playing: true, target: 'en', lang: 'en', mapped: 15 },
    { kind: 'missing', at: 2.5, playing: true, target: 'missing', lang: 'zh-CN', mapped: 2.5 },
  ]) {
    const page = await browser.newPage({ viewport: { width: 640, height: 360 } });
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    try {
      const pattern = `**/timings.${action.target}.js`;
      await page.route(pattern, async route => { await gate; await route.continue(); });
      await page.goto(`http://127.0.0.1:${port}/locale-playback/`, { waitUntil: 'networkidle' });
      await page.waitForFunction(() => window.__video?.getSyncState().readyState >= 2 && document.querySelector('video')?.readyState >= 2);
      const req = page.waitForRequest(pattern, { timeout: 10000 });
      await page.evaluate(t => { __video.seek(2.5); __video.play(); window.__lp = V.setLang(t); }, action.target);
      await req;
      await page.evaluate(a => { if (a.kind === 'pause') __video.pause(); if (a.kind === 'seek') __video.seek(a.at); }, action);
      await page.waitForTimeout(220);
      const during = await page.evaluate(() => ({ ...__video.getSyncState(), clipPaused: document.querySelector('video').paused }));
      release();
      const after = await page.evaluate(async () => { await window.__lp; const st = __video.getSyncState(); __video.pause(); return st; });
      assert.ok(Math.abs(during.now - action.at) < 0.001 && during.playing === action.playing && during.audioPaused && during.clipPaused);
      assert.ok(after.lang === action.lang && after.playing === action.playing && Math.abs(after.now - action.mapped) < 0.001);
    } finally { release(); await page.close(); }
  }

  // Per-locale resume progress
  const resDir = path.join(root, 'videos/locale-resume');
  fs.mkdirSync(path.join(resDir, 'assets/voice'), { recursive: true });
  fs.mkdirSync(path.join(resDir, 'locales'), { recursive: true });
  fs.writeFileSync(path.join(resDir, 'index.html'), '<!doctype html><html lang="zh-CN"><head><link rel="stylesheet" href="../base/css/base.css"></head><body><script src="../base/js/engine.js"></script><script src="video.config.js"></script><script src="assets/voice/timings.js"></script><script src="scenes.js"></script><script>V.boot();</script></body></html>');
  fs.writeFileSync(path.join(resDir, 'video.config.js'), 'V.config={width:640,height:360,lang:"zh-CN",locales:["zh-CN","en"],audioSrc:false,bgm:false,sceneScripts:["scenes.js"],ui:{persist:true,resume:true,resumeMinSec:1,livePause:false,hud:false}};');
  fs.writeFileSync(path.join(resDir, 'scenes.js'), 'V.scene({duration:30,lines:[],build(){},update(){}});');
  fs.writeFileSync(path.join(resDir, 'locales/en.js'), 'V.locale("en",{title:"Resume EN"});');
  for (const lang of ['zh-CN', 'en']) {
    fs.writeFileSync(path.join(resDir, 'assets/voice', lang === 'en' ? 'timings.en.js' : 'timings.js'), 'V.voice=' + JSON.stringify({ lang, durations: [[]] }) + ';if(V.captureVoice)V.captureVoice(V.voice);');
  }
  const page = await browser.newPage({ viewport: { width: 640, height: 360 } });
  try {
    await page.goto(`http://127.0.0.1:${port}/locale-resume/`, { waitUntil: 'networkidle' });
    await page.waitForFunction(() => window.__video);
    assert.equal(await page.evaluate(() => { __video.seek(5); V._prefsRuntime.flushProgress(5, false); return V._prefsRuntime.readSaved(V._getUiCfg(V.getCfg())).t; }), 5);
    assert.equal(await page.evaluate(async () => { await V.setLang('en'); V._prefsRuntime.flushProgress(__video.getSyncState().now, false); return V._prefsRuntime.readSaved(V._getUiCfg(V.getCfg())).t; }), 5);
    await page.goto(`http://127.0.0.1:${port}/locale-resume/?lang=en`, { waitUntil: 'networkidle' });
    await page.waitForFunction(() => window.__video);
    assert.equal(await page.evaluate(() => __video.getSyncState().now), 5);
    assert.equal(await page.evaluate(async () => { V.clearSavedState(); await V.setLang('zh-CN'); return V._prefsRuntime.readSaved(V._getUiCfg(V.getCfg())).t; }), 5);
  } finally { await page.close(); }
}

test('locale hot switch, race recovery, delayed playback, resume and PPT mode', { timeout: 120000 }, async () => {
  await withTempDir('locale-ppt-', async root => {
    setupBuiltDemoProject(root);
    runCliCmd(['build', 'demo', '--lang', 'en', '--bitrate', '96k'], root);
    const { srv, port } = await startEphemeralVideoServer({ videosDir: path.join(root, 'videos') });
    try {
      await withSharedBrowser(async browser => {
        const page = await browser.newPage({ viewport: { width: 640, height: 360 } });
        try {
          await checkHotSwitchAndConcurrency(page, browser, port);
          await checkPptModeAndOptIn(page, browser, port);
          await checkDelayedPlaybackAndResume(root, browser, port);
        } finally { await page.close(); }
      });
    } finally {
      srv.closeAllConnections();
      await new Promise(resolve => srv.close(resolve));
    }
  });
});

test('sharedVoice intra-scene chapters, paused invalidate and PPT chapter steps', { timeout: 60000 }, async () => {
  await withTempDir('shared-sv-', async root => {
    // sharedVoice + intra-scene chapters + paused V.invalidate()
    const svDir = path.join(root, 'videos/shared-sv');
    fs.mkdirSync(path.join(svDir, 'locales'), { recursive: true });
    fs.mkdirSync(path.join(svDir, 'assets/voice'), { recursive: true });
    fs.writeFileSync(path.join(svDir, 'index.html'), '<!doctype html><html lang="zh-CN"><link rel="stylesheet" href="../base/css/base.css"><body><script src="../base/js/engine.js"></script><script src="video.config.js"></script><script src="locales/en.js"></script><script src="assets/voice/timings.js"></script><script src="scenes.js"></script><script>V.boot()</script></html>');
    fs.writeFileSync(path.join(svDir, 'video.config.js'), `V.config = ${JSON.stringify({ id: 'shared-sv', width: 640, height: 360, fps: 10, lang: 'zh-CN', voiceLang: 'en', sharedVoice: true, ppt: true, audioSrc: false, bgm: false, locales: ['zh-CN', 'en'], sceneScripts: ['scenes.js'] })};`);
    fs.writeFileSync(path.join(svDir, 'locales/en.js'), `V.locale('en', { texts: { '初始标题': 'Initial Title' }, scenes: { main: { chapters: { c1: 'Opening', c2: 'Deep Dive' }, lines: ['First English spoken sentence.', 'Second English spoken sentence.'] } } });`);
    fs.writeFileSync(path.join(svDir, 'scenes.js'), `
V.scene({ id: 'main', keepAliveOnLocale: true, lines: [{ text: '第一句。', spoken: 'First English spoken sentence.' }, { text: '第二句。', spoken: 'Second English spoken sentence.' }],
  chapters: x => [{ id: 'c1', title: '开场阶段', at: 0 }, { id: 'c2', title: '深入阶段', at: x.cue(1) }],
  build(rootEl) { window.__builds = (window.__builds || 0) + 1; const b = V.u.h('button', { type: 'button', 'data-interactive': '1' }, '初始标题'); const m = V.manualState({ resetOn: ['seek'] }); b.onclick = () => { m.set('clicked'); V.invalidate(); }; this.m = m; rootEl.append(V.u.h('div', { class: 'h' }, '初始标题'), b); },
  onLocaleChange() { window.__lh = (window.__lh || 0) + 1; },
  update(t) { window.__lu = { t, val: this.m.resolve('auto'), chId: V.chapterAt(t)?.id }; } });`);
    const zhDyn = loadVideoSandbox(root, 'shared-sv', { ignoreBaked: true });
    assert.deepEqual(probeSceneAnchors(zhDyn.sandbox), []);
    fs.writeFileSync(path.join(svDir, 'assets/voice/timings.js'), `window.V=window.V||{};V.voice=${JSON.stringify({ src: false, spokenDigest: spokenInputDigest(zhDyn.sandbox.V), durations: [[1.6, 1.8]], words: [[[[0.05, 'First'], [0.45, 'English'], [0.95, 'spoken'], [1.3, 'sentence']], [[0.05, 'Second'], [0.5, 'English'], [0.95, 'spoken'], [1.35, 'sentence']]]], envelopes: [[Array(48).fill(40), Array(54).fill(40)]] })};`);
    stampBakedLayout('shared-sv', '', root);

    await withSharedBrowser(browser => withAuditSession({ projectRoot: root, browser }, async audit => {
      const s = await audit.openVideo('shared-sv', { mode: 'interactive' });
      const r = await s.page.evaluate(async () => {
        const chaps = V.player.chapters.getSnapshot();
        V.player.chapters.select('c2');
        const afterSelect = V.player.chapters.getSnapshot().current;
        document.querySelector('.scene button[data-interactive]')?.click();
        const afterClick = window.__lu.val;
        const prevB = window.__builds;
        await V.setLang('en');
        return { chapCount: chaps.items.length, afterSelect, afterClick, buildsDelta: window.__builds - prevB, lh: window.__lh, heading: document.querySelector('.h')?.textContent, chaps: V.getChapters().map(c => c.title), searchHits: V.search('Deep').length };
      });
      assert.deepEqual([r.chapCount, r.afterSelect, r.afterClick, r.buildsDelta, r.lh, r.heading, r.searchHits], [2, 1, 'clicked', 0, 1, 'Initial Title', 1]);
      assert.deepEqual(r.chaps, ['Opening', 'Deep Dive']);
      await s.close();
      const ppt = await audit.openVideo('shared-sv', { mode: 'ppt' });
      assert.deepEqual(await ppt.page.evaluate(() => ({ total: V.player.getPptPages().length, cur: V.player.goToPage(2).page })), { total: 2, cur: 2 });
      await ppt.close();
    }), { webgl: true });
  });
});
