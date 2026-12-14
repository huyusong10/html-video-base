// 渲染增量缓存身份（场景源码粒度、资产边界、CSS @import、语音能量/词锚与输出隔离）单测
import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { RUNTIME_DIR } from '../helpers/temp-dir.mjs';

fs.mkdirSync(RUNTIME_DIR, { recursive: true });
const root = fs.mkdtempSync(path.join(RUNTIME_DIR, 'render-cache-identity-'));
const prevProjectRoot = process.env.VIDEO_PROJECT_ROOT;
process.env.VIDEO_PROJECT_ROOT = root;

const { buildCachedSceneSegments } = await import('../../tools/render.mjs');
const { sceneCacheRisk } = await import('../../tools/lib/render-cache.mjs');
const { loadVideoSandbox } = await import('../../tools/lib/paths.mjs');
const shared = path.join(root, 'videos/assets');
fs.mkdirSync(shared, { recursive: true });
const svg = '<svg xmlns="http://www.w3.org/2000/svg"><rect width="100" height="100" fill="red"/></svg>';

after(() => {
  if (prevProjectRoot === undefined) delete process.env.VIDEO_PROJECT_ROOT;
  else process.env.VIDEO_PROJECT_ROOT = prevProjectRoot;
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
});

function createFixture(id, script) {
  const dir = path.join(root, 'videos', id);
  fs.mkdirSync(path.join(dir, 'js'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'assets'));
  fs.mkdirSync(path.join(dir, 'components'));
  fs.writeFileSync(path.join(dir, 'video.config.js'), 'V.config={width:320,height:180,audioSrc:false,bgm:false,ui:{hud:false},sceneScripts:["js/scenes.js"]};');
  fs.writeFileSync(path.join(dir, 'js/scenes.js'), script);
  const key = () => {
    const { sandbox } = loadVideoSandbox(root, id);
    return buildCachedSceneSegments(sandbox.V, sandbox.V.config, id, dir, 4, 320, 180, 4, '')[0].partPath;
  };
  return { dir, key };
}

function assertChanged(key, before, label) {
  const changed = key();
  assert.notEqual(changed, before, label);
  assert.equal(key(), changed, 'Stable inputs must retain their cache identity');
}

function imageScene(src) {
  return `V.scene({duration:1,lines:[],build(root){root.append(V.u.h('img',{src:${JSON.stringify(src)}}));},update(){}});`;
}

function writeVoiceData(dir, data) {
  fs.mkdirSync(path.join(dir, 'assets/voice'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'assets/voice/timings.js'), 'V.voice=' + JSON.stringify(data) + ';');
}

