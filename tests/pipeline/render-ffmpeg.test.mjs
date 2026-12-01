// FFmpeg 编码器早退/启动失败、最终封装原子替换、容器格式保留与多进程并行分片渲染集成测试
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { PKG_ROOT, resolveFfmpeg } from '../../tools/lib/paths.mjs';
import { withTempDir } from '../helpers/temp-dir.mjs';

const renderScript = path.join(PKG_ROOT, 'tools/render.mjs');

test('encoder early exit and spawn failure preserve existing output', async () => {
  await withTempDir('render-encoder-', async root => {
    const videoDir = path.join(root, 'videos/demo');
    fs.mkdirSync(path.join(videoDir, 'js'), { recursive: true });
    fs.writeFileSync(path.join(videoDir, 'index.html'), '<!doctype html><html><head><link rel="stylesheet" href="../base/css/base.css"></head><body><script src="../base/js/engine.js"></script><script src="video.config.js"></script><script src="js/scenes.js"></script><script>V.boot();const seek=V.seekToAsync;V.seekToAsync=async t=>{await new Promise(resolve=>setTimeout(resolve,40));return seek(t);};</script></body></html>');
    fs.writeFileSync(path.join(videoDir, 'video.config.js'), 'V.config={width:320,height:180,fps:30,audioSrc:false,bgm:false,ui:{hud:false},sceneScripts:["js/scenes.js"]};');
    fs.writeFileSync(path.join(videoDir, 'js/scenes.js'), 'V.scene({duration:1,lines:[],build(root){root.style.background="red";},update(){}});');
    const outPath = path.join(root, 'previous-output.mp4');
    fs.writeFileSync(outPath, 'previous successful output');
    const invalidExecutable = path.join(root, 'invalid-encoder.txt');
    fs.writeFileSync(invalidExecutable, 'This file is not an executable.');
    for (const [label, ffmpeg] of [['early-exit', process.execPath], ['spawn-failure', invalidExecutable]]) {
      const result = spawnSync(process.execPath, [renderScript, 'demo', outPath, '--workers', '1', '--no-frame-reuse'], {
        cwd: root, encoding: 'utf8', timeout: 60000,
        env: { ...process.env, VIDEO_PROJECT_ROOT: root, FFMPEG_BIN: ffmpeg },
      });
      assert.equal(result.error, undefined, label);
      assert.notEqual(result.status, 0, label);
      assert.doesNotMatch(result.stderr, /Unhandled 'error' event/);
      assert.match(result.stderr, /ffmpeg/i);
      assert.equal(fs.readFileSync(outPath, 'utf8'), 'previous successful output');
    }
  });
});

