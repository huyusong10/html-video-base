// HTTP 静态服务、206 Range 寻道、ETag/304 协商、文件并发变更竞态与项目自有文件保护测试
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { PKG_ROOT } from '../../tools/lib/paths.mjs';
import { startEphemeralVideoServer } from '../../tools/lib/http-static.mjs';
import { withTempDir } from '../helpers/temp-dir.mjs';

const PROJECT_FILES = {
  'index.html': '<!doctype html><title>Project home</title><link rel="stylesheet" href="home.css"><a href="demo/">Play</a><script src="catalog.js"></script>',
  'manifest.js': 'window.VIDEO_MANIFEST = [{ id: "demo", title: "Project title", order: 42 }];\n',
  'catalog.js': 'window.projectCatalog = true;\n',
  'home.css': 'body { color: #234; }\n',
};

test('HTTP file mutation, interrupted stream, HEAD, empty file and Range contracts', async () => {
  await withTempDir('http-races-', async root => {
    const moduleUrl = new URL('../../tools/lib/http-static.mjs', import.meta.url).href;
    const results = [];
    for (const mode of ['stat', 'stream', 'truncate', 'grow', 'partial']) {
      const file = path.join(root, mode + '.txt');
      fs.writeFileSync(file, 'requested file');
      const code = `import assert from 'node:assert/strict';
import fs from 'node:fs';
import { Readable } from 'node:stream';
import net from 'node:net';
import { startEphemeralVideoServer } from ${JSON.stringify(moduleUrl)};
const root=${JSON.stringify(root)}, target=${JSON.stringify(file)};
const key=${JSON.stringify(mode === 'stat' ? 'statSync' : 'createReadStream')};
const mode=${JSON.stringify(mode)};
const original=fs[key];
let changed=false;
fs[key]=function(file,...args){
  if(file===target&&!changed){
    changed=true;
    if(mode==='partial'){
      let sent=false;
      const stream=new Readable({read(){if(sent)return;sent=true;this.push('part');setTimeout(()=>this.destroy(new Error('read failed')),25);}});
      process.nextTick(()=>stream.emit('open',0));return stream;
    }
    if(mode==='truncate')fs.writeFileSync(target,'part');
    else if(mode==='grow')fs.appendFileSync(target,' appended');
    else fs.unlinkSync(target);
  }
  return original.call(this,file,...args);
};
const {srv,port}=await startEphemeralVideoServer({videosDir:root});
try {
  const start=performance.now();
  const raw=mode==='grow'?await new Promise((resolve,reject)=>{
    const chunks=[];const socket=net.createConnection({host:'127.0.0.1',port});
    socket.on('connect',()=>socket.write('GET /grow.txt HTTP/1.1\\r\\nHost: localhost\\r\\nConnection: close\\r\\n\\r\\n'));
    socket.on('data',chunk=>chunks.push(chunk));socket.on('end',()=>resolve(Buffer.concat(chunks)));socket.on('error',reject);
  }):null;
  const response=raw?{status:200}:await fetch('http://127.0.0.1:'+port+'/'+${JSON.stringify(mode + '.txt')},{signal:AbortSignal.timeout(2000)});
  let body='',error;
  if(raw){
    const split=raw.indexOf('\\r\\n\\r\\n');const head=raw.subarray(0,split).toString();body=raw.subarray(split+4).toString();
    assert.equal(Buffer.byteLength(body),Number(/content-length: (\\d+)/i.exec(head)[1]));
  }else{
    try{body=await response.text();}catch(err){error=err;}
  }
  if(mode==='partial'||mode==='truncate'){
    assert.ok(error);
    assert.notEqual(error.name,'TimeoutError');
    assert.ok(performance.now()-start<1500);
  }else if(mode==='grow'){
    assert.equal(body,'requested file');
  }else assert.equal(response.status,404);
  fs[key]=original;fs.writeFileSync(target,'healthy again');
  assert.equal(await(await fetch('http://127.0.0.1:'+port+'/'+${JSON.stringify(mode + '.txt')})).text(),'healthy again');
} finally {srv.closeAllConnections();await new Promise(resolve=>srv.close(resolve));}`;
      const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', timeout: 10000 });
      results.push({ mode, status: r.status, error: String(r.error || ''), stdout: r.stdout, stderr: r.stderr });
    }
    for (const result of results) {
      assert.equal(result.status, 0, `${result.mode}: ${result.stdout}\n${result.stderr}\n${result.error}`);
    }

    fs.writeFileSync(path.join(root, 'regular.txt'), '0123456789');
    fs.writeFileSync(path.join(root, 'empty.txt'), '');
    const { srv, port } = await startEphemeralVideoServer({ videosDir: root });
    try {
      const cases = [
        { file: 'regular.txt', status: 200, length: 10, body: '0123456789' },
        { file: 'regular.txt', method: 'HEAD', status: 200, length: 10, body: '' },
        { file: 'regular.txt', range: 'bytes=2-5', status: 206, length: 4, body: '2345' },
        { file: 'regular.txt', method: 'HEAD', range: 'bytes=2-5', status: 206, length: 4, body: '' },
        { file: 'empty.txt', status: 200, length: 0, body: '' },
        { file: 'empty.txt', method: 'HEAD', status: 200, length: 0, body: '' },
        { file: 'empty.txt', range: 'bytes=0-', status: 416, body: '' },
      ];
      for (const spec of cases) {
        const response = await fetch(`http://127.0.0.1:${port}/${spec.file}`, {
          method: spec.method,
          headers: spec.range ? { Range: spec.range } : {},
        });
        assert.equal(response.status, spec.status);
        if (spec.length !== undefined) assert.equal(response.headers.get('content-length'), String(spec.length));
        assert.equal(await response.text(), spec.body);
      }
    } finally {
      srv.closeAllConnections();
      await new Promise(resolve => srv.close(resolve));
    }
  });
});

