// 播放器核心交互、录制模式、控制栏、自动隐藏、字幕排布、音视频双轨与搜索深链测试
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startEphemeralVideoServer } from '../../tools/lib/http-static.mjs';
import { withAuditSession } from '../../tools/audit-session.mjs';
import { withTempDir } from '../helpers/temp-dir.mjs';
import { withSharedBrowser } from '../helpers/browser-pool.mjs';
import { setupBuiltDemoProject, writeMinimalVideo } from '../helpers/fixtures.mjs';

test('interactive HUD seeks with either the built-in or external controls', () => withTempDir('hud-', async root => {
  for (const controlsMode of ['overlay', 'external']) {
    writeMinimalVideo(root, controlsMode, {
      config: `V.config={width:1280,height:720,audioSrc:false,bgm:false,ui:{hud:true,persist:false,controlsMode:"${controlsMode}"},sceneScripts:["js/scenes.js"]};`,
    });
  }
  await withAuditSession({ projectRoot: root }, async session => {
    for (const id of ['overlay', 'external']) {
      const video = await session.openVideo(id, { mode: 'interactive' });
      const { page } = video;
      await page.evaluate(() => V.whenPlayerReady().then(() => true));
      const hud = await page.locator('#hud').boundingBox();
      assert.ok(hud);
      await page.mouse.click(hud.x + hud.width / 2, hud.y + hud.height / 2);
      const progress = await page.evaluate(() => V.player.getState().now / V.duration);
      assert.ok(Math.abs(progress - 0.5) < 0.01, `${id}: ${progress}`);
      await video.close();
    }
  });
}));

async function checkRecordModeAndCheckpoints(page, port) {
  await page.goto(`http://127.0.0.1:${port}/demo/?record=1`, { waitUntil: 'networkidle' });
  await page.evaluate(async () => { await window.V.seekToAsync(0.6); await window.V.seekToAsync(0.9); });
  const rec = await page.evaluate(() => {
    const stage = document.getElementById('stage');
    const guide = document.createElement('div');
    guide.style.cssText = 'position:absolute;bottom:calc(30px + var(--ctrl-dodge, 0px));width:40px;height:40px';
    stage.appendChild(guide);
    const r = stage.getBoundingClientRect();
    const overlayBottom = (r.bottom - guide.getBoundingClientRect().bottom) / (r.height / V.stageHeight);
    guide.remove();
    return {
      overlayBottom, pluginInstalled: window.__pluginInstalled,
      hasPreset: Boolean(document.querySelector('.test-preset-badge')),
      hasControl: Boolean(document.querySelector('[data-custom-ctrl="test-btn"]')),
      maxEnergy: window.__maxLayerEnergy,
      cpActiveInRecord: document.getElementById('checkpoint-overlay')?.classList.contains('is-open') || false,
      ptrNeutral: window.V.pointer.inside === false && window.V.pointer.nx === 0 && window.V.pointer.presence === 0,
      clockLocked: window.__video.getSyncState().clock === window.__video.getSyncState().now,
    };
  });
  assert.equal(rec.pluginInstalled, true);
  assert.equal(rec.hasPreset, true);
  assert.equal(rec.hasControl, true);
  assert.ok(rec.maxEnergy > 0.05);
  assert.equal(rec.cpActiveInRecord, false);
  assert.equal(rec.ptrNeutral, true);
  assert.equal(rec.clockLocked, true);
  assert.ok(Math.abs(rec.overlayBottom - 30) < 0.01);

  const cpDet = await page.evaluate(async () => {
    const cue0 = window.V.scenes[0].cues[0];
    await window.V.seekToAsync(window.V.scenes[1].start + 0.2);
    const seen = window.__s2SeenCp;
    await window.V.seekToAsync(0.1);
    return { cueVol: cue0.volume, cueWhisper: cue0.whisperModel, cueXmlLang: cue0.xmlLang, seen, afterRewind: window.V.checkpointState['cp-1'] };
  });
  assert.equal(cpDet.cueVol, 0.85);
  assert.equal(cpDet.cueWhisper, 'tiny');
  assert.equal(cpDet.cueXmlLang, 'zh-CN');
  assert.equal(cpDet.seen, 'auto-ok');
  assert.equal(cpDet.afterRewind, undefined);
}

