// 端到端全链路测试：init --skill → build/mix/audit → render（缓存/缩放/自动编码器/特殊路径）→ bundle（冲突隔离/offline-pack）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { PKG_ROOT, resolveFfmpeg, loadVideoSandbox } from '../../tools/lib/paths.mjs';
import { startEphemeralVideoServer } from '../../tools/lib/http-static.mjs';
import { withTempDir } from '../helpers/temp-dir.mjs';
import { runCliCmd, setupBuiltDemoProject } from '../helpers/fixtures.mjs';

function assertSpecialCharacterAndCasePaths(root) {
  const id = '演示 # 50% +&';
  const dir = path.join(root, 'videos', id);
  fs.mkdirSync(path.join(dir, 'js'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'index.html'), '<!doctype html><html><head><link rel="stylesheet" href="../base/css/base.css"></head><body><script src="../base/js/engine.js"></script><script src="video.config.js"></script><script src="js/scenes.js"></script><script>V.boot();</script></body></html>');
  fs.writeFileSync(path.join(dir, 'video.config.js'), 'V.config={title:"Special directory",width:320,height:180,fps:2,audioSrc:false,bgm:false,ui:{hud:false},sceneScripts:["js/scenes.js"]};');
  fs.writeFileSync(path.join(dir, 'js/scenes.js'), 'V.scene({title:"Color",duration:1,lines:[],build(root){root.style.background="teal";},update(){}});');
  runCliCmd(['audit', id], root);
  const outMp4 = path.join(dir, 'assets/rendered/special-directory.mp4');
  runCliCmd(['render', id, outMp4, '--workers', '1'], root);
  const warm = runCliCmd(['render', id, outMp4, '--workers', '1'], root);
  assert.ok(warm.includes('1/1 scenes hit'));
  const decoded = spawnSync(resolveFfmpeg(PKG_ROOT), ['-loglevel', 'error', '-i', outMp4, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-']);
  assert.equal(decoded.status, 0);
  assert.equal(decoded.stdout.length, 320 * 180 * 3 * 2);
  const pixel = decoded.stdout.subarray((90 * 320 + 160) * 3, (90 * 320 + 160) * 3 + 3);
  assert.ok(pixel[0] < 10 && pixel[1] > 100 && pixel[2] > 100);
  const outHtml = path.join(root, 'special-directory-storyboard.html');
  runCliCmd(['storyboard', id, outHtml], root);
  assert.match(fs.readFileSync(outHtml, 'utf8'), /data:image\/jpeg;base64,/);
}

test('e2e scaffold, skill export, build/mix/audit, render cache/scaling and bundle isolation', { timeout: 360000 }, async () => {
  await withTempDir('e2e-full-', async root => {
    const videoDir = setupBuiltDemoProject(root);
    runCliCmd(['skill'], root);
    assert.ok(fs.existsSync(path.join(root, '.agents/skills/html-video/SKILL.md')));
    assert.equal(fs.existsSync(path.join(root, 'videos/base')), false);
    const { sandbox } = loadVideoSandbox(root, 'demo', { ignoreBaked: true });
    assert.ok(sandbox.V.scenes.length > 0 && sandbox.V.duration > 0);
    assert.ok(sandbox.V.scenes[0].subCues.length > 0);

    const { srv, port } = await startEphemeralVideoServer({ videosDir: path.join(root, 'videos') });
    try {
      for (const route of ['/demo/', '/demo/video.config.js', '/demo/js/s01.js', '/base/js/engine.js', '/base/css/base.css']) {
        const res = await fetch(`http://127.0.0.1:${port}${route}`);
        assert.equal(res.status, 200);
        assert.ok((await res.text()).length > 0);
      }
    } finally {
      srv.closeAllConnections();
      await new Promise(resolve => srv.close(resolve));
    }

    // Build / mix / cold stem fallback / audit
    runCliCmd(['build', 'demo', '--bitrate', '96k', '--visual'], root);
    const mixWarm = runCliCmd(['mix', 'demo', '--bitrate', '96k'], root);
    assert.ok(mixWarm.includes('2/2 dry clips hit'));
    fs.rmSync(path.join(root, '.runtime/voice-cache'), { recursive: true, force: true });
    fs.renameSync(path.join(videoDir, 'mock_tts.py'), path.join(videoDir, 'mock_tts.py.bak'));
    const mixCold = runCliCmd(['build', 'demo', '--mix-only', '--bitrate', '96k'], root);
    assert.ok(mixCold.includes('2 fallback to stem'));
    fs.renameSync(path.join(videoDir, 'mock_tts.py.bak'), path.join(videoDir, 'mock_tts.py'));

    runCliCmd(['build', 'demo', '--lang', 'en', '--bitrate', '96k'], root);
    runCliCmd(['audit', 'demo', '--lang', 'en'], root);

    const enLocalePath = path.join(videoDir, 'locales/en.js');
    const origEn = fs.readFileSync(enLocalePath, 'utf8');
    fs.writeFileSync(enLocalePath, origEn.replace('Every pure function stays deterministic.', 'Every pure function， stays deterministic.'), 'utf8');
    runCliCmd(['mix', 'demo', '--lang=en', '--bitrate=96k'], root);
    const enTimings = fs.readFileSync(path.join(videoDir, 'assets/voice/timings.en.js'), 'utf8');
    assert.ok(enTimings.includes('"Every pure function"') && enTimings.includes('"stays deterministic"'));
    fs.writeFileSync(enLocalePath, origEn, 'utf8');
    runCliCmd(['mix', 'demo', '--lang=en', '--bitrate=96k'], root);

    const shotDir = path.join(root, 'audit-shots');
    runCliCmd(['audit', 'demo', '--screenshots', shotDir], root);
    assert.ok(fs.readdirSync(shotDir).length > 0);

    runCliCmd(['init', 'fresh-unbuilt', '--title', 'Fresh Unbuilt'], root);
    runCliCmd(['audit', 'fresh-unbuilt'], root);
    fs.rmSync(path.join(root, 'videos/fresh-unbuilt'), { recursive: true, force: true });

    for (const sub of ['assets/bgm.m4a', 'assets/bgm.en.m4a', 'assets/subtitles.vtt', 'assets/subtitles.srt', 'assets/subtitles.en.vtt', 'assets/subtitles.en.srt']) {
      assert.ok(fs.existsSync(path.join(videoDir, sub)), sub);
    }

    // Render: cold, warm, 2x scale, auto encoder（CSS 失效、--no-bgm 与冲突目录改名已在 pipeline/browser 层专项覆盖）
    const outMp4 = path.join(root, 'demo.mp4');
    const out1 = runCliCmd(['render', 'demo', outMp4, '--fps', '10'], root);
    assert.ok(fs.existsSync(outMp4) && out1.includes('% reused)'));
    const out2 = runCliCmd(['render', 'demo', outMp4, '--fps', '10'], root);
    assert.ok(out2.includes('2/2 scenes hit') && out2.includes('+ audio+bgm'));
    const outScaled = path.join(root, 'demo-2x.mp4');
    assert.ok(runCliCmd(['render', 'demo', outScaled, '--fps', '4', '--scale', '2', '--scene', '0'], root).includes('1280x720 (640x360@2x)'));
    const probe = spawnSync(resolveFfmpeg(PKG_ROOT), ['-v', 'error', '-i', outScaled, '-vframes', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { maxBuffer: 8 * 1024 * 1024 });
    assert.equal(probe.status, 0);
    assert.equal(probe.stdout.length, 1280 * 720 * 3);
    const outAuto = path.join(root, 'demo-auto-enc.mp4');
    const out5 = runCliCmd(['render', 'demo', outAuto, '--fps', '4', '--encoder', 'auto', '--scene', '0'], root);
    assert.ok(fs.existsSync(outAuto) && /\[(h264_nvenc|h264_qsv|h264_amf|libx264)\]/.test(out5));

    // Bundle multi-video & single offline-pack
    const distDir = path.join(root, 'dist');
    runCliCmd(['bundle', 'demo', '--out', distDir], root);
    assert.ok(fs.existsSync(path.join(distDir, 'base/js/engine.js')) && fs.existsSync(path.join(distDir, 'demo/index.html')));
    const offlineSingle = path.join(root, 'dist-offline-single');
    runCliCmd(['bundle', 'demo', '--single', '--offline-pack', '--out', offlineSingle], root);
    assert.ok(fs.existsSync(path.join(offlineSingle, 'offline-manifest.json')));
    assert.ok(fs.readFileSync(path.join(offlineSingle, 'index.html'), 'utf8').includes('data-offline-pack'));

    assertSpecialCharacterAndCasePaths(root);
  });
});
