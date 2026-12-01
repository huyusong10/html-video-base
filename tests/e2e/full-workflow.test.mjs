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

  for (const [mode, extension, flags] of [['render', 'MP4', ['--workers', '1']], ['storyboard', 'HtMl', []]]) {
    const scRoot = path.join(root, 'output-shortcuts', mode);
    const scId = `video.${extension}`;
    fs.cpSync(dir, path.join(scRoot, 'videos', scId), { recursive: true });
    for (const explicitId of [false, true]) {
      const out = path.join(scRoot, `${explicitId ? 'explicit' : '导出 文件'}.${extension}`);
      runCliCmd([mode, ...(explicitId ? [scId] : []), out, ...flags], scRoot);
      assert.ok(fs.statSync(out).size > 0);
      if (mode === 'storyboard') {
        assert.match(fs.readFileSync(out, 'utf8'), /data:image\/jpeg;base64,/);
      } else {
        const d = spawnSync(resolveFfmpeg(PKG_ROOT), ['-loglevel', 'error', '-i', out, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-']);
        assert.equal(d.status, 0);
        assert.equal(d.stdout.length, 320 * 180 * 3 * 2);
      }
    }
  }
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

    // Render: cold, warm, CSS invalidation, --no-bgm, 2x scale, auto encoder
    const outMp4 = path.join(root, 'demo.mp4');
    const out1 = runCliCmd(['render', 'demo', outMp4, '--fps', '10'], root);
    assert.ok(fs.existsSync(outMp4) && out1.includes('% reused)'));
    const out2 = runCliCmd(['render', 'demo', outMp4, '--fps', '10'], root);
    assert.ok(out2.includes('2/2 scenes hit') && out2.includes('+ audio+bgm'));
    fs.appendFileSync(path.join(videoDir, 'style.css'), '\n.s2-box { letter-spacing: 0.02em; }\n', 'utf8');
    const outCss = runCliCmd(['render', 'demo', outMp4, '--fps', '10'], root);
    assert.ok(outCss.includes('0/2 scenes hit'));
    const outNoBgm = path.join(root, 'demo-nobgm.mp4');
    assert.ok(runCliCmd(['render', 'demo', outNoBgm, '--fps', '10', '--no-bgm'], root).includes('+ audio ->'));
    const outScaled = path.join(root, 'demo-2x.mp4');
    assert.ok(runCliCmd(['render', 'demo', outScaled, '--fps', '4', '--scale', '2', '--scene', '0'], root).includes('1280x720 (640x360@2x)'));
    const probe = spawnSync(resolveFfmpeg(PKG_ROOT), ['-v', 'error', '-i', outScaled, '-vframes', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { maxBuffer: 8 * 1024 * 1024 });
    assert.equal(probe.status, 0);
    assert.equal(probe.stdout.length, 1280 * 720 * 3);
    const outAuto = path.join(root, 'demo-auto-enc.mp4');
    const out5 = runCliCmd(['render', 'demo', outAuto, '--fps', '4', '--encoder', 'auto', '--scene', '0'], root);
    assert.ok(fs.existsSync(outAuto) && /\[(h264_nvenc|h264_qsv|h264_amf|libx264)\]/.test(out5));

    // Bundle multi-video, single, offline-pack & collision isolation
    const distDir = path.join(root, 'dist');
    runCliCmd(['bundle', 'demo', '--out', distDir], root);
    assert.ok(fs.existsSync(path.join(distDir, 'base/js/engine.js')) && fs.existsSync(path.join(distDir, 'demo/index.html')));
    const offlineSingle = path.join(root, 'dist-offline-single');
    runCliCmd(['bundle', 'demo', '--single', '--offline-pack', '--out', offlineSingle], root);
    assert.ok(fs.existsSync(path.join(offlineSingle, 'offline-manifest.json')));
    assert.ok(fs.readFileSync(path.join(offlineSingle, 'index.html'), 'utf8').includes('data-offline-pack'));

    fs.mkdirSync(path.join(root, 'videos/assets'), { recursive: true });
    fs.mkdirSync(path.join(root, 'videos/themes'), { recursive: true });
    fs.writeFileSync(path.join(root, 'videos/assets/collide.svg'), '<svg>SHARED</svg>', 'utf8');
    fs.writeFileSync(path.join(videoDir, 'assets/collide.svg'), '<svg>LOCAL</svg>', 'utf8');
    fs.writeFileSync(path.join(root, 'videos/themes/collision-test.css'), '.t-col{background:url(../assets/collide.svg);mask:url(my-assets/collide.svg)}\n', 'utf8');
    fs.appendFileSync(path.join(videoDir, 'js/s02.js'), '\nvoid "../assets/collide.svg"; void "assets/collide.svg";\n', 'utf8');
    const colDir = path.join(root, 'dist-single-collision');
    runCliCmd(['bundle', 'demo', '--single', '--out', colDir], root);
    assert.equal(fs.readFileSync(path.join(colDir, 'assets/collide.svg'), 'utf8'), '<svg>LOCAL</svg>');
    assert.equal(fs.readFileSync(path.join(colDir, 'shared-assets/collide.svg'), 'utf8'), '<svg>SHARED</svg>');
    assert.ok(fs.readFileSync(path.join(colDir, 'themes/collision-test.css'), 'utf8').includes('../shared-assets/collide.svg'));

    assertSpecialCharacterAndCasePaths(root);
  });
});
