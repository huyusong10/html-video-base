import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { withAuditSession } from '../../tools/audit-session.mjs';
import { loadVideoSandbox, resolveFfmpeg } from '../../tools/lib/paths.mjs';
import { withTempDir } from '../helpers/temp-dir.mjs';
import { runCliCmd, writeMinimalVideo } from '../helpers/fixtures.mjs';

test('layout recomputes implicit duration and retains scene identity', () => withTempDir('layout-', root => {
  const dir = writeMinimalVideo(root, 'demo', { scenes: 'V.scenes.push({hold:2,lines:[]},{duration:1,lines:[]});' });
  const { V } = loadVideoSandbox(root, 'demo').sandbox;
  const first = V.scenes[0];
  V.config.lead = 2;
  V.layout();
  fs.appendFileSync(path.join(dir, 'video.config.js'), 'V.config.lead=2;');
  assert.equal(first, V.scenes[0]);
  assert.equal(first.duration, loadVideoSandbox(root, 'demo').sandbox.V.scenes[0].duration);
  assert.equal(V.scenes[1].duration, 1);
}));

test('record and interactive inspection do not trigger play/pause hooks', () => withTempDir('audit-hooks-', async root => {
  writeMinimalVideo(root, 'demo', { scenes: 'window.events=[];V.use({onPlay(){events.push("play")},onPause(){events.push("pause")}});V.scene({duration:1,lines:[],build(){},update(){}});' });
  await withAuditSession({ projectRoot: root }, async session => {
    for (const mode of ['record', 'interactive']) {
      const video = await session.openVideo('demo', { mode });
      assert.deepEqual(await video.page.evaluate(() => window.events), []);
      await video.close();
    }
  });
}));

test('failed browser launch releases HTTP listener without forcing process exit', () => {
  const entry = new URL('../../tools/audit-session.mjs', import.meta.url).href;
  const child = spawnSync(process.execPath, ['--input-type=module', '-e',
    'import {withAuditSession} from "' + entry + '"; await withAuditSession({},()=>{}).catch(()=>console.log("failed"));'],
    { env: { ...process.env, CHROME_BIN: path.resolve('package.json') }, encoding: 'utf8', timeout: 8000 });
  assert.equal(child.status, 0, String(child.error || child.stderr));
  assert.match(child.stdout, /failed/);
});

test('partial static registration is rejected before encoding or sampling', () => withTempDir('entry-', async root => {
  const dir = writeMinimalVideo(root);
  fs.appendFileSync(path.join(dir,'video.config.js'), 'V.config.sceneScripts.push("js/second.js");');
  fs.writeFileSync(path.join(dir,'js/second.js'), 'V.scene({id:"two",duration:2,lines:[],build(){},update(){}});');
  await withAuditSession({ projectRoot: root }, async session => {
    await assert.rejects(session.openVideo('demo'), /layout mismatch.*scenes.*2.*1/i);
  });
  assert.throws(() => runCliCmd(['render','demo','--workers','1'],root), /layout mismatch.*scenes/i);
}));

test('分镜与总时长相同也要发现浏览器字幕时间偏移', () => withTempDir('cue-layout-', async root => {
  writeMinimalVideo(root, 'demo', { scenes: `
    V.scene({duration:4,lines:['first'],build(){},update(){}});
    if (typeof location !== 'undefined') V.use({onLayout(){V.scenes[0].subCues[0].start+=0.2;}});
  ` });
  await withAuditSession({projectRoot: root}, async session => {
    await assert.rejects(session.openVideo('demo'), /layout mismatch.*scene 0 subtitle 0 start/);
  });
}));

function compareIncremental(root, before, after) {
  const dir = writeMinimalVideo(root,'demo',{scenes:before});
  fs.appendFileSync(path.join(dir,'video.config.js'),'V.config.ui.hud=false;');
  const out = path.join(root,'sample.mp4');
  function sample(...options) {
    runCliCmd(['render','demo',out,'--workers', options.length?'2':'1',...options],root);
    const rgb = spawnSync(resolveFfmpeg(root), ['-v','error','-ss','0.5','-i',out,'-frames:v','1','-vf','crop=2:2:160:90','-pix_fmt','rgb24','-f','rawvideo','-']);
    assert.equal(rgb.status,0,String(rgb.stderr));
    return rgb.stdout[0] > rgb.stdout[2] ? 'red' : 'blue';
  }
  assert.equal(sample(),'red');
  fs.writeFileSync(path.join(dir,'js/scenes.js'),after);
  assert.equal(sample(),'blue');
  assert.equal(sample('--no-cache','--no-frame-reuse'),'blue');
}

test('incremental render sees global duration and matches a fresh multi-worker render', () => withTempDir('duration-', root => {
  const scenes = n => 'V.scene({duration:1,lines:[],build(r){r.style.background=V.duration>3?"blue":"red";},update(){}});V.scene({duration:'+n+',lines:[],build(){},update(){}});';
  compareIncremental(root, scenes(1), scenes(3));
}));

test('公共函数读取另一幕的自定义字段时，增量成片与关闭缓存一致', () => withTempDir('indirect-', root => {
  const scenes = color => `function palette(){ const all = V.scenes; return all[1].color; }
    V.scene({duration:1,lines:[],build(r){r.style.background=palette();},update(){}});
    V.scene({duration:1,color:"${color}",lines:[],build(){},update(){}});`;
  compareIncremental(root, scenes('red'), scenes('blue'));
}));