async function checkBarAutoHideAndIframeFull(page, port) {
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto(`http://127.0.0.1:${port}/demo/`, { waitUntil: 'networkidle' });
  await page.evaluate(() => {
    const box = document.createElement('div');
    box.setAttribute('data-interactive', '1');
    box.style.cssText = 'position:absolute;inset:25%;z-index:2;';
    window.V.scenes[0].root.appendChild(box);
  });
  await page.locator('#start-hint').click();
  await page.waitForTimeout(80);
  const startClickedPlaying = await page.evaluate(() => {
    const ok = window.__video.getSyncState().playing;
    window.__video.pause();
    return ok;
  });
  assert.equal(startClickedPlaying, true);
  const bar = await page.evaluate(async () => {
    const track = document.querySelector('#controls .track');
    const w0 = track.getBoundingClientRect().width;
    await window.V.seekToAsync(window.V.scenes[1].start + 0.6);
    const w1 = track.getBoundingClientRect().width;
    document.querySelector('[data-act="rate"]').click();
    const rateOpen = document.getElementById('controls').classList.contains('rate-open');
    Array.from(document.querySelectorAll('.rate-item')).find(el => el.textContent.includes('1.5x')).click();
    const badge = document.querySelector('[data-act="rate"]').textContent.trim();
    const rate = window.__video.getSyncState().playbackRate;
    window.__video.setRate(1);
    return {
      overlayDefault: document.body.classList.contains('ctrl-overlay'),
      hudOffDefault: document.getElementById('hud').classList.contains('is-off'),
      hudTicks: document.querySelectorAll('#hud .hud-tick').length,
      trackMarks: document.querySelectorAll('#controls .track .mark').length,
      w0: Math.round(w0 * 100), w1: Math.round(w1 * 100), rateOpen, badge, rate,
      resetRate: window.__video.getSyncState().playbackRate,
      noStandaloneWebFull: document.querySelector('[data-act="webfull"]') === null,
    };
  });
  assert.deepEqual([bar.overlayDefault, bar.hudOffDefault, bar.hudTicks, bar.trackMarks, bar.w0, bar.rateOpen, bar.badge, bar.rate, bar.resetRate, bar.noStandaloneWebFull],
    [true, true, 1, 1, bar.w1, true, '1.5x', 1.5, 1, true]);

  await page.mouse.move(200, 200);
  await page.evaluate(() => { document.activeElement?.blur(); window.__video.seek(window.V.scenes[1].start + 0.05); window.__video.play(); });
  await page.waitForFunction(() => !document.body.classList.contains('ui-active'));
  await page.mouse.move(320, 180);
  await page.waitForFunction(() => document.body.classList.contains('ui-active'));
  await page.evaluate(() => document.dispatchEvent(new MouseEvent('mouseleave')));
  await page.waitForFunction(() => !document.body.classList.contains('ui-active'));
  await page.locator('#controls [data-act="full"]').click();
  await page.waitForFunction(() => Number(getComputedStyle(document.getElementById('controls')).opacity) < 0.05);
  await page.evaluate(async () => {
    if (document.fullscreenElement) await document.exitFullscreen();
    window.__video.pause();
    window.__video.seek(0.2);
  });

  await page.evaluate(() => window.V.setSubLayout('mascotLeft'));
  assert.equal(await page.evaluate(() => Boolean(document.getElementById('test-sub-mascot')) && document.getElementById('subs').style.getPropertyValue('--sub-left') === '180px'), true);
  await page.evaluate(() => window.V.setSubLayout('center'));

  await page.evaluate(async () => {
    window.__video.seek(window.__video.duration); window.__video.pause();
    const t0 = window.__s2LiveT;
    document.getElementById('viewport').click();
    const nowAfterClick = window.__video.getSyncState().now;
    await new Promise(r => setTimeout(r, 120));
    const t1 = window.__s2LiveT;
    window.__video.tryEgg(0.4, '点击卡片交互');
    const inEgg = document.body.classList.contains('egg-mode');
    document.querySelector('.v-sandbox-back').click();
    window.__postEndCheck = { isEnded: nowAfterClick >= window.__video.duration - 0.02, liveAdvanced: t1 > t0 + 0.04, inEgg, exited: !window.__video.getSyncState().sandbox };
  });
  assert.deepEqual(await page.evaluate(() => window.__postEndCheck), { isEnded: true, liveAdvanced: true, inEgg: true, exited: true });

  await page.evaluate(() => window.__video.seek(0.1));
  await page.keyboard.press('/'); await page.keyboard.type('唯一决定');
  assert.ok((await page.evaluate(() => document.querySelectorAll('#controls .chap-hit-mark').length)) >= 1);
  await page.keyboard.press('Enter');
  assert.equal(await page.evaluate(() => window.__video.getSyncState().now >= window.V.scenes[1].start && window.__video.getDeepLink(5).includes('t=5')), true);
}

