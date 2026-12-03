import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { PKG_ROOT } from '../../tools/lib/paths.mjs';
import { bundleSingleVideo, exportRuntimeAssets } from '../../tools/bundle.mjs';
import { withTempDir } from '../helpers/temp-dir.mjs';
import { withSharedBrowser } from '../helpers/browser-pool.mjs';

const engine = fs.readFileSync(`${PKG_ROOT}/runtime/base/js/engine.js`);
const client = fs.readFileSync(`${PKG_ROOT}/runtime/base/js/frame-client.js`);
const sdkSource = fs.readFileSync(`${PKG_ROOT}/runtime/base/js/player-host.mjs`);
const pkgVersion = JSON.parse(fs.readFileSync(`${PKG_ROOT}/package.json`, 'utf8')).version;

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

function createMountedCourseFixture(root) {
  const courseSrc = path.join(root, 'videos/demo');
  fs.mkdirSync(courseSrc, { recursive: true });
  fs.writeFileSync(path.join(courseSrc, 'index.html'), `<!doctype html><html><head>
    <link rel="stylesheet" href="../base/css/base.css"></head><body>
    <script src="../base/js/loading.js"></script><script src="../base/js/engine.js"></script>
    <script src="course.js"></script><script>V.boot()</script></body></html>`);
  fs.writeFileSync(path.join(courseSrc, 'course.js'), `
    let host;
    const child = V.iframeSource({ id: 'child', src: 'child.html', element: () => host });
    V.config = { width: 320, height: 180, audioSrc: false, bgm: false, ui: { livePause: false, controlsMode: 'external' } };
    V.voice = { lang: 'zh-CN', durations: [[3]] };
    V.scene({ duration: 3, lines: ['服务端挂载测试字幕'], build(el) { host = document.createElement('iframe'); el.appendChild(host); }, update(t) { child.setState({ time: t }); } });
  `);
  fs.writeFileSync(path.join(courseSrc, 'child.html'), `<!doctype html><script src="../base/js/frame-client.js"></script>
    <script>VFrameClient.connect({ prepare(state) { window.appliedTime = state.time; } });</script>`);
  const pkgOut = path.join(root, 'dist/demo');
  const runtimeOut = path.join(root, 'dist/runtime');
  bundleSingleVideo('demo', pkgOut, root);
  exportRuntimeAssets(runtimeOut, { projectRoot: root, includeThree: false });
  // 将包内 engine.js 改写为可识别的旧版本号，用以验证外置模式不会读取包内引擎，而内置模式会返回该版本。
  const embeddedEnginePath = path.join(pkgOut, 'base/js/engine.js');
  fs.writeFileSync(
    embeddedEnginePath,
    fs.readFileSync(embeddedEnginePath, 'utf8').replace(`value: ${JSON.stringify(pkgVersion)}`, 'value: "2.10.0-embedded"')
  );
  return { pkgOut, runtimeOut };
}

function sendMountedFile(res, filePath, extraHeaders = {}) {
  const mimeMap = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8' };
  const ext = path.extname(filePath);
  for (const [k, v] of Object.entries(extraHeaders)) res.setHeader(k, v);
  res.setHeader('Content-Type', mimeMap[ext] || 'application/octet-stream');
  res.end(fs.readFileSync(filePath));
}

function resolveSafeSubpath(baseDir, relPath) {
  const target = path.resolve(baseDir, relPath || 'index.html');
  const rel = path.relative(baseDir, target);
  if (rel.startsWith('..') || path.isAbsolute(rel) || !fs.statSync(target, { throwIfNoEntry: false })?.isFile()) return null;
  return target;
}

