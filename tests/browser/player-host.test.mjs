// 播放器托管（external controls、跨源 host 通信、RTL 切换、下载中止、PPT 模式与全屏）浏览器测试
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { PKG_ROOT } from '../../tools/lib/paths.mjs';
import { startVideoServer } from '../../tools/server.mjs';
import { withTempDir } from '../helpers/temp-dir.mjs';
import { withSharedBrowser } from '../helpers/browser-pool.mjs';

const PKG_VERSION = JSON.parse(fs.readFileSync(path.join(PKG_ROOT, 'package.json'), 'utf8')).version;

function makeCourse(videos, hostOrigin) {
  const dir = path.join(videos, 'demo');
  fs.mkdirSync(path.join(dir, 'locales'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'assets/voice'), { recursive: true });
  const mime = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
  fs.writeFileSync(path.join(dir, 'index.html'), `<!doctype html><html lang="zh-TW"><head>
    <link rel="stylesheet" href="../base/css/base.css"><link rel="alternate" type="${mime}" href="generic.pptx">
    <link rel="alternate" type="${mime}" hreflang="ar" href="arabic.pptx">
    <link rel="alternate" data-offline-pack href="offline.json"></head><body>
    <script src="../base/js/loading.js"></script><script src="../base/js/engine.js"></script><script src="course.js"></script>
    <script>V.boot()</script></body></html>`);
  fs.writeFileSync(path.join(dir, 'course.js'), `
    V.config={id:'demo',ppt:true,hostOrigins:[${JSON.stringify(hostOrigin)}],locales:['ar','en','missing'],
      width:640,height:360,lead:0,gap:0,tail:0,homeUrl:'./',bgm:false,audioSrc:false,ui:{livePause:false,hud:false,controlsMode:'docked'}};
    V.voice={lang:'zh-TW',durations:[[4],[4]]};
    V.voices['zh-TW']=V.voice;
    V.control({id:'waiting',title:'Wait',run(){return new Promise(()=>{});}});
    V.control({id:'inspect',title:'檢視',labelKey:'inspect',run(){return 'done';}});
    V.scene({id:'intro',title:'開場',lines:['歡迎'],build(){},update(){}});
    V.scene({id:'end',title:'結尾',lines:['再見'],build(){},update(){}});
    window.HtmlVideoOfflinePack={downloadOfflinePack(url,{signal,onProgress}){
      onProgress({percent:37});
      return new Promise((resolve,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}));
    }};
  `);
  fs.writeFileSync(path.join(dir, 'locales/ar.js'), `V.locale('ar',{dir:'rtl',texts:{inspect:'تفحّص'},
    uiStrings:{language:'اللغة',playAction:'تشغيل'},scenes:{intro:{title:'مقدمة',lines:['أهلاً']},end:{title:'نهاية',lines:['وداعاً']}}})`);
  fs.writeFileSync(path.join(dir, 'assets/voice/timings.ar.js'), "V.voice={lang:'ar',durations:[[8],[6]]};");
  fs.writeFileSync(path.join(dir, 'locales/en.js'), "V.locale('en',{scenes:{intro:{title:'Intro',lines:['Welcome']}}});");
  fs.writeFileSync(path.join(videos, 'host.html'), `<!doctype html><section><iframe allow="autoplay; fullscreen"></iframe></section>
    <script type="module">import {connectPlayer} from '/base/js/player-host.mjs';
    const frame=document.querySelector('iframe'); frame.src=new URL(location.href).searchParams.get('course');
    window.connection=connectPlayer(frame,{container:frame.parentElement});
    connection.subscribe((p,e)=>{window.remote=p; window.failure=e?.name;});
    </script>`);
  fs.cpSync(path.join(PKG_ROOT, 'examples/player-host'), path.join(videos, 'examples/player-host'), { recursive: true });
  const sdk = 'runtime/base/js/player-host.mjs';
  fs.mkdirSync(path.dirname(path.join(videos, sdk)), { recursive: true });
  fs.copyFileSync(path.join(PKG_ROOT, sdk), path.join(videos, sdk));
}