describe('render cache identity', () => {
  test('entry style and transitive @import stylesheet dependencies', () => {
    {
      const { dir, key } = createFixture('entry-style', 'V.scene({duration:1,lines:[],build(){},update(){}});');
      fs.writeFileSync(path.join(dir, 'index.html'), '<link href="../palette.css" rel="stylesheet">');
      const css = path.join(root, 'videos/palette.css');
      fs.writeFileSync(css, '#stage{background:red}');
      const before = key();
      fs.writeFileSync(css, '#stage{background:blue}');
      assertChanged(key, before, 'Changing a linked stylesheet outside the video directory must invalidate its cache');
    }
    {
      const { dir, key } = createFixture('imported-styles', 'V.scene({duration:1,lines:[],build(){},update(){}});');
      fs.writeFileSync(path.join(dir, 'index.html'), '<style>@import url("style.css");</style>');
      fs.writeFileSync(path.join(dir, 'style.css'), String.raw`@import /* gap */ url(../imported\20 theme.css?v=2) layer(theme) screen;`);
      fs.writeFileSync(path.join(root, 'videos/imported theme.css'), '@import "/palette-deep.css"; @import "imported%20theme.css";');
      const palette = path.join(root, 'videos/palette-deep.css');
      const missing = key();
      fs.writeFileSync(palette, '#stage{background:red}');
      assertChanged(key, missing, 'Adding a transitive CSS import must invalidate the cache');
      const red = key();
      fs.writeFileSync(palette, '#stage{background:blue}');
      assertChanged(key, red, 'Changing a transitive CSS import must invalidate the cache');
      fs.unlinkSync(palette);
      assert.equal(key(), missing);
    }
  });

  test('scene field boundaries, visual assets, nested stylesheets and output exclusion', () => {
    {
      const scene = (id, title) => `V.scene({id:${JSON.stringify(id)},title:${JSON.stringify(title)},duration:1,lines:[],build(root){root.textContent=this.title;},update(){}});`;
      const { dir, key } = createFixture('scene-fields', scene('a|b', 'c'));
      const before = key();
      fs.writeFileSync(path.join(dir, 'js/scenes.js'), scene('a', 'b|c'));
      assertChanged(key, before);
    }
    {
      const { dir, key } = createFixture('asset-changes', imageScene('assets/probe.svg'));
      const asset = path.join(dir, 'assets/probe.svg');
      const missing = key();
      fs.writeFileSync(asset, svg);
      const added = key();
      assert.notEqual(added, missing);
      assert.equal(key(), added);
      fs.writeFileSync(asset, svg.replace('red', 'blue'));
      assertChanged(key, added);
      fs.unlinkSync(asset);
      assert.equal(key(), missing);
    }
    {
      const { dir, key } = createFixture('asset-owner', imageScene('../assets/owner.svg'));
      fs.writeFileSync(path.join(shared, 'owner.svg'), svg);
      const before = key();
      fs.copyFileSync(path.join(shared, 'owner.svg'), path.join(dir, 'assets/owner.svg'));
      fs.unlinkSync(path.join(shared, 'owner.svg'));
      assertChanged(key, before);
    }
    for (const extra of [false, true]) {
      const folder = extra ? 'components' : 'assets';
      const { dir, key } = createFixture(extra ? 'extra-boundary' : 'asset-boundary', imageScene(`${folder}/b.svg`));
      const assets = path.join(dir, folder);
      fs.writeFileSync(path.join(assets, 'a.txt'), 'notes');
      fs.writeFileSync(path.join(assets, 'b.svg'), svg);
      const before = key();
      const oldHeader = extra ? 'file:components/b.svg:' : 'f:b.svg:';
      fs.writeFileSync(path.join(assets, 'a.txt'), 'notes' + oldHeader + svg);
      fs.unlinkSync(path.join(assets, 'b.svg'));
      assertChanged(key, before);
    }
    {
      const { dir, key } = createFixture('asset-paths', imageScene('assets/left/b.svg'));
      fs.mkdirSync(path.join(dir, 'assets/left'));
      fs.mkdirSync(path.join(dir, 'assets/right'));
      fs.writeFileSync(path.join(dir, 'assets/left/b.svg'), svg);
      const before = key();
      fs.copyFileSync(path.join(dir, 'assets/left/b.svg'), path.join(dir, 'assets/right/b.svg'));
      fs.unlinkSync(path.join(dir, 'assets/left/b.svg'));
      assertChanged(key, before);
    }
    {
      // 大文件中间部分改动（超过 2MB）与嵌套样式/资源及输出 MP4 排除
      const { dir } = createFixture('large-and-nested', 'V.scene({duration:1,lines:[],build(){},update(){}});');
      const largeAsset = path.join(dir, 'assets/large.svg');
      const pad = ' '.repeat(1100000);
      const makeSvg = color => `<svg xmlns="http://www.w3.org/2000/svg">${pad}<rect width="100" height="100" fill="${color}"/>${pad}</svg>`;
      const V = { duration: 1, scenes: [{ start: 0, duration: 1, cues: [], subCues: [] }] };
      const cacheFor = (out = '') => buildCachedSceneSegments(V, { ui: { hud: false } }, 'large-and-nested', dir, 4, 320, 180, 4, '', out)[0].partPath;
      fs.writeFileSync(largeAsset, makeSvg('red'), 'utf8');
      const p1 = cacheFor();
      assert.equal(cacheFor(), p1);
      fs.writeFileSync(largeAsset, makeSvg('tan'), 'utf8');
      assert.notEqual(cacheFor(), p1);

      const nestedCss = path.join(dir, 'components/nested/card.css');
      fs.mkdirSync(path.dirname(nestedCss), { recursive: true });
      fs.writeFileSync(nestedCss, '.card{background:red}');
      const p2 = cacheFor();
      fs.writeFileSync(nestedCss, '.card{background:blue}');
      assert.notEqual(cacheFor(), p2);

      for (const rel of ['output.mp4', 'assets/output.mp4', 'assets/nested/output.mp4']) {
        const output = path.join(dir, rel);
        const beforeOut = cacheFor(output);
        fs.mkdirSync(path.dirname(output), { recursive: true });
        fs.writeFileSync(output, 'generated output');
        assert.equal(cacheFor(output), beforeOut);
        fs.writeFileSync(output, 'changed generated output');
        assert.equal(cacheFor(output), beforeOut);
      }
    }
  });

  test('authored scene data, module granularity, closures, regex and dynamic registrations', () => {
    {
      const scene = color => `V.scene({palette:{colors:[${JSON.stringify(color)}]},duration:1,lines:[],build(root){root.style.background=this.palette.colors[0];},update(){}});`;
      const { dir, key } = createFixture('scene-data', scene('red'));
      const before = key();
      fs.writeFileSync(path.join(dir, 'js/scenes.js'), scene('blue'));
      assertChanged(key, before);
    }
    {
      const { dir, key } = createFixture('module-shared', 'V.scene({duration:1,lines:[],build(root){root.style.background=GLOBAL_COLOR;},update(){}});');
      fs.writeFileSync(path.join(dir, 'video.config.js'), 'V.config={width:320,height:180,audioSrc:false,bgm:false,ui:{hud:false},sceneScripts:["js/scenes.js","js/shared.js"]};');
      const sharedScene = color => `const GLOBAL_COLOR=${JSON.stringify(color)};V.scene({duration:1,lines:[],build(root){root.style.background="gray";},update(){}});`;
      fs.writeFileSync(path.join(dir, 'js/shared.js'), sharedScene('red'));
      const before = key();
      fs.writeFileSync(path.join(dir, 'js/shared.js'), sharedScene('blue'));
      assertChanged(key, before);
    }
    {
      const scene = color => `V.scene({color:${JSON.stringify(color)},duration:1,lines:[],build(root){root.style.background=this.color;},update(){}});`;
      const { dir } = createFixture('same-module', scene('red') + scene('red'));
      fs.writeFileSync(path.join(dir, 'index.html'), '<script src="video.config.js"></script><script src="js/scenes.js"></script>');
      const keys = () => {
        const { sandbox } = loadVideoSandbox(root, 'same-module');
        return buildCachedSceneSegments(sandbox.V, sandbox.V.config, 'same-module', dir, 8, 320, 180, 4, '').map(s => s.partPath);
      };
      const before = keys();
      fs.writeFileSync(path.join(dir, 'js/scenes.js'), scene('red') + scene('blue'));
      const changed = keys();
      assert.equal(changed[0], before[0]);
      assert.notEqual(changed[1], before[1]);
      assert.deepEqual(keys(), changed);
    }
    {
      const { dir, key } = createFixture('entry-script', 'V.scene({duration:1,lines:[],build(root){root.textContent=window.caption;},update(){}});');
      fs.writeFileSync(path.join(dir, 'index.html'), '<script src="../catalog.js"></script><script src="video.config.js"></script><script src="js/scenes.js"></script>');
      const catalog = path.join(root, 'videos/catalog.js');
      fs.writeFileSync(catalog, 'window.caption="First course order";');
      const before = key();
      fs.writeFileSync(catalog, 'window.caption="Updated course order";');
      assertChanged(key, before);
    }
    for (const inline of [false, true]) {
      const scene = color => inline
        ? `V.scene({duration:1,lines:[],build:(color=>root=>{root.style.background=color;})(${JSON.stringify(color)}),update(){}});`
        : `function makeScene(color){return {duration:1,lines:[],build(root){root.style.background=color;},update(){}};}V.scene(makeScene(${JSON.stringify(color)}));`;
      const { dir, key } = createFixture(inline ? 'inline-closure' : 'factory-closure', scene('red'));
      const before = key();
      fs.writeFileSync(path.join(dir, 'js/scenes.js'), scene('blue'));
      assertChanged(key, before);
    }
    {
      const source = color => `const GLOBAL_COLOR=/V.scene(${color})/.source.includes('red')?'red':'blue';V.scene({duration:1,lines:[],build(root){root.style.background=GLOBAL_COLOR;},update(){}});`;
      const { dir, key } = createFixture('shared-regex', source('red'));
      const before = key();
      fs.writeFileSync(path.join(dir, 'js/scenes.js'), source('blue'));
      assertChanged(key, before);
    }
    const body = color => `{color:${JSON.stringify(color)},duration:1,lines:[],build(root){root.style.background=this.color;},update(){}}`;
    for (const [id, register] of [
      ['bulk-scenes', color => `V.scenes.push(${body(color)},${body('gray')});`],
      ['wrapped-scene', color => `(()=>{V.scene(${body(color)});})();`],
      ['getter-scene', color => `V.scene({get color(){return ${JSON.stringify(color)};},duration:1,lines:[],build(root){root.style.background=this.color;},update(){}});`],
    ]) {
      const { dir, key } = createFixture(id, register('red'));
      const before = key();
      fs.writeFileSync(path.join(dir, 'js/scenes.js'), register('blue'));
      assertChanged(key, before, id);
    }
  });

  test('入口插件、配置回调和跨幕语音包络不能沿用局部缓存', () => {
    const color = value => `V.scene({color:"${value}",duration:1,lines:[],build(){},update(){}});`;
    const plugin = 'V.use({onRender(){document.body.style.color=V.scenes[1].color;}});';
    for (const [id, entry] of [['inline-hook','inline'],['config-hook','config'],['external-hook','script']]) {
      const { dir, key } = createFixture(id, color('white') + color('red'));
      if (entry === 'config') fs.appendFileSync(path.join(dir,'video.config.js'), plugin);
      if (entry === 'inline') fs.writeFileSync(path.join(dir,'index.html'), '<script>' + plugin + '</script>');
      if (entry === 'script') {
        fs.writeFileSync(path.join(dir,'index.html'), '<script src="hook.js"></script>');
        fs.writeFileSync(path.join(dir,'hook.js'), plugin);
      }
      const before = key();
      fs.writeFileSync(path.join(dir,'js/scenes.js'), color('white') + color('blue'));
      assertChanged(key, before, id);
      if (entry === 'script') {
        fs.writeFileSync(path.join(dir,'hook.js'), 'fetch("/live-data")');
        assert.match(sceneCacheRisk(dir, []), /hook\.js/);
      }
    }
    const {dir,key} = createFixture('cross-energy',
      'V.scene({duration:1,lines:["a"],build(){},update(t){this.root.textContent=V.getSceneEnergy(this,1,t)}});' + color('red'));
    const voice = level => ({durations:[[0.5],[]],envelopes:[[[0]],[[level]]]});
    writeVoiceData(dir, voice(3));
    const before = key();
    writeVoiceData(dir, voice(100));
    assertChanged(key, before);
  });

  test('公共画面逻辑读取的配音扩展字段和全局 GL 关键帧参与缓存', () => {
    const { dir, key } = createFixture('voice-extension',
      'V.scene({duration:1,lines:[],build(r){r.style.color=V.voice.color;},update(){}});');
    writeVoiceData(dir,{color:'red'});
    const before = key();
    writeVoiceData(dir,{color:'blue'});
    assertChanged(key,before);
    const {sandbox:{V}} = loadVideoSandbox(root,'voice-extension');
    const glKey = () => buildCachedSceneSegments(V,V.config,'voice-extension',dir,4,320,180,4,'')[0].partPath;
    const initial = glKey();
    V.glKeys.push({t:0.2,shape:'burst'});
    assertChanged(glKey,initial);
  });

  test('word anchors, previous scene voice envelope, previous layer blend and render profile', () => {
    {
      const { dir, key } = createFixture('voice-words', 'V.scene({lines:["red blue"],build(){},update(t,x){this.root.style.background=t>=x.at(0,"blue")?"blue":"red";}});');
      const voice = at => ({ durations: [[1]], words: [[[[0, 'red'], [at, 'blue']]]] });
      writeVoiceData(dir, voice(0.25));
      const before = key();
      writeVoiceData(dir, voice(0.75));
      assertChanged(key, before);
    }
    for (const duration of [1.08, 1]) {
      const id = 'previous-envelope-' + duration;
      const scene = 'V.scene({lines:["voice"],build(){},update(t){this.root.style.background=V.getSceneEnergy(this,0,t)>.5?"blue":"red";}});V.scene({duration:1,lines:[],build(root){root.style.background="gray";},update(){}});';
      const { dir } = createFixture(id, scene);
      fs.writeFileSync(path.join(dir, 'video.config.js'), 'V.config={width:320,height:180,audioSrc:false,bgm:false,lead:0,gap:0,tail:0,ui:{hud:false},sceneScripts:["js/scenes.js"]};');
      const keys = () => {
        const { sandbox } = loadVideoSandbox(root, id);
        return buildCachedSceneSegments(sandbox.V, sandbox.V.config, id, dir, Math.ceil((duration + 1) * 4), 320, 180, 4, '').map(s => s.partPath);
      };
      const voice = level => ({ durations: [[duration]], envelopes: [[[level, level]]] });
      writeVoiceData(dir, voice(0));
      const before = keys();
      writeVoiceData(dir, voice(100));
      const changed = keys();
      assert.notEqual(changed[0], before[0]);
      if (duration === 1) assert.equal(changed[1], before[1]);
      else assert.notEqual(changed[1], before[1]);
      assert.deepEqual(keys(), changed);
    }
    for (const [closure, blendDur] of [[false, 0.5], [true, 0.5], [false, 0]]) {
      const id = `previous-layer-${closure}-${blendDur}`;
      const source = color => {
        const previous = closure
          ? `probe:(color=>()=>({color}))(${JSON.stringify(color)})`
          : `color:${JSON.stringify(color)},probe(x,sc){return {color:sc.color};}`;
        return `V.layer({id:"probe",blendDur:${blendDur},update(){}});V.scene({${previous},duration:1,lines:[],build(){},update(){}});V.scene({probe:{color:"gray"},duration:1,lines:[],build(){},update(){}});`;
      };
      const { dir } = createFixture(id, source('red'));
      const keys = () => {
        const { sandbox } = loadVideoSandbox(root, id);
        return buildCachedSceneSegments(sandbox.V, sandbox.V.config, id, dir, 8, 320, 180, 4, '').map(s => s.partPath);
      };
      const before = keys();
      fs.writeFileSync(path.join(dir, 'js/scenes.js'), source('blue'));
      const changed = keys();
      assert.notEqual(changed[0], before[0]);
      if (blendDur > 0) assert.notEqual(changed[1], before[1]);
      else assert.equal(changed[1], before[1]);
      assert.deepEqual(keys(), changed);
    }
    {
      const { dir } = createFixture('profile-identity', 'V.scene({duration:1,lines:[],build(root){root.style.background="red";},update(){}});');
      const keyWith = renderSpec => {
        const { sandbox } = loadVideoSandbox(root, 'profile-identity');
        return buildCachedSceneSegments(sandbox.V, sandbox.V.config, 'profile-identity', dir, 4, 320, 180, 4, '', '', renderSpec)[0].partPath;
      };
      const base = keyWith({ scale: 1, outW: 320, outH: 180, encoder: 'libx264', quality: 18, preset: 'medium' });
      assert.notEqual(keyWith({ scale: 2, outW: 640, outH: 360, encoder: 'libx264', quality: 18, preset: 'medium' }), base);
      assert.notEqual(keyWith({ scale: 1, outW: 320, outH: 180, encoder: 'h264_nvenc', quality: 19, preset: 'p5' }), base);
      assert.notEqual(keyWith({ scale: 1, outW: 320, outH: 180, encoder: 'libx264', quality: 23, preset: 'medium' }), base);
    }
  });
});
