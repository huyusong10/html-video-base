import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createServer } from 'node:http';
import { withSharedBrowser } from '../helpers/browser-pool.mjs';

const runtime = new URL('../../runtime/base/js/', import.meta.url);
const sdk = fs.readFileSync(new URL('player-host.mjs', runtime), 'utf8');
const embedding = fs.readFileSync(new URL('core/01c-embedding.js', runtime), 'utf8');
const courseHost = fs.readFileSync(new URL('core/15-player-host.js', runtime), 'utf8');

function hostHtml(mode) {
  const sandbox = mode === 'sandbox' ? 'sandbox="allow-scripts"' : '';
  return `<!doctype html><div id="private">host</div><iframe ${sandbox}></iframe>
    <script type="module">
      import {connectPlayer,playerUrl} from '/sdk.mjs';
      const mode=${JSON.stringify(mode)};
      const frame=document.querySelector('iframe');
      frame.src=mode==='legacy'?'/course':playerUrl('/course',{mode});
      window.sessions=0;
      window.connection=connectPlayer(frame,mode==='legacy'?{}:{mode});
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
    response.setHeader('Content-Type', url.pathname === '/sdk.mjs' ? 'text/javascript' : 'text/html');
    if (url.pathname === '/sdk.mjs') response.end(sdk);
    else response.end(url.pathname === '/course' ? courseHtml() : hostHtml(url.searchParams.get('mode')));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try { await fn(`http://127.0.0.1:${server.address().port}`); }
  finally { await new Promise(resolve => server.close(resolve)); }
}

test('one host SDK supports legacy, explicit standard and opaque sandbox with reload', { timeout: 30000 }, async () => {
  await serve(origin => withSharedBrowser(async browser => {
    const page = await browser.newPage();
    for (const mode of ['legacy', 'standard', 'sandbox']) {
      await page.goto(`${origin}/?mode=${mode}`);
      await page.waitForFunction(() => window.remote);
      const result = await page.evaluate(async () => {
        await remote.timeline.seek(12);
        await remote.playback.play();
        return { inspect: await remote.actions.run(), now: remote.timeline.getSnapshot().now, playing: remote.playback.getSnapshot().playRequested };
      });
      assert.equal(result.now, 12);
      assert.equal(result.playing, true);
      assert.equal(result.inspect.blocked, mode === 'sandbox');
      assert.equal(result.inspect.origin, mode === 'sandbox' ? 'null' : origin);
      assert.equal(result.inspect.mode, mode === 'sandbox' ? 'sandbox' : 'standard');
      await page.frames().find(frame => frame.url().includes('/course')).evaluate(() => location.reload());
      await page.waitForFunction(() => window.sessions === 2 && window.remote);
      assert.equal(await page.evaluate(() => remote.timeline.getSnapshot().now), 0);
    }
    await page.close();
  }, { args: ['--no-sandbox'] }));
});