async function checkLocal(page, origin) {
  await page.goto(origin + '/demo/?controls=external');
  const data = await page.evaluate(async () => {
    const p = await V.whenPlayerReady();
    const before = p.audio.getSnapshot();
    let notifications = 0;
    const stop = p.audio.subscribe(() => notifications++);
    p.timeline.seek(1); await Promise.resolve();
    const stable = before === p.audio.getSnapshot() && notifications === 0;
    p.audio.setVolume(0.4); await Promise.resolve();
    stop(); p.audio.setVolume(0.5); await Promise.resolve();
    p.subtitles.setAppearance({ size: 'large', align: 'center' });
    p.display.setInsets({ reservedBottom: 60, overlayBottom: 160 });
    const bottom = innerHeight - document.getElementById('viewport').getBoundingClientRect().bottom;
    p.display.setInsets({});
    p.playback.play();
    p.timeline.beginScrub(2); p.timeline.previewScrub(3);
    const held = [p.playback.getSnapshot().playRequested, p.playback.getSnapshot().advancing];
    p.timeline.endScrub(3.2);
    const resumed = p.playback.getSnapshot().advancing;
    p.playback.pause(); p.chapters.select('end');
    return {
      stable, notifications, bottom, held, resumed, chapter: p.chapters.getSnapshot().current,
      subtitle: p.subtitles.getSnapshot(), cues: p.subtitles.getCues(),
      runtime: p.runtime.getSnapshot(), ready: p.playback.getSnapshot().ready,
      bar: !!document.getElementById('controls'), strings: p.locale.getSnapshot().strings, action: p.actions.run('inspect'),
    };
  });
  assert.deepEqual([data.bar, data.ready, data.stable, data.notifications, data.bottom], [false, true, true, 1, 60]);
  assert.deepEqual(data.runtime, { engineVersion: PKG_VERSION, protocol: 'html-video-player-v1', protocolVersion: 1, mode: 'standard' });
  assert.deepEqual(data.cues.map(c => [c.sceneIndex, c.start, c.end, c.text]), [[0, 0, 4, '歡迎'], [1, 4, 8, '再見']]);
  assert.deepEqual(data.held, [true, false]);
  assert.equal(data.resumed, true);
  assert.equal(data.chapter, 1);
  assert.equal(data.subtitle.size, 'large');
  assert.equal(data.strings.playbackRate, '倍速');
  assert.equal(data.strings.shareLink, '複製連結');
  assert.equal(data.action, 'done');
  await page.keyboard.press('Space');
  assert.equal(await page.evaluate(() => V.player.getState().playing), false);
  await page.reload();
  assert.equal(await page.evaluate(async () => (await V.whenPlayerReady()).subtitles.getSnapshot().align), 'center');
  await page.evaluate(async () => {
    const p = await V.whenPlayerReady();
    await p.locale.setLanguage('ar');
    await p.locale.setLanguage('zh-TW');
    p.subtitles.setAppearance({ size: 'small' });
  });
  await page.goto(origin + '/demo/');
  assert.equal(await page.evaluate(async () => (await V.whenPlayerReady()).subtitles.getSnapshot().size), 'small');
  const native = await page.locator('.chap-item').nth(1).evaluate(el => { el.click(); return V.player.getState().now; });
  const viaApi = await page.evaluate(() => { V.player.chapters.select('end'); return V.player.getState().now; });
  assert.equal(native, viaApi);
}

