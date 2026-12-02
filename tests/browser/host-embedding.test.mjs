import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createServer } from 'node:http';
import { withSharedBrowser } from '../helpers/browser-pool.mjs';

const runtime = new URL('../../runtime/base/js/', import.meta.url);
const sdk = fs.readFileSync(new URL('player-host.mjs', runtime), 'utf8');
const embedding = `${fs.readFileSync(new URL('src/embedding-policy.js', runtime), 'utf8')}\n(globalThis.V=globalThis.V||{})._rt={embedding:createEmbeddingPolicy(globalThis)};`;
const courseHost = fs.readFileSync(new URL('core/15-player-host.js', runtime), 'utf8');
const engine = fs.readFileSync(new URL('engine.js', runtime), 'utf8');

function hostHtml(mode) {
  const sandbox = mode === 'sandbox' ? 'sandbox="allow-scripts"' : '';
  const connectMode = mode === 'header-sandbox' ? 'sandbox' : mode;
  const connectOptions = mode === 'header-sandbox'
    ? "{mode:'sandbox',sandboxedByHeader:true}"
    : (mode === 'legacy' ? '{}' : `{mode:${JSON.stringify(connectMode)}}`);
  const srcPath = mode === 'header-sandbox' ? '/video?headerSandbox=1' : '/video';
  return `<!doctype html><div id="private">host</div><iframe ${sandbox}></iframe>
    <script type="module">
      import {connectPlayer,playerUrl} from '/sdk.mjs';
      const mode=${JSON.stringify(connectMode)};
      const frame=document.querySelector('iframe');
      frame.src=${mode === 'legacy' ? JSON.stringify(srcPath) : `playerUrl(${JSON.stringify(srcPath)},{mode})`};
      window.sessions=0;
      window.connection=connectPlayer(frame,${connectOptions});
      connection.subscribe((player,error)=>{
        window.remote=player;
        if(player) window.sessions++;
        if(error) window.failure=error.name;
      });
    </script>`;
}

function courseHtml() {
  return `<!doctype html><body><script>${embedding}</script><script>
    const listeners=new Set();
    let now=0,playing=false;
    function group(snapshot,methods={}) {
      return {getSnapshot:snapshot,subscribe(fn){listeners.add(fn);return()=>listeners.delete(fn)},...methods};
    }
    function changed(){for(const listener of listeners) listener()}
    const player={
      timeline:group(()=>({now,duration:60}),{seek(value){now=value;changed()}}),
      playback:group(()=>({ready:true,playRequested:playing}),{play(){playing=true;changed()},pause(){playing=false;changed()}}),
      display:group(()=>({})),
      actions:group(()=>({items:[]}),{run(){
        let blocked=false;try{parent.document.getElementById('private')}catch{blocked=true}
        return {blocked,origin:self.origin,mode:V._rt.embedding.mode};
      }}),
    };
    V.config={};V.whenPlayerReady=()=>Promise.resolve(player);
    </script><script>${courseHost}</script></body>`;
}