async function startVirtualMountGateway(pkgOut, runtimeOut) {
  const counts = { pkgBase: 0, externalRuntime: 0 };
  const hostPageHtml = `<!doctype html><iframe allow="autoplay; fullscreen" sandbox="allow-scripts"></iframe><script type="module">
    import { connectPlayer, playerUrl } from '/host-sdk/player-host.mjs';
    const q = new URLSearchParams(location.search);
    const frame = document.querySelector('iframe');
    frame.src = playerUrl(q.get('course'), { mode: 'sandbox' });
    const opts = { mode: 'sandbox' };
    if (q.get('expect')) opts.expectedEngineVersion = q.get('expect');
    const conn = connectPlayer(frame, opts);
    conn.subscribe((player, err) => { window.hostPlayer = player; window.hostErr = err ? { name: err.name, message: err.message } : null; });
  </script>`;
  const srv = createServer((req, res) => {
    const origin = `http://${req.headers.host}`;
    const { pathname } = new URL(req.url, origin);
    if (pathname === '/host.html') { res.setHeader('Content-Type', 'text/html; charset=utf-8'); res.end(hostPageHtml); return; }
    if (pathname === '/host-sdk/player-host.mjs') { res.setHeader('Content-Type', 'text/javascript; charset=utf-8'); res.end(sdkSource); return; }
    if (pathname.startsWith('/course-runtime/v/')) {
      const f = resolveSafeSubpath(runtimeOut, pathname.slice('/course-runtime/v/'.length));
      if (!f) { res.statusCode = 404; res.end(); return; }
      counts.externalRuntime++;
      sendMountedFile(res, f, { 'Access-Control-Allow-Origin': '*' });
      return;
    }
    const cap = /^\/cap\/(ext|emb)\/(.*)$/.exec(pathname);
    if (!cap) { res.statusCode = 404; res.end(); return; }
    const [, mode, relRaw] = cap;
    const rel = relRaw || 'index.html';
    if (mode === 'ext' && rel.startsWith('base/')) {
      // 模拟外置模式在服务端 base/* 路由返回 302；重定向与目标静态资源均需带 ACAO: * 适配不透明来源。
      res.statusCode = 302;
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Location', `${origin}/course-runtime/v/${rel.slice('base/'.length)}`);
      res.end();
      return;
    }
    if (rel.startsWith('base/')) counts.pkgBase++;
    const f = resolveSafeSubpath(pkgOut, rel);
    if (!f) { res.statusCode = 404; res.end(); return; }
    const csp = rel === 'child.html'
      ? `sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline' ${origin}/cap/ ${origin}/course-runtime/; style-src 'unsafe-inline'`
      : `default-src 'none'; script-src 'unsafe-inline' ${origin}/cap/ ${origin}/course-runtime/; style-src 'unsafe-inline' ${origin}/cap/ ${origin}/course-runtime/; frame-src ${origin}/cap/; frame-ancestors 'self'`;
    sendMountedFile(res, f, { 'Content-Security-Policy': csp, 'Referrer-Policy': 'no-referrer' });
  });
  await new Promise(resolve => srv.listen(0, '127.0.0.1', resolve));
  return { origin: `http://127.0.0.1:${srv.address().port}`, counts, close: () => new Promise(resolve => srv.close(resolve)) };
}

test('server virtual base/* mounting switches external and embedded engines under sandbox without bootstrap', { timeout: 60000 }, async () => {
  await withTempDir('server-base-mount-', async root => {
    const { pkgOut, runtimeOut } = createMountedCourseFixture(root);
    const gw = await startVirtualMountGateway(pkgOut, runtimeOut);
    try {
      await withSharedBrowser(async browser => {
        const page = await browser.newPage();
        const errors = [];
        page.on('pageerror', e => errors.push(e.message));
        try {
          await page.goto(`${gw.origin}/host.html?course=${encodeURIComponent('/cap/ext/index.html')}&expect=${encodeURIComponent(pkgVersion)}`);
          await page.waitForFunction(() => window.hostPlayer?.playback.getSnapshot().ready);
          assert.equal(gw.counts.pkgBase, 0, '外置模式下包内 base/* 不得被请求');
          assert.ok(gw.counts.externalRuntime >= 3, '外置运行时文件应通过服务端挂载加载');
          const extState = await page.evaluate(async () => {
            await hostPlayer.timeline.seek(1.2);
            return { rt: hostPlayer.runtime.getSnapshot(), cues: await hostPlayer.subtitles.getCues() };
          });
          assert.deepEqual(extState.rt, { engineVersion: pkgVersion, protocol: 'html-video-player-v1', protocolVersion: 1, mode: 'sandbox' });
          assert.equal(extState.cues[0].text, '服务端挂载测试字幕');
          const child = page.frames().find(f => f.url().includes('/child.html'));
          assert.equal(await child.evaluate(() => window.appliedTime), 1.2);

          await page.goto(`${gw.origin}/host.html?course=${encodeURIComponent('/cap/ext/index.html')}&expect=9.9.9`);
          await page.waitForFunction(() => window.hostErr?.name === 'VersionError');

          await page.goto(`${gw.origin}/host.html?course=${encodeURIComponent('/cap/emb/index.html')}&expect=2.10.0-embedded`);
          await page.waitForFunction(() => window.hostPlayer?.playback.getSnapshot().ready);
          assert.ok(gw.counts.pkgBase > 0, '内置模式应从包内 base/* 加载引擎');
          assert.equal(await page.evaluate(() => hostPlayer.runtime.getSnapshot().engineVersion), '2.10.0-embedded');
          assert.deepEqual(errors, []);
        } finally { await page.close(); }
      });
    } finally { await gw.close(); }
  });
});