async function checkLocale(page) {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  await page.route('**/timings.ar.js', async route => { await gate; await route.continue(); });
  await page.evaluate(async () => {
    const p = remote;
    window.mixed = [];
    p.locale.subscribe(() => {
      const lang = p.locale.getSnapshot();
      if (lang.code === 'ar') mixed.push([p.chapters.getSnapshot().items[0].title, p.timeline.getSnapshot().duration]);
    });
    await p.timeline.seek(2);
    window.switching = p.locale.setLanguage('AR');
  });
  try {
    await page.waitForFunction(() => remote.locale.getSnapshot().pending === 'ar');
    assert.equal(await page.evaluate(() => remote.locale.getSnapshot().code), 'zh-TW');
  } finally { release(); }
  const result = await page.evaluate(async () => {
    const actual = await switching, p = remote, l = p.locale.getSnapshot();
    return {
      actual, code: l.code, dir: l.dir, lang: l.strings.language, fallback: l.strings.retryPlayback,
      first: p.chapters.getSnapshot().items[0].title, search: await p.chapters.search('أهلاً'),
      cues: await p.subtitles.getCues(), runtime: p.runtime.getSnapshot(),
      time: p.timeline.getSnapshot().now, duration: p.timeline.getSnapshot().duration,
      link: await p.navigation.getDeepLink(), action: p.actions.getSnapshot().items.find(a => a.id === 'inspect'), mixed,
    };
  });
  assert.deepEqual([result.actual, result.code, result.dir, result.lang, result.fallback], ['ar', 'ar', 'rtl', 'اللغة', 'Retry']);
  assert.deepEqual(result.runtime, { engineVersion: PKG_VERSION, protocol: 'html-video-player-v1', protocolVersion: 1, mode: 'standard' });
  assert.deepEqual(result.cues.map(c => [c.start, c.end, c.text]), [[0, 8, 'أهلاً'], [8, 14, 'وداعاً']]);
  assert.equal(result.first, 'مقدمة');
  assert.equal(result.action.label, 'تفحّص');
  assert.ok(result.search.length);
  assert.equal(result.time, 4);
  assert.match(result.link, /lang=ar/);
  assert.ok(result.mixed.length && result.mixed.every(([title, duration]) => title === result.first && duration === result.duration));
  assert.equal(await page.evaluate(() => remote.locale.setLanguage('missing')), 'ar');
  assert.equal(await page.evaluate(() => remote.locale.getSnapshot().pending), null);
  await assert.rejects(page.evaluate(() => remote.locale.setLanguage('unlisted')), /Unknown locale/);
}