async function serve(fn) {
  const server = createServer((request, response) => {
    const url = new URL(request.url, 'http://localhost');
    response.setHeader('Cache-Control', 'no-store');
    if (url.pathname === '/video' && url.searchParams.get('headerSandbox') === '1') {
      response.setHeader('Content-Security-Policy', 'sandbox allow-scripts');
    }
    response.setHeader('Content-Type', url.pathname === '/sdk.mjs' ? 'text/javascript' : 'text/html');
    if (url.pathname === '/sdk.mjs') response.end(sdk);
    else response.end(url.pathname === '/video' ? courseHtml() : hostHtml(url.searchParams.get('mode')));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try { await fn(`http://127.0.0.1:${server.address().port}`); }
  finally { await new Promise(resolve => server.close(resolve)); }
}

test('one host SDK supports legacy, explicit standard, iframe sandbox and header sandbox with reload', { timeout: 30000 }, async () => {
  await serve(origin => withSharedBrowser(async browser => {
    const page = await browser.newPage();
    for (const mode of ['legacy', 'standard', 'sandbox', 'header-sandbox']) {
      await page.goto(`${origin}/?mode=${mode}`);
      await page.waitForFunction(() => window.remote);
      const isSandbox = mode === 'sandbox' || mode === 'header-sandbox';
      const result = await page.evaluate(async () => {
        await remote.timeline.seek(12);
        await remote.playback.play();
        return { inspect: await remote.actions.run(), now: remote.timeline.getSnapshot().now, playing: remote.playback.getSnapshot().playRequested };
      });
      assert.equal(result.now, 12);
      assert.equal(result.playing, true);
      assert.equal(result.inspect.blocked, isSandbox);
      assert.equal(result.inspect.origin, isSandbox ? 'null' : origin);
      assert.equal(result.inspect.mode, isSandbox ? 'sandbox' : 'standard');
      await page.frames().find(frame => frame.url().includes('/video')).evaluate(() => location.reload());
      await page.waitForFunction(() => window.sessions === 2 && window.remote);
      assert.equal(await page.evaluate(() => remote.timeline.getSnapshot().now), 0);
    }
    await page.close();
  }));
});

function fullCourseHtml() {
  const mime = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
  return `<!doctype html><head>
    <link rel="alternate" type="${mime}" href="/course/demo.pptx">
    <link rel="alternate" data-offline-pack href="/course/offline-manifest.json">
    <link rel="alternate" data-offline-pack type="application/zip" href="/course/demo.zip">
  </head><body><script src="/engine.js"></script><script>
    V.config={id:'demo',ppt:true,width:320,height:180,lead:0,gap:0,tail:0,bgm:false,audioSrc:false,ui:{persist:false,livePause:false,hud:false,controlsMode:'external'}};
    V.voice={lang:'zh-CN',durations:[[2]]};
    V.scene({id:'intro',title:'开场',lines:['你好'],build(){},update(){}});
    V.boot();
  </script></body>`;
}

async function serveFullSandboxCourse(fn) {
  const host = `<!doctype html><iframe sandbox="allow-scripts"></iframe>
    <script type="module">
      import {connectPlayer,playerUrl} from '/sdk.mjs';
      const frame=document.querySelector('iframe');
      frame.src=playerUrl('/course/index.html#intro',{mode:'sandbox'});
      window.connection=connectPlayer(frame,{mode:'sandbox'});
      connection.subscribe(p=>{window.remote=p;});
    </script>`;
  const server = createServer((request, response) => {
    const url = new URL(request.url, 'http://localhost');
    response.setHeader('Cache-Control', 'no-store');
    if (url.pathname === '/sdk.mjs' || url.pathname === '/engine.js') {
      response.setHeader('Content-Type', 'text/javascript; charset=utf-8');
      response.end(url.pathname === '/sdk.mjs' ? sdk : engine);
    } else if (url.pathname === '/course/demo.pptx' || url.pathname === '/course/demo.zip') {
      response.setHeader('Content-Type', url.pathname.endsWith('.zip') ? 'application/zip' : 'application/octet-stream');
      response.end('PK\x03\x04demo');
    } else {
      response.setHeader('Content-Type', 'text/html; charset=utf-8');
      response.end(url.pathname.startsWith('/course/') ? fullCourseHtml() : host);
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try { await fn(`http://127.0.0.1:${server.address().port}`); }
  finally { await new Promise(resolve => server.close(resolve)); }
}

test('sandbox mode strips getModeLink while preserving setMode navigation and proxies host downloads without allow-downloads', { timeout: 30000 }, async () => {
  await serveFullSandboxCourse(origin => withSharedBrowser(async browser => {
    const page = await browser.newPage({ acceptDownloads: true });
    await page.goto(`${origin}/`);
    await page.waitForFunction(() => window.remote?.playback.getSnapshot().ready);
    const modeLink = await page.evaluate(() => remote.presentation.getModeLink('ppt'));
    const parsed = new URL(modeLink);
    assert.equal(parsed.searchParams.get('ppt'), '1');
    assert.equal(parsed.hash, '#intro');

    await page.evaluate(() => remote.presentation.setMode('ppt'));
    await page.waitForFunction(() => window.remote?.presentation.getSnapshot().mode === 'ppt');
    const downloads = await page.evaluate(() => remote.downloads.getSnapshot().items.map(i => ({ id: i.id, href: new URL(i.href).pathname })));
    assert.deepEqual(downloads, [
      { id: 'image', href: '/course/demo.pptx' },
      { id: 'offline', href: '/course/demo.zip' },
    ]);

    const [pptxDownload] = await Promise.all([
      page.waitForEvent('download'),
      page.evaluate(() => remote.downloads.start('image')),
    ]);
    assert.equal(pptxDownload.suggestedFilename(), 'demo.pptx');
    const [zipDownload] = await Promise.all([
      page.waitForEvent('download'),
      page.evaluate(() => remote.downloads.start('offline')),
    ]);
    assert.equal(zipDownload.suggestedFilename(), 'demo.zip');
    await page.close();
  }));
});