test('语言布局失败恢复上一幕、宿主与位置，并允许直接重试相同语言', () => withTempDir('locale-rollback-', async root => {
  const dir = writeMinimalVideo(root,'demo',{
    scenes:'V.scene({id:"one",title:"CN",duration:4,lines:[],livePause:false,build(r){r.textContent=V.getActiveLang();},update(){}});',
  });
  fs.appendFileSync(path.join(dir,'video.config.js'),'V.config.lang="zh-CN";V.config.locales=["zh-CN","en"];');
  fs.mkdirSync(path.join(dir,'locales'));
  fs.writeFileSync(path.join(dir,'locales/en.js'),'V.locale("en",{scenes:{one:{title:"English"}}});');
  await withAuditSession({projectRoot:root},async session => {
    const {page} = await session.openVideo('demo',{mode:'interactive'});
    const result = await page.evaluate(async () => {
      V.player.seek(1.5);
      const read = () => [V.getActiveLang(), V.player.locale.getSnapshot().code, V.player.locale.getSnapshot().pending,
        V.player.getState().sceneIndex, V.player.getState().now, document.querySelector('#stage .scene')?.textContent, V.scenes[0].title];
      const previous = read();
      const root = V.scenes[0].root;
      V.use({onLayout(){if(V.getActiveLang()==='en' && !this.failed){this.failed=true;throw Error('layout failure');}}});
      const failure = await V.player.locale.setLanguage('en').catch(e => e.message);
      const restored = read();
      const retained = root.isConnected && V.scenes[0].root === root;
      await V.player.locale.setLanguage('en');
      return {failure,previous,restored,retained,retry:read()};
    });
    assert.equal(result.failure,'layout failure');
    assert.ok(result.retained);
    assert.deepEqual(result.restored,result.previous);
    assert.deepEqual(result.retry,['en','en',null,0,1.5,'en','English']);
  });
}));

test('新幕构建失败时保留上一幕、字幕与帧位置，随后能再次定位', () => withTempDir('scene-retry-', async root => {
  writeMinimalVideo(root, 'demo', { scenes: `
    V.scene({id:'one',duration:2,lines:[],livePause:false,build(r){r.textContent='one';V.setSubLayout('left')},update(){}});
    V.scene({id:'two',duration:2,lines:[],livePause:false,build(r){
      V.setSubLayout('right');
      if (!window.acceptCut) throw Error('build rejected');
      r.textContent='two';
    },update(){}});
  ` });
  await withAuditSession({ projectRoot: root }, async session => {
    const { page } = await session.openVideo('demo', { mode: 'interactive' });
    const result = await page.evaluate(() => {
      V.player.seek(0.5);
      const before = V.scenes[0].root;
      const read = () => [V.player.getState().now, V.getFrameState().now, V.getFrameState().sceneIndex,
        V.player.getState().sceneIndex, document.querySelector('#subs').dataset.subPos,
        ...Array.from(document.querySelectorAll('#stage .scene'), el => el.textContent)];
      const previous = read();
      let failure;
      try { V.player.seek(2.5); } catch (error) { failure = error.message; }
      const restored = read(), connected = before.isConnected;
      window.acceptCut = true;
      V.player.seek(2.5);
      return { previous, failure, restored, connected, retry: read() };
    });
    assert.equal(result.failure, 'build rejected');
    assert.deepEqual(result.restored, result.previous);
    assert.ok(result.connected);
    assert.deepEqual(result.retry, [2.5, 2.5, 1, 1, 'right', 'two']);
  });
}));

test('首帧失败取消并行的受管画面初始化，保留原始错误', () => withTempDir('startup-cancel-', async root => {
  const dir = writeMinimalVideo(root, 'demo', { bodyPre:'<script src="../base/js/loading.js"></script>' });
  fs.appendFileSync(path.join(dir,'js/scenes.js'), `
    let started;
    const pending = new Promise(resolve => {started = resolve});
    window.events = [];
    const common = { startup:true, element:()=>document.getElementById('stage'), prepare(){} };
    V.managedSource({...common, id:'slow', initialize({signal}){
      signal.addEventListener('abort',()=>events.push('cancel'));
      started();
      return new Promise(()=>{});
    }, dispose(){events.push('dispose')}});
    V.managedSource({...common, id:'reject', async initialize(){await pending;throw Error('startup rejected')}});
    V.whenPlayerReady().catch(error=>window.bootFailure=error.message);
  `);
  await withAuditSession({projectRoot:root}, async session => {
    const page = await session.openPage('/demo/');
    await page.waitForFunction(()=>window.bootFailure);
    const outcome = await page.evaluate(()=>[window.bootFailure, window.events]);
    assert.match(outcome[0], /reject.*startup rejected/);
    assert.deepEqual(outcome[1], ['cancel','dispose']);
  });
}));

test('natural completion fires once per play and a failed queued locale retains the last success', () => withTempDir('end-once-', async root => {
  const dir = writeMinimalVideo(root,'demo',{
    scenes:'window.ends=0;V.use({onEnded(){window.ends++}});V.scene({id:"one",duration:0.4,lines:[],build(){},update(){}});',
  });
  fs.appendFileSync(path.join(dir,'video.config.js'),'V.config.locales=["zh-CN","en","missing"];');
  fs.mkdirSync(path.join(dir,'locales'));
  fs.writeFileSync(path.join(dir,'locales/en.js'),'V.locale("en",{scenes:{one:{title:"English"}}});');
  await withAuditSession({projectRoot:root},async session => {
    const { page } = await session.openVideo('demo',{mode:'interactive'});
    assert.deepEqual(await page.evaluate(async () => {
      await Promise.all([V.setLang('en'),V.setLang('missing')]);
      return [V.getActiveLang(),V.scenes[0].title];
    }),['en','English']);
    for (const n of [1,2]) {
      await page.evaluate(() => V.player.playback.play());
      await page.waitForFunction(count => window.ends >= count,n,{timeout:5000});
      assert.equal(await page.evaluate(() => window.ends),n);
    }
  });
}));