test('project file ownership, malformed requests, bounded 4MB ranges and ETag revalidation', async () => {
  await withTempDir('http-project-', async root => {
    const videosDir = path.join(root, 'videos');
    fs.mkdirSync(path.join(videosDir, 'demo/assets'), { recursive: true });
    fs.writeFileSync(path.join(videosDir, 'demo/index.html'), '<!doctype html><html><body>Demo</body></html>'.repeat(3));

    const { srv, port } = await startEphemeralVideoServer({ videosDir });
    try {
      for (const route of ['/', '/index.html', '/manifest.js']) {
        const res = await fetch(`http://127.0.0.1:${port}${route}`);
        assert.equal(res.status, 404);
        await res.text();
      }
      for (const [name, content] of Object.entries(PROJECT_FILES)) {
        fs.writeFileSync(path.join(videosDir, name), content, 'utf8');
      }
      for (const [name, content] of Object.entries(PROJECT_FILES)) {
        const res = await fetch(`http://127.0.0.1:${port}/${name}`);
        assert.equal(res.status, 200);
        assert.equal(await res.text(), content);
      }

      for (const opts of [{ headers: { Host: '[invalid' } }, { path: 'http://[invalid' }]) {
        const status = await new Promise((resolve, reject) => {
          const req = http.get({ hostname: '127.0.0.1', port, path: '/demo/index.html', ...opts }, res => {
            res.resume();
            res.on('end', () => resolve(res.statusCode));
          });
          req.on('error', reject);
        });
        assert.equal(status, 400);
      }

      const suffixRes = await fetch(`http://127.0.0.1:${port}/demo/index.html`, { headers: { Range: 'bytes=-64' } });
      assert.equal(suffixRes.status, 206);
      assert.equal((await suffixRes.text()).length, 64);

      const unsatRes = await fetch(`http://127.0.0.1:${port}/demo/index.html`, { headers: { Range: 'bytes=99999999-999999999' } });
      assert.equal(unsatRes.status, 416);
      await unsatRes.arrayBuffer();

      const badUrlRes = await fetch(`http://127.0.0.1:${port}/%E0%A4%A`);
      assert.equal(badUrlRes.status, 400);
      await badUrlRes.arrayBuffer();

      const bigBin = path.join(videosDir, 'demo/assets/big-range.bin');
      fs.writeFileSync(bigBin, Buffer.alloc(5 * 1024 * 1024, 0x41));
      const openRangeRes = await fetch(`http://127.0.0.1:${port}/demo/assets/big-range.bin`, { headers: { Range: 'bytes=0-' } });
      assert.equal(openRangeRes.status, 206);
      assert.equal((await openRangeRes.arrayBuffer()).byteLength, 4 * 1024 * 1024);
      fs.rmSync(bigBin, { force: true });

      const route = `http://127.0.0.1:${port}/demo/assets/revalidation.txt`;
      const file = path.join(videosDir, 'demo/assets/revalidation.txt');
      fs.writeFileSync(file, 'Original');
      const full = await fetch(route);
      const tag = full.headers.get('etag');
      assert.match(tag, /^W\/".+"$/);
      assert.equal(full.headers.get('cache-control'), 'no-cache');
      assert.equal(await full.text(), 'Original');

      const unchanged = await fetch(route, { headers: { 'If-None-Match': `"other,tag", ${tag.slice(2)}`, Range: 'bytes=0-1' } });
      assert.equal(unchanged.status, 304);
      assert.equal(await unchanged.text(), '');

      const head = await fetch(route, { method: 'HEAD', headers: { 'If-None-Match': tag } });
      assert.equal(head.status, 304);

      const partial = await fetch(route, { headers: { Range: 'bytes=0-1' } });
      assert.equal(partial.status, 206);
      assert.equal(await partial.text(), 'Or');

      fs.writeFileSync(file, 'New revision');
      const changed = await fetch(route, { headers: { 'If-None-Match': tag, 'If-Range': tag, Range: 'bytes=0-1' } });
      assert.equal(changed.status, 200);
      assert.notEqual(changed.headers.get('etag'), tag);
      assert.equal(await changed.text(), 'New revision');
      fs.unlinkSync(file);

      // 验证 /base/* 虚拟路由（通过真实 PKG_ROOT runtime 提供服务）
      const engineRes = await fetch(`http://127.0.0.1:${port}/base/js/engine.js`);
      assert.equal(engineRes.status, 200);
      assert.ok((await engineRes.text()).length > 1000);
    } finally {
      srv.closeAllConnections();
      await new Promise(resolve => srv.close(resolve));
    }
    void PKG_ROOT;
  });
});
