import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import fs from 'node:fs';
import { PKG_ROOT } from '../../tools/lib/paths.mjs';
import { withSharedBrowser } from '../helpers/browser-pool.mjs';

const engine = fs.readFileSync(`${PKG_ROOT}/runtime/base/js/engine.js`);
const client = fs.readFileSync(`${PKG_ROOT}/runtime/base/js/frame-client.js`);

function rootHtml(mode, legacy) {
  const parameters = new URLSearchParams({ 'html-video-mode': mode, 'html-video-host-origin': 'HOST' });
  return `<!doctype html><h1 id="private">host-secret</h1><iframe ${mode === 'sandbox' ? 'sandbox="allow-scripts"' : ''} src="/embed/entry.html?legacy=${legacy}#${parameters}"></iframe>`;
}

function courseHtml() {
  return `<!doctype html><body><script src="engine.js"></script><script>
    let host;
    window.source = V.iframeSource({ id: 'child', src: new URLSearchParams(location.search).get('legacy') === 'true' ? 'legacy.html' : 'child.html', element: () => host });
    V.config = { width: 320, height: 180, audioSrc: false, bgm: false, ui: { persist: false, livePause: false } };
    V.scene({duration: 2, lines: [], build(root) { host = document.createElement('iframe'); root.appendChild(host); }, update(t) { source.setState({ time: t }); }});
    window.hostBlocked = false;
    try { parent.document.getElementById('private'); } catch { window.hostBlocked = true; }
    V.boot();
    </script>`;
}

function childHtml() {
  return `<!doctype html><script src="frame-client.js"></script><script>
    window.windowRequests = 0; window.portRequests = 0;
    addEventListener('message', event => {
      if (event.data?.type === 'prepare') windowRequests++;
      if (event.data?.type === 'hello' && event.ports[0]) {
        event.ports[0].addEventListener('message', event => { if (event.data?.type === 'prepare') portRequests++; });
      }
    });
    window.client = VFrameClient.connect({ prepare(state) { window.applied = state.time; } });
    </script>`;
}

function legacyHtml() {
  return `<!doctype html><script>
    addEventListener('message', event => {
      const data = event.data;
      if (event.source !== parent || event.origin !== location.origin) return;
      if (data.type === 'prepare') window.applied = data.state.time;
      parent.postMessage({...data, type: data.type === 'hello' ? 'ready' : 'complete', frameId: data.frame?.id}, location.origin);
    });
    </script>`;
}

async function fixture() {
  const server = createServer((request, response) => {
    const origin = `http://${request.headers.host}`;
    const url = new URL(request.url, origin);
    if (url.pathname.endsWith('.js')) {
      response.setHeader('Content-Type', 'text/javascript; charset=utf-8');
      response.end(url.pathname.endsWith('engine.js') ? engine : client);
      return;
    }
    response.setHeader('Content-Type', 'text/html; charset=utf-8');
    if (url.pathname === '/') {
      const mode = url.searchParams.get('mode') || 'standard';
      response.end(rootHtml(mode, url.searchParams.get('legacy') === 'true').replace('HOST', encodeURIComponent(origin)));
    } else {
      const policy = [`default-src 'none'`, `script-src 'unsafe-inline' ${origin}/embed/`, `style-src 'unsafe-inline'`, `frame-src ${origin}/embed/`];
      // 测试夹具通过外层 iframe 属性控制沙箱环境，以便同一页面路由同时覆盖两种嵌入模式。
      if (url.pathname.endsWith('entry.html')) policy.push("frame-ancestors 'self'");
      response.setHeader('Content-Security-Policy', policy.join('; '));
      const html = url.pathname.endsWith('entry.html') ? courseHtml() : childHtml();
      response.end(url.pathname.endsWith('legacy.html') ? legacyHtml() : html);
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return { origin: `http://127.0.0.1:${server.address().port}`, close: () => new Promise(resolve => server.close(resolve)) };
}

async function checkMode(browser, origin, mode, legacy = false) {
  const page = await browser.newPage();
  const errors = [];
  const warnings = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', msg => { if (msg.type() === 'warning') warnings.push(msg.text()); });
  try {
    await page.goto(`${origin}/?mode=${mode}&legacy=${legacy}`);
    const course = page.frames().find(frame => frame.url().includes('/entry.html'));
    await course.waitForFunction(() => window.V?.player && window.source?.status === 'ready', null, { timeout: 15000 });
    await course.evaluate(() => V.seekToAsync(0.7));
    const child = page.frames().find(frame => /\/(child|legacy).html/.test(frame.url()));
    assert.equal(await child.evaluate(() => applied), 0.7);
    assert.equal(await course.evaluate(() => hostBlocked), mode === 'sandbox');
    if (!legacy) {
      assert.equal(await child.evaluate(() => windowRequests), 0);
      assert.ok(await child.evaluate(() => portRequests > 0));
      assert.equal(warnings.some(text => text.includes('deprecated window.postMessage')), false);
    } else {
      assert.equal(warnings.some(text => text.includes('deprecated window.postMessage') && text.includes('v3.0')), true);
    }
    if (!legacy) assert.equal(await child.evaluate(() => new URLSearchParams(location.hash.slice(1)).get('html-video-mode') || 'standard'), mode);
    assert.deepEqual(errors, []);
  } finally { await page.close(); }
}

test('one course supports explicit sandbox and standard ports, with standard legacy clients preserved', { timeout: 60000 }, async () => {
  const server = await fixture();
  try {
    await withSharedBrowser(async browser => {
      await checkMode(browser, server.origin, 'sandbox');
      await checkMode(browser, server.origin, 'standard');
      await checkMode(browser, server.origin, 'standard', true);
    });
  } finally { await server.close(); }
});