async function checkAudioBgmVolumeAndRegressions(page, browser, port) {
  await page.locator('[data-act="mute"]').click();
  assert.equal(await page.evaluate(() => window.__video.getSyncState().hasBgm && window.__video.getSyncState().bgmEnabled), true);
  await page.locator('.sound-menu [data-sound="bgm"]').click();
  assert.equal(await page.evaluate(() => window.__video.getSyncState().bgmEnabled === false && window.__video.getSyncState().voiceEnabled), true);
  await page.keyboard.press('Escape');
  await page.keyboard.press('b');
  assert.equal(await page.evaluate(() => window.__video.getSyncState().bgmEnabled), true);

  await page.locator('[data-act="mute"]').click();
  const volRes = await page.evaluate(() => {
    const r = document.querySelector('.sound-vol-range');
    r.focus(); r.value = '35'; r.dispatchEvent(new Event('input', { bubbles: true }));
    const v35 = window.__video.getSyncState().volume;
    r.value = '2'; r.dispatchEvent(new Event('input', { bubbles: true }));
    r.value = '0'; r.dispatchEvent(new Event('input', { bubbles: true }));
    return { v35, v0: window.__video.getSyncState().volume, muted: window.__video.getSyncState().muted };
  });
  assert.deepEqual(volRes, { v35: 0.35, v0: 0, muted: true });
  await page.keyboard.press('m');
  assert.equal(await page.evaluate(() => window.__video.getSyncState().volume), 0.35);
  await page.keyboard.press('Escape');

  await page.evaluate(() => { window.__video.pause(); window.__video.setVolume(1); window.__video.clearSavedState(); });

  // Iframe webfull dodge + optional homeUrl
  await page.setContent(`<iframe id="vid" src="http://127.0.0.1:${port}/demo/" style="width:640px;height:360px;border:0"></iframe>`);
  await page.frameLocator('#vid').locator('[data-act="webfull"]').waitFor({ state: 'visible' });
  const dodge = await page.evaluate(async () => {
    const f = document.getElementById('vid'), win = f.contentWindow, doc = f.contentDocument;
    await win.V.seekToAsync(0.8); doc.querySelector('[data-act="webfull"]').click();
    doc.getElementById('subs').style.transition = 'none';
    const fr = f.getBoundingClientRect(), s = doc.getElementById('subs').getBoundingClientRect(), c = doc.getElementById('controls').getBoundingClientRect();
    return { expanded: Math.round(fr.width) === window.innerWidth, subAboveCtrl: s.bottom <= c.top };
  });
  assert.deepEqual(dodge, { expanded: true, subAboveCtrl: true });

  // Return link optionality
  const linkCtx = await browser.newContext();
  try {
    const lp = await linkCtx.newPage();
    await lp.goto(`http://127.0.0.1:${port}/demo/`, { waitUntil: 'networkidle' });
    assert.equal(await lp.locator('.ctrl-home').getAttribute('href'), '../index.html');
    await lp.route('**/demo/video.config.js', async route => {
      const resp = await route.fetch();
      await route.fulfill({ response: resp, body: (await resp.text()).replace('homeUrl: "../index.html",', '') });
    });
    await lp.goto(`http://127.0.0.1:${port}/demo/`, { waitUntil: 'networkidle' });
    assert.equal(await lp.locator('.ctrl-home').count(), 0);
  } finally { await linkCtx.close(); }

  // Sfx + autoplay blocked unlock
  const ctx = await browser.newContext({ viewport: { width: 640, height: 360 } });
  try {
    const p = await ctx.newPage();
    await p.addInitScript(() => {
      let g = false; window.addEventListener('pointerdown', () => { g = true; }, true);
      const orig = HTMLMediaElement.prototype.play;
      HTMLMediaElement.prototype.play = function () { return g ? orig.call(this) : Promise.reject(new DOMException('Autoplay blocked', 'NotAllowedError')); };
    });
    await p.goto(`http://127.0.0.1:${port}/demo/?autoplay=1`, { waitUntil: 'networkidle' });
    await p.waitForTimeout(120);
    assert.equal(await p.evaluate(() => window.__video.getSyncState().audioBlocked && document.querySelector('[data-act="mute"]').classList.contains('is-blocked')), true);
    await p.locator('[data-act="mute"]').click();
    await p.waitForTimeout(100);
    assert.equal(await p.evaluate(() => !window.__video.getSyncState().audioBlocked && !document.getElementById('controls').classList.contains('sound-open')), true);
  } finally { await ctx.close(); }
}

test('player core: record checkpoints, bar contracts, auto-hide, audio/BGM, search, webfull & autoplay unlock', { timeout: 120000 }, async () => {
  await withTempDir('player-core-', async root => {
    setupBuiltDemoProject(root);
    const { srv, port } = await startEphemeralVideoServer({ videosDir: path.join(root, 'videos') });
    try {
      await withSharedBrowser(async browser => {
        const page = await browser.newPage({ viewport: { width: 640, height: 360 } });
        try {
          await checkRecordModeAndCheckpoints(page, port);
          await page.goto(`http://127.0.0.1:${port}/demo/?record=1`, { waitUntil: 'networkidle' });
          const recSfx = await page.evaluate(() => window.__video.sfx('click'));
          assert.equal(recSfx, false);
          await checkBarAutoHideAndIframeFull(page, port);
          await page.goto(`http://127.0.0.1:${port}/demo/`, { waitUntil: 'networkidle' });
          await checkAudioBgmVolumeAndRegressions(page, browser, port);
        } finally { await page.close(); }
      });
    } finally {
      srv.closeAllConnections();
      await new Promise(resolve => srv.close(resolve));
    }
  });
});