test('final mux failure preserves existing output, atomic replacement and explicit mkv container', async () => {
  await withTempDir('render-mux-', async root => {
    const ffmpegBin = resolveFfmpeg(PKG_ROOT);
    const videoDir = path.join(root, 'videos/demo');
    const outputDir = path.join(root, '输出 文件');
    const outPath = path.join(outputDir, 'existing.mp4');
    fs.mkdirSync(videoDir, { recursive: true });
    fs.mkdirSync(outputDir, { recursive: true });
    fs.writeFileSync(path.join(outputDir, 'unrelated.tmp.mp4'), 'unrelated temporary file');
    fs.writeFileSync(path.join(videoDir, 'index.html'), '<!doctype html><html><head><link rel="stylesheet" href="../base/css/base.css"></head><body><script src="../base/js/engine.js"></script><script src="video.config.js"></script><script src="scenes.js"></script><script>V.boot()</script></body></html>');
    fs.writeFileSync(path.join(videoDir, 'video.config.js'), 'V.config={width:320,height:180,fps:2,audioSrc:false,bgm:false,ui:{hud:false},sceneScripts:["scenes.js"]};');

    const writeScene = color => fs.writeFileSync(path.join(videoDir, 'scenes.js'), `V.scene({duration:1,lines:[],build(root){root.style.background=${JSON.stringify(color)};},update(){}});`);
    const runRender = (launcher = null, target = outPath) => {
      const args = [renderScript, 'demo', target, '--workers', '1'];
      if (launcher) args.unshift(launcher);
      const result = spawnSync(process.execPath, args, {
        cwd: root, encoding: 'utf8', timeout: 60000,
        env: { ...process.env, VIDEO_PROJECT_ROOT: root, FFMPEG_BIN: ffmpegBin },
      });
      assert.equal(result.error, undefined);
      return result;
    };
    const decodeColors = (target = outPath) => {
      const result = spawnSync(ffmpegBin, ['-loglevel', 'error', '-i', target, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { timeout: 15000 });
      assert.equal(result.status, 0);
      const frameBytes = 320 * 180 * 3;
      assert.equal(result.stdout.length, 2 * frameBytes);
      return [0, 1].map(frame => Array.from(result.stdout.subarray(frame * frameBytes + (90 * 320 + 160) * 3, frame * frameBytes + (90 * 320 + 160) * 3 + 3)));
    };
    const assertOutputDirectory = () => {
      assert.deepEqual(fs.readdirSync(outputDir).sort(), ['existing.mp4', 'unrelated.tmp.mp4']);
      assert.equal(fs.readFileSync(path.join(outputDir, 'unrelated.tmp.mp4'), 'utf8'), 'unrelated temporary file');
    };
    const writeFailingLauncher = (failToStart = false) => {
      const failingMux = path.join(root, 'fail-mux.mjs');
      fs.writeFileSync(failingMux, 'import fs from "node:fs";fs.writeFileSync(process.argv.at(-1),"partial failed mux");process.stderr.write("Intentional mux failure after opening output\\n");process.exit(9);');
      const launcher = path.join(root, failToStart ? 'launch-missing-mux.mjs' : 'launch-render.mjs');
      const injectedCommand = failToStart ? path.join(root, 'missing-final-mux-executable') : process.execPath;
      const injectedArgs = failToStart ? 'args' : '[failingMux,...args]';
      fs.writeFileSync(launcher, [
        'import childProcess from "node:child_process";',
        'import { syncBuiltinESMExports } from "node:module";',
        'import { pathToFileURL } from "node:url";',
        'const original = childProcess.spawn;',
        `const failingMux = ${JSON.stringify(failingMux)};`,
        'childProcess.spawn = function(file,args,options){',
        `  if(file===process.env.FFMPEG_BIN && args.includes("concat"))return original(${JSON.stringify(injectedCommand)},${injectedArgs},options);`,
        '  return original(file,args,options);',
        '};',
        'syncBuiltinESMExports();',
        'const [rs,...args]=process.argv.slice(2);',
        'process.argv=[process.execPath,rs,...args];',
        'await import(pathToFileURL(rs).href);',
      ].join('\n'));
      return launcher;
    };

    writeScene('teal');
    assert.equal(runRender().status, 0);
    for (const [r, g, b] of decodeColors()) assert.ok(r < 10 && g > 110 && g < 140 && b > 110 && b < 140);
    assertOutputDirectory();

    const before = fs.readFileSync(outPath);
    for (const failToStart of [false, true]) {
      const failed = runRender(writeFailingLauncher(failToStart));
      assert.notEqual(failed.status, 0);
      assert.match(failed.stderr, failToStart ? /ENOENT/ : /Intentional mux failure after opening output/);
      assert.doesNotMatch(failed.stderr, /Unhandled 'error' event/);
      assert.match(failed.stdout, /cache 1\/1 scenes hit/);
      assert.ok(before.equals(fs.readFileSync(outPath)));
      assert.equal(fs.existsSync(path.join(root, '.runtime', `render-demo-${failed.pid}`)), false);
      assertOutputDirectory();
    }

    writeScene('blue');
    assert.equal(runRender().status, 0);
    for (const [r, g, b] of decodeColors()) assert.ok(r < 10 && g < 10 && b > 240);
    assertOutputDirectory();

    const formatDir = path.join(root, '格式 校验');
    const mkvPath = path.join(formatDir, 'video.mkv');
    assert.equal(runRender(null, mkvPath).status, 0);
    assert.equal(fs.readFileSync(mkvPath).subarray(0, 4).toString('hex'), '1a45dfa3');
    for (const [r, g, b] of decodeColors(mkvPath)) assert.ok(r < 10 && g < 10 && b > 240);

    const unsupportedPath = path.join(formatDir, 'previous.js');
    fs.writeFileSync(unsupportedPath, 'previous JavaScript content');
    assert.notEqual(runRender(null, unsupportedPath).status, 0);
    assert.equal(fs.readFileSync(unsupportedPath, 'utf8'), 'previous JavaScript content');
  });
});

test('parallel multi-worker chunking, scene cache reuse, and chunk/merge failure isolation', async () => {
  await withTempDir('render-parallel-', async parent => {
    const ffmpegBin = resolveFfmpeg(PKG_ROOT);
    const suite = path.join(parent, '分片 缓存');
    const roots = ['sequential', 'parallel', 'chunk-failure', 'merge-failure'].map(name => path.join(suite, name));
    for (const root of roots) {
      const dir = path.join(root, 'videos/demo');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'index.html'), '<!doctype html><html><head><link rel="stylesheet" href="../base/css/base.css"></head><body><script src="../base/js/engine.js"></script><script src="video.config.js"></script><script src="scenes.js"></script><script>V.boot()</script></body></html>');
      fs.writeFileSync(path.join(dir, 'video.config.js'), 'V.config={width:320,height:180,fps:6,audioSrc:false,bgm:false,lead:0,gap:0,tail:0,ui:{hud:false,livePause:false},sceneScripts:["scenes.js"]};');
      fs.writeFileSync(path.join(dir, 'scenes.js'), 'V.scene({duration:13.1,transition:"none",lines:[],build(){},update(t){this.root.style.background=t<6.5?"#ff0000":"#0000ff";}});V.scene({duration:1,transition:"none",lines:[],build(root){root.style.background="#00ff00";},update(){}});');
    }

    const writeLauncher = (root, failure = '') => {
      const file = path.join(root, 'launch.mjs');
      const failing = path.join(root, 'fail.mjs');
      fs.writeFileSync(failing, 'import fs from "node:fs";fs.writeFileSync(process.argv.at(-1),"partial");console.error("Intentional parallel render failure");process.exit(9);');
      fs.writeFileSync(file, [
        'import os from "node:os";import cp from "node:child_process";',
        'import {syncBuiltinESMExports} from "node:module";import {pathToFileURL} from "node:url";',
        'os.availableParallelism=()=>8;',
        `const failure=${JSON.stringify(failure)},failing=${JSON.stringify(failing)};`,
        'const original=cp.spawn;cp.spawn=function(bin,args,opts){',
        'const chunk=failure==="chunk"&&args.includes("image2pipe")&&args.at(-1).includes("scene-0-part-1.mp4");',
        'const merge=failure==="merge"&&args.includes("concat")&&args.at(-1).includes("render-cache");',
        'return chunk||merge?original(process.execPath,[failing,...args],opts):original(bin,args,opts);};',
        'syncBuiltinESMExports();const [script,...args]=process.argv.slice(2);process.argv=[process.execPath,script,...args];await import(pathToFileURL(script).href);',
      ].join('\n'));
      return file;
    };
    const runRender = (root, workers, failure = '') => spawnSync(process.execPath, [writeLauncher(root, failure), renderScript, 'demo', path.join(root, 'output.mp4'), '--workers', String(workers)], {
      cwd: root, encoding: 'utf8', timeout: 90000,
      env: { ...process.env, VIDEO_PROJECT_ROOT: root, FFMPEG_BIN: ffmpegBin },
    });

    for (const [index, workers] of [1, 2].entries()) {
      const result = runRender(roots[index], workers);
      assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
      if (workers === 2) assert.match(result.stdout, /2 workers, 1 encoder threads\/worker, 3 chunks/);
      const decoded = spawnSync(ffmpegBin, ['-v', 'error', '-i', path.join(roots[index], 'output.mp4'), '-map', '0:v:0', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { maxBuffer: 32 * 1024 * 1024 });
      assert.equal(decoded.status, 0);
      const bytes = 320 * 180 * 3;
      assert.equal(decoded.stdout.length, bytes * 85);
      for (let i = 0; i < 85; i++) {
        const pixel = decoded.stdout.subarray(i * bytes + (90 * 320 + 160) * 3, i * bytes + (90 * 320 + 160) * 3 + 3);
        const expected = i < 39 ? 0 : i < 79 ? 2 : 1;
        assert.ok(pixel[expected] > 220 && [...pixel].filter((_, ch) => ch !== expected).every(v => v < 30));
      }
    }

    const cache = root => fs.readdirSync(path.join(root, '.runtime/render-cache/demo')).sort();
    const before = cache(roots[1]);
    assert.equal(before.length, 2);
    assert.deepEqual(before, cache(roots[0]));
    const warm = runRender(roots[1], 1);
    assert.equal(warm.status, 0);
    assert.match(warm.stdout, /cache 2\/2 scenes hit/);

    for (const [index, mode] of ['chunk', 'merge'].entries()) {
      const root = roots[index + 2];
      fs.writeFileSync(path.join(root, 'output.mp4'), 'previous complete output');
      const failed = runRender(root, 2, mode);
      assert.notEqual(failed.status, 0);
      assert.match(failed.stderr, /Intentional parallel render failure/);
      assert.equal(fs.readFileSync(path.join(root, 'output.mp4'), 'utf8'), 'previous complete output');
      assert.equal(cache(root).some(name => name.startsWith('s00-')), false);
      assert.equal(fs.readdirSync(path.join(root, '.runtime')).some(name => name.startsWith('render-demo-')), false);
    }
  });
});
