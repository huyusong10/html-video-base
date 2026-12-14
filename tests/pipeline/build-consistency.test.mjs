import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { withTempDir } from '../helpers/temp-dir.mjs';
import { runCliCmd, setupBuiltDemoProject, writeMinimalVideo } from '../helpers/fixtures.mjs';
import { BUILD_RECORD, checkDelivery } from '../../tools/lib/build-record.mjs';

function artifacts(dir) {
  return Object.fromEntries(['voice/timings.js','soundtrack.m4a','bgm.m4a','subtitles.srt','subtitles.vtt'].map(rel =>
    [rel, createHash('sha256').update(fs.readFileSync(path.join(dir, 'assets', rel))).digest('hex')]));
}

test('failed build leaves complete last revision and blocks stale delivery until rebuilt', { timeout: 180000 }, () => withTempDir('build-recovery-', root => {
  const dir = setupBuiltDemoProject(root);
  const old = artifacts(dir);
  const config = path.join(dir,'video.config.js');
  const scene = path.join(dir,'js/s02.js');
  const original = fs.readFileSync(config,'utf8');
  const bundle = () => runCliCmd(['bundle','demo','--single','--out','public'],root);
  bundle();
  fs.writeFileSync(path.join(root,'public','sentinel'), 'old');
  fs.writeFileSync(scene,fs.readFileSync(scene,'utf8').replace('所有画面','修改后所有画面'));
  fs.appendFileSync(config,'V.config.audioTargetLufs="bad";');
  assert.throws(() => runCliCmd(['build','demo'],root), /audioTargetLufs/);
  assert.deepEqual(artifacts(dir),old);
  fs.writeFileSync(config,original);
  assert.throws(bundle,/stale|outdated/i);
  assert.equal(fs.readFileSync(path.join(root,'public','sentinel'),'utf8'),'old');
  assert.throws(() => runCliCmd(['render','demo'],root),/stale|outdated/i);
  fs.appendFileSync(scene, '\nif(typeof location!=="undefined") throw Error("visual failure");');
  assert.throws(() => runCliCmd(['build','demo','--visual'],root), /visual failure|VISUAL|layout mismatch/);
  assert.deepEqual(artifacts(dir),old);
  fs.writeFileSync(scene,fs.readFileSync(scene,'utf8').split('\nif(typeof location')[0]);
  runCliCmd(['build','demo'],root);
  assert.notEqual(artifacts(dir)['voice/timings.js'],old['voice/timings.js']);
  bundle();
  fs.appendFileSync(config,'V.config.tts.speed=1.3;');
  assert.throws(() => runCliCmd(['mix','demo'],root), /Voice configuration changed/);
  fs.writeFileSync(config,original);
  fs.appendFileSync(path.join(dir,'assets/soundtrack.m4a'),'bad');
  assert.throws(() => runCliCmd(['verify','demo'],root), /Stale or missing artifact/);
  assert.throws(bundle,/Stale or missing artifact/);
}));

test('只重建英文时仍逐轨检查旧版中文媒体，英文可单独交付', {timeout:120000}, () => withTempDir('legacy-tracks-', root => {
  const dir = setupBuiltDemoProject(root);
  fs.unlinkSync(path.join(dir, BUILD_RECORD));
  const scene = path.join(dir,'js/s02.js');
  const source = fs.readFileSync(scene,'utf8');
  fs.writeFileSync(scene, source.replace('所有画面','新版画面'));
  runCliCmd(['build','demo','--lang','en'],root);
  checkDelivery(root,'demo','en');
  assert.throws(() => checkDelivery(root,'demo',''),/stale.*demo/i);
  assert.throws(() => runCliCmd(['bundle','demo','--single','--out','public'],root),/stale.*demo/i);
  fs.writeFileSync(scene,source);
  checkDelivery(root,'demo');
  fs.appendFileSync(path.join(dir, 'assets/voice/timings.js'), '\nV.voice.bakedLayout.scenes[0].cues[0][0]+=0.25;');
  assert.throws(() => checkDelivery(root, 'demo'), /demo\/base.*S0L0 cue drifted/);
  checkDelivery(root, 'demo', 'en');
}));

test('草稿可以携带时序占位脚本，但不能用它交付已有的配音', () => withTempDir('draft-timings-', root => {
  const dir = writeMinimalVideo(root, 'demo', { config: 'V.config={sceneScripts:["js/scenes.js"]};' });
  const voice = path.join(dir, 'assets/voice');
  fs.mkdirSync(voice, { recursive: true });
  const file = path.join(voice, 'timings.js');
  fs.copyFileSync(new URL('../../templates/starter/assets/voice/timings.js', import.meta.url), file);
  checkDelivery(root, 'demo', '');
  checkDelivery(root, 'demo');
  fs.writeFileSync(file, 'throw Error("invalid draft");');
  assert.throws(() => checkDelivery(root, 'demo'), /Invalid legacy timings.*invalid draft/);
  fs.writeFileSync(file, 'globalThis.V = globalThis.V || {};');
  fs.writeFileSync(path.join(dir, 'assets/soundtrack.m4a'), 'old audio');
  assert.throws(() => checkDelivery(root, 'demo', ''), /Invalid legacy timings/);
  assert.throws(() => checkDelivery(root, 'demo'), /Invalid legacy timings/);
}));

test('动态语言文件标记错误或仅执行一半时阻止交付', () => withTempDir('voice-locale-', root => {
  const dir = writeMinimalVideo(root);
  const voice = path.join(dir, 'assets/voice');
  fs.mkdirSync(voice, {recursive:true});
  const file = path.join(voice, 'timings.fr.js');
  fs.writeFileSync(file, 'V.voice={lang:"en",durations:[[]]};');
  assert.throws(() => checkDelivery(root, 'demo'), /demo\/fr.*Voice locale mismatch/);
  fs.writeFileSync(file, 'V.voice={lang:"fr",durations:[[]]};throw Error("broken timing");');
  assert.throws(() => checkDelivery(root, 'demo'), /Invalid legacy timings.*broken timing/);
  fs.writeFileSync(file, 'V.voice={lang:"fr",durations:[[]]};');
  checkDelivery(root, 'demo');
}));

test('bundle reports actual override digest and the external runtime requirement', () => withTempDir('identity-',async root => {
  const { bundleSingleVideo } = await import('../../tools/bundle.mjs');
  writeMinimalVideo(root);
  const engine = path.join(root,'videos/base/js/engine.js');
  fs.mkdirSync(path.dirname(engine), {recursive:true});
  const bundled = new URL('../../runtime/base/js/engine.js', import.meta.url);
  const source = fs.readFileSync(bundled,'utf8').replace(/'VERSION', \{ value: "[^"]+"/, "'VERSION', { value: \"local-test\"");
  fs.writeFileSync(engine,source);
  for (const includeRuntime of [true,false]) {
    const out = path.join(root,'public');
    bundleSingleVideo('demo',out,root,{includeRuntime});
    const {runtime,engineVersion} = JSON.parse(fs.readFileSync(path.join(out,'html-video-package.json')));
    if (includeRuntime) {
      assert.equal(runtime.declaredEngineVersion,'local-test');
      assert.equal(runtime.sha256['js/engine.js'],createHash('sha256').update(source).digest('hex'));
    } else {
      assert.equal(runtime.expectedEngineVersion,engineVersion);
      assert.deepEqual(runtime.requiredOverrides,['js/engine.js']);
    }
  }
}));