async function checkRemote(page, courseOrigin, hostOrigin) {
  await page.goto(hostOrigin + '/host.html?course=' + encodeURIComponent(courseOrigin + '/demo/?controls=external'));
  await page.waitForFunction(() => window.remote?.playback.getSnapshot().ready);
  const scrub = await page.evaluate(async () => {
    const { timeline } = remote;
    await timeline.beginScrub(0);
    const previews = Array.from({ length: 20 }, (_, i) => timeline.previewScrub(i / 10));
    const commit = timeline.endScrub(2.25);
    await Promise.all([...previews, commit]);
    return timeline.getSnapshot();
  });
  assert.equal(scrub.scrubbing, false);
  assert.equal(scrub.now, 2.25);
  await checkLocale(page);
  const events = await page.evaluate(async () => {
    let n = 0; const p = remote, stop = p.speed.subscribe(() => n++);
    await p.speed.setRate(1.5); stop(); await p.speed.setRate(1);
    const failure = p.downloads.start('offline').catch(e => e.name);
    await new Promise(resolve => {
      const check = () => { if (p.downloads.getSnapshot().percent === 37) { off(); resolve(); } };
      const off = p.downloads.subscribe(check); check();
    });
    await p.downloads.cancel();
    const aborted = await failure;
    return [n, aborted, p.downloads.getSnapshot().status];
  });
  assert.deepEqual(events, [1, 'AbortError', 'cancelled']);
  const mode = await page.evaluate(async () => {
    window.oldPlayer = remote;
    window.interrupted = remote.actions.run('waiting').catch(error => error.name);
    await remote.presentation.setMode('ppt');
    return 'requested';
  });
  assert.equal(mode, 'requested');
  await page.waitForFunction(() => window.remote?.presentation.getSnapshot().mode === 'ppt');
  await assert.rejects(page.evaluate(() => oldPlayer.speed.setRate(2)), /disconnected/i);
  assert.equal(await page.evaluate(() => interrupted), 'AbortError');
  const ppt = await page.evaluate(async () => {
    await remote.presentation.next();
    const ar = remote.downloads.getSnapshot().items[0];
    const arCode = remote.locale.getSnapshot().code;
    await remote.locale.setLanguage('zh-TW');
    const pageNum = remote.presentation.getSnapshot().page;
    return {
      arCode, page: pageNum, ar: ar.href, base: remote.downloads.getSnapshot().items[0].href, dir: remote.locale.getSnapshot().dir,
      link: await remote.navigation.getDeepLink(),
    };
  });
  assert.deepEqual([ppt.arCode, ppt.page, ppt.dir], ['ar', 2, 'ltr']);
  assert.match(ppt.ar, /arabic\.pptx$/);
  assert.match(ppt.base, /generic\.pptx$/);
  assert.doesNotMatch(ppt.link, /lang=ar/);
  await page.evaluate(() => remote.display.setWebFullscreen(true));
  assert.equal(await page.locator('[data-html-video-expanded]').count(), 1);
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('[data-html-video-expanded]').count(), 0);
  await page.evaluate(() => {
    const button = document.createElement('button');
    button.textContent = 'Enter fullscreen';
    button.onclick = () => remote.display.setFullscreen(true);
    document.body.append(button);
  });
  await page.getByRole('button', { name: 'Enter fullscreen' }).click();
  await page.waitForFunction(() => remote.display.getSnapshot().fullscreen && document.fullscreenElement.contains(document.querySelector('iframe')));
  await page.evaluate(() => remote.display.setFullscreen(false));
  await page.evaluate(() => connection.disconnect());
}

async function checkExample(page, courseOrigin, hostOrigin) {
  const course = courseOrigin + '/demo/?lang=ar';
  await page.goto(hostOrigin + '/examples/player-host/?course=' + encodeURIComponent(course));
  const toolbar = page.locator('#toolbar');
  await toolbar.waitFor();
  await page.waitForFunction(() => document.getElementById('toolbar').dir === 'rtl');
  assert.equal(await toolbar.getByRole('button', { name: 'تشغيل', exact: true }).count(), 1);
  await toolbar.getByRole('combobox', { name: 'اللغة' }).selectOption('en');
  await page.waitForFunction(() => document.getElementById('toolbar').lang === 'en');
  await toolbar.getByRole('button', { name: 'Play', exact: true }).click();
  await toolbar.getByRole('button', { name: 'Pause', exact: true }).waitFor();
}

test('standalone controls, cross-origin host reconnect, RTL switch, downloads and fullscreen', { timeout: 60000 }, async () => {
  await withTempDir('player-host-', async root => {
    const videos = path.join(root, 'videos');
    const host = await startVideoServer({ projectRoot: root });
    const course = await startVideoServer({ projectRoot: root });
    try {
      makeCourse(videos, host.origin);
      await withSharedBrowser(async browser => {
        const page = await browser.newPage();
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        try {
          await checkLocal(page, course.origin);
          await checkRemote(page, course.origin, host.origin);
          await checkExample(page, course.origin, host.origin);
          const denied = await startVideoServer({ projectRoot: root });
          try {
            await page.goto(denied.origin + '/host.html?course=' + encodeURIComponent(course.origin + '/demo/?controls=external'));
            await page.waitForFunction(() => window.failure === 'SecurityError');
          } finally { await denied.close(); }
          assert.deepEqual(errors, []);
        } finally { await page.close(); }
      });
    } finally {
      await Promise.all([course.close(), host.close()]);
    }
  });
});
