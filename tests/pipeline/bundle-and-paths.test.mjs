// 静态打包事务保护、路径安全边界、模块入口隔离与运行时瘦身裁剪测试
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import {
  PKG_ROOT, resolveFfmpeg, resolvePython,
  resolveLangMediaPaths, localizeMediaRel, loadVideoSandbox,
} from '../../tools/lib/paths.mjs';
import { startEphemeralVideoServer } from '../../tools/lib/http-static.mjs';
import { withTempDir } from '../helpers/temp-dir.mjs';
import { CLI_BIN, runCliCmd } from '../helpers/fixtures.mjs';

test('bundle transaction safety, nested path rewriting, versioned assets and runtime slimming', async () => {
  await withTempDir('bundle-output-', async root => {
    const prevRoot = process.env.VIDEO_PROJECT_ROOT;
    process.env.VIDEO_PROJECT_ROOT = root;
    try {
      const { bundleSingleVideo, bundleStaticSite } = await import('../../tools/bundle.mjs');
      const course = path.join(root, 'videos/demo');
      const assets = path.join(course, 'assets/models');
      const shared = path.join(root, 'videos/assets/models');
      fs.mkdirSync(assets, { recursive: true });
      fs.mkdirSync(shared, { recursive: true });
      const entry = path.join(course, 'index.html');
      const entryHtml = '<meta name="video-versioned-asset" content="assets/models/versioned.html"><iframe src="assets/models/plain.html"></iframe>';
      const modelHtml = '<script src="../../../base/js/frame-client.js"></script><link rel="stylesheet" href="model.css">';
      const sharedHtml = '<script src="../../../base/js/engine.js"></script>';
      fs.writeFileSync(entry, entryHtml);
      fs.writeFileSync(path.join(assets, 'plain.html'), modelHtml);
      fs.writeFileSync(path.join(assets, 'versioned.html'), modelHtml);
      fs.writeFileSync(path.join(assets, 'model.css'), '.probe{background-image:url(../../../assets/logo.svg)}');
      fs.writeFileSync(path.join(assets, 'model.mjs'), 'import "../../../base/js/index.mjs"; import "../assets/local.mjs";');
      fs.writeFileSync(path.join(shared, 'shared.html'), sharedHtml);

      const web = path.join(root, 'published');
      const single = path.join(web, 'embed/demo');
      const site = path.join(web, 'site');

      function checkFailedBuild(build, out, entryFile) {
        const previous = fs.readFileSync(entryFile);
        const sidecar = path.join(out, 'old-sidecar.txt');
        fs.writeFileSync(sidecar, 'last known good release');
        const copy = fs.cpSync;
        try {
          fs.cpSync = (source, ...args) => {
            if (source === course) {
              assert.deepEqual(fs.readFileSync(entryFile), previous);
              throw new Error('Injected copy failure: ENOSPC');
            }
            return copy(source, ...args);
          };
          assert.throws(build, /ENOSPC/);
        } finally { fs.cpSync = copy; }
        assert.deepEqual(fs.readFileSync(entryFile), previous);
        assert.equal(fs.readFileSync(sidecar, 'utf8'), 'last known good release');

        const rename = fs.renameSync;
        try {
          fs.renameSync = (source, destination) => {
            if (path.basename(source) === 'next' && destination === out) throw new Error('Injected swap failure');
            return rename(source, destination);
          };
          assert.throws(build, /Injected swap failure/);
        } finally { fs.renameSync = rename; }
        assert.deepEqual(fs.readFileSync(entryFile), previous);
        assert.equal(fs.readFileSync(sidecar, 'utf8'), 'last known good release');
        assert.deepEqual(fs.readdirSync(path.dirname(out)).filter(name => name.startsWith('.html-video-bundle-')), []);
      }

      const buildSingle = () => bundleSingleVideo('demo', single, root);
      const buildSite = () => bundleStaticSite(['demo'], site, { projectRoot: root });
      buildSingle();
      buildSite();
      checkFailedBuild(buildSingle, single, path.join(single, 'index.html'));
      checkFailedBuild(buildSite, site, path.join(site, 'demo/index.html'));
      buildSingle();
      buildSite();
      assert.equal(fs.existsSync(path.join(single, 'old-sidecar.txt')), false);
      assert.equal(fs.existsSync(path.join(site, 'old-sidecar.txt')), false);

      // 运行时瘦身断言：排除 core/*.js、src/*、index.mjs、player-host.mjs；纯 2D 默认不含 Three.js
      for (const baseDir of [path.join(single, 'base'), path.join(site, 'base')]) {
        assert.equal(fs.existsSync(path.join(baseDir, 'js/engine.js')), true);
        assert.equal(fs.existsSync(path.join(baseDir, 'js/frame-client.js')), true);
        assert.equal(fs.existsSync(path.join(baseDir, 'js/offline-pack.js')), true);
        assert.equal(fs.existsSync(path.join(baseDir, 'js/core')), false);
        assert.equal(fs.existsSync(path.join(baseDir, 'js/src')), false);
        assert.equal(fs.existsSync(path.join(baseDir, 'js/frame-client-source.js')), false);
        assert.equal(fs.existsSync(path.join(baseDir, 'js/index.mjs')), false);
        assert.equal(fs.existsSync(path.join(baseDir, 'js/player-host.mjs')), false);
        assert.equal(fs.existsSync(path.join(baseDir, 'js/gl.js')), false);
        assert.equal(fs.existsSync(path.join(baseDir, 'vendor/three')), false);
      }

      // 显式开启 includeThree 或源码引用 gl.js 时保留 Three.js
      const withThreeOpt = path.join(web, 'with-three-opt');
      bundleSingleVideo('demo', withThreeOpt, root, { includeThree: true });
      assert.equal(fs.existsSync(path.join(withThreeOpt, 'base/js/gl.js')), true);
      assert.equal(fs.existsSync(path.join(withThreeOpt, 'base/vendor/three/build/three.custom.min.js')), true);

      const course3d = path.join(root, 'videos/demo3d');
      fs.mkdirSync(course3d, { recursive: true });
      fs.writeFileSync(path.join(course3d, 'index.html'), '<script type="module">import "../base/js/gl.js";</script>');
      const withThreeRef = path.join(web, 'with-three-ref');
      bundleSingleVideo('demo3d', withThreeRef, root);
      assert.equal(fs.existsSync(path.join(withThreeRef, 'base/js/gl.js')), true);
      assert.equal(fs.existsSync(path.join(withThreeRef, 'base/vendor/three/build/three.custom.min.js')), true);

      const outputAssets = path.join(single, 'assets/models');
      assert.equal(fs.readFileSync(path.join(outputAssets, 'shared.html'), 'utf8'), sharedHtml);
      assert.equal(fs.readFileSync(path.join(assets, 'plain.html'), 'utf8'), modelHtml);
      assert.match(fs.readFileSync(path.join(outputAssets, 'model.css'), 'utf8'), /url\(\.\.\/\.\.\/assets\/logo\.svg\)/);
      assert.equal(
        fs.readFileSync(path.join(outputAssets, 'model.mjs'), 'utf8'),
        'import "../../base/js/index.mjs"; import "../assets/local.mjs";'
      );

      const { srv, port } = await startEphemeralVideoServer({ videosDir: web });
      try {
        const prefix = new URL('http://127.0.0.1:' + port + '/embed/demo/');
        const index = await (await fetch(prefix)).text();
        const versioned = index.match(/content="(assets\/models\/versioned\.sha256-[a-f0-9]+\.html)"/)?.[1];
        assert.ok(versioned);
        for (const rel of ['assets/models/plain.html', 'assets/models/versioned.html', versioned]) {
          const iframe = new URL(rel, prefix);
          const body = await (await fetch(iframe)).text();
          const script = new URL(body.match(/<script src="([^"]+)"/)[1], iframe);
          assert.equal(script.pathname, '/embed/demo/base/js/frame-client.js');
          assert.equal((await fetch(script)).status, 200);
        }
      } finally {
        srv.closeAllConnections();
        await new Promise(resolve => srv.close(resolve));
      }
    } finally {
      if (prevRoot === undefined) delete process.env.VIDEO_PROJECT_ROOT;
      else process.env.VIDEO_PROJECT_ROOT = prevRoot;
    }
  });
});

test('bundle source preflight, protected directories, and depth rewriting', async () => {
  await withTempDir('bundle-guard-', async root => {
    fs.mkdirSync(path.join(root, 'videos/demo/components/nested'), { recursive: true });
    fs.mkdirSync(path.join(root, 'videos/demo/assets'), { recursive: true });
    fs.mkdirSync(path.join(root, 'videos/assets'), { recursive: true });
    fs.mkdirSync(path.join(root, 'videos/themes'), { recursive: true });
    fs.writeFileSync(path.join(root, 'videos/demo/index.html'), '<h1>Demo</h1>');
    fs.writeFileSync(path.join(root, 'videos/demo/js-dummy.txt'), 'ok');
    fs.writeFileSync(path.join(root, 'videos/assets/collide.svg'), '<svg>SHARED</svg>');
    fs.writeFileSync(path.join(root, 'videos/demo/assets/collide.svg'), '<svg>LOCAL</svg>');
    fs.writeFileSync(path.join(root, 'videos/demo/components/nested/card.js'), 'export const u = "../assets/collide.svg"; import "../../../base/js/engine.js";\n');

    const colOut = path.join(root, 'dist-col');
    runCliCmd(['bundle', 'demo', '--single', '--out', colOut], root);
    const nestedOut = fs.readFileSync(path.join(colOut, 'components/nested/card.js'), 'utf8');
    assert.ok(nestedOut.includes('./shared-assets/collide.svg') && nestedOut.includes('../../base/js/engine.js'));

    const outDir = path.join(root, 'dist-invalid-sources');
    const marker = path.join(outDir, 'previous-build.txt');
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(marker, 'last known good build', 'utf8');
    fs.writeFileSync(path.join(root, 'videos/not-a-directory'), 'not a video directory', 'utf8');
    fs.mkdirSync(path.join(root, 'outside-video'), { recursive: true });
    fs.writeFileSync(path.join(root, 'outside-video/index.html'), '<h1>Outside videos</h1>', 'utf8');

    for (const args of [
      ['demo', 'missing-video'],
      ['not-a-directory'],
      ['not-a-directory', '--single'],
      ['../outside-video'],
      ['../outside-video', '--single'],
    ]) {
      const r = spawnSync(process.execPath, [CLI_BIN, 'bundle', ...args, '--out', outDir], {
        cwd: root, encoding: 'utf8', env: { ...process.env, VIDEO_PROJECT_ROOT: root },
      });
      assert.notEqual(r.status, 0);
      assert.equal(fs.readFileSync(marker, 'utf8'), 'last known good build');
    }

    const validId = '演示 空格';
    const html = '<h1>Valid video</h1>';
    fs.mkdirSync(path.join(root, 'videos', validId));
    fs.writeFileSync(path.join(root, 'videos', validId, 'index.html'), html, 'utf8');
    runCliCmd(['bundle', validId, '--single', '--out', outDir], root);
    assert.equal(fs.readFileSync(path.join(outDir, 'index.html'), 'utf8'), html);

    // 保护目录与 junction 别名拒绝覆盖
    const pkg = path.join(root, 'guarded-package');
    fs.mkdirSync(path.join(pkg, 'tools/lib'), { recursive: true });
    fs.copyFileSync(path.join(PKG_ROOT, 'tools/bundle.mjs'), path.join(pkg, 'tools/bundle.mjs'));
    fs.cpSync(path.join(PKG_ROOT, 'tools/lib'), path.join(pkg, 'tools/lib'), { recursive: true });
    const fileOut = path.join(root, 'existing-file.txt');
    const markers = [
      path.join(root, '.git/HEAD'), path.join(pkg, '.git/HEAD'),
      path.join(pkg, 'runtime/base/js/engine.js'), path.join(pkg, 'bin/html-video.mjs'),
      path.join(pkg, 'skills/html-video/SKILL.md'), fileOut,
    ];
    for (const file of markers) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, 'protected source', 'utf8');
    }
    const alias = path.join(pkg, 'runtime-alias');
    fs.symlinkSync(path.join(pkg, 'runtime'), alias, process.platform === 'win32' ? 'junction' : 'dir');
    const targets = [
      root, path.join(root, 'videos'),
      path.join(root, '.git'), path.join(pkg, '.git'),
      path.join(pkg, 'runtime'), path.join(pkg, 'bin'), path.join(pkg, 'skills'), fileOut,
      path.join(alias, 'base'), path.join(alias, 'new-output'),
    ];
    for (const target of targets) {
      for (const flags of [[], ['--single']]) {
        const r = spawnSync(process.execPath, [path.join(pkg, 'tools/bundle.mjs'), 'demo', ...flags, '--out', target], {
          cwd: root, encoding: 'utf8', env: { ...process.env, VIDEO_PROJECT_ROOT: root },
        });
        assert.notEqual(r.status, 0, `bundle must reject protected output: ${target}`);
        for (const file of markers) assert.equal(fs.readFileSync(file, 'utf8'), 'protected source');
      }
    }
  });
});

test('input path component safety and module import isolation', async () => {
  await withTempDir('paths-and-imports-', async base => {
    for (const lang of ['en', 'zh-Hant-TW', 'pt_BR', 'es-419', '中文']) {
      assert.equal(localizeMediaRel('assets/soundtrack.m4a', lang), `assets/soundtrack.${lang}.m4a`);
      assert.equal(resolveLangMediaPaths({}, lang).timingsRel, `assets/voice/timings.${lang}.js`);
    }
    for (const invalid of ['../../keep', '..\\..\\keep', '.', '..', '... ', '\0en']) {
      assert.throws(() => localizeMediaRel('assets/soundtrack.m4a', invalid), /Invalid language code/);
      assert.throws(() => resolveLangMediaPaths({ audioSrc: false, bgm: false }, invalid), /Invalid language code/);
      assert.throws(() => loadVideoSandbox(base, 'demo', { lang: invalid }), /Invalid language code/);
      assert.throws(() => loadVideoSandbox(base, invalid), /Invalid video id/);
    }

    const python = resolvePython(undefined, true);
    const ffmpeg = resolveFfmpeg();
    const cases = [
      { name: 'build-lang', mode: 'build', id: 'demo', lang: '../../../keep' },
      { name: 'mix-lang', mode: 'mix', id: 'demo', lang: '../../../keep' },
      { name: 'build-id', mode: 'build', id: '../../../source', lang: '' },
    ];
    for (const spec of cases) {
      const project = path.join(base, spec.name, 'nested/project');
      const videoDir = path.resolve(project, 'videos', spec.id);
      const temporary = path.join(project, '.runtime', `${spec.mode}-${spec.id}${spec.lang ? '-' + spec.lang : ''}`);
      fs.mkdirSync(path.join(videoDir, 'js'), { recursive: true });
      fs.mkdirSync(path.join(videoDir, 'assets'), { recursive: true });
      fs.writeFileSync(path.join(videoDir, 'video.config.js'), 'V.config={width:320,height:180,audioSrc:false,bgm:false,tts:false,sceneScripts:["js/scenes.js"]};');
      fs.writeFileSync(path.join(videoDir, 'js/scenes.js'), 'V.scene({duration:1,lines:[],build(){},update(){}});');
      if (spec.mode === 'mix') {
        const timings = path.resolve(videoDir, `assets/voice/timings.${spec.lang}.js`);
        fs.mkdirSync(path.dirname(timings), { recursive: true });
        fs.writeFileSync(timings, 'V.voice=' + JSON.stringify({ src: false, durations: [[]], words: [[]], envelopes: [[]], lang: spec.lang }) + ';');
      }
      fs.mkdirSync(temporary, { recursive: true });
      const marker = path.join(temporary, 'keep.txt');
      fs.writeFileSync(marker, 'unrelated existing directory');
      const args = [CLI_BIN, spec.mode, spec.id, ...(spec.lang ? ['--lang', spec.lang] : [])];
      const r = spawnSync(process.execPath, args, {
        cwd: project, encoding: 'utf8', timeout: 30000,
        env: { ...process.env, VIDEO_PROJECT_ROOT: project, PYTHON_BIN: python, FFMPEG_BIN: ffmpeg },
      });
      assert.notEqual(r.status, 0);
      assert.equal(fs.existsSync(marker), true);
      assert.match(r.stderr, /Invalid language code|Invalid video id/);
    }

    // 模块入口隔离：导入 bundle/cli/render/audit-visual/verify-sync 不应触发 CLI
    const modRoot = path.join(base, 'module-entry');
    const dist = path.join(modRoot, 'dist');
    fs.mkdirSync(path.join(modRoot, 'videos/demo'), { recursive: true });
    fs.writeFileSync(path.join(modRoot, 'videos/demo/index.html'), '<h1>Demo</h1>');
    fs.mkdirSync(dist);
    const distMarker = path.join(dist, 'previous-build.txt');
    fs.writeFileSync(distMarker, 'preserve previous output');
    const toolsDir = path.join(PKG_ROOT, 'tools');
    for (const [name, args] of [
      ['bundle.mjs', []], ['cli.mjs', ['init', 'unrequested']],
      ['render.mjs', []], ['audit-visual.mjs', []], ['verify-sync.mjs', []],
    ]) {
      const main = path.join(modRoot, name);
      fs.writeFileSync(main, `import ${JSON.stringify(pathToFileURL(path.join(toolsDir, name)).href)};console.log(${JSON.stringify('import complete: ' + name)});`);
      const result = spawnSync(process.execPath, [main, ...args], {
        cwd: modRoot, encoding: 'utf8', timeout: 20000,
        env: { ...process.env, VIDEO_PROJECT_ROOT: modRoot },
      });
      assert.equal(result.status, 0, `${name}: ${result.stderr}`);
      assert.equal(fs.readFileSync(distMarker, 'utf8'), 'preserve previous output');
      assert.equal(fs.existsSync(path.join(modRoot, 'videos/unrequested')), false);
      assert.equal(result.stdout.trim(), 'import complete: ' + name);
    }
    const directOut = path.join(modRoot, 'direct-dist');
    const direct = spawnSync(process.execPath, [path.join(toolsDir, 'bundle.mjs'), 'demo', '--single', '--out', directOut], {
      cwd: modRoot, encoding: 'utf8', env: { ...process.env, VIDEO_PROJECT_ROOT: modRoot },
    });
    assert.equal(direct.status, 0, direct.stderr);
    assert.ok(fs.existsSync(path.join(directOut, 'index.html')));
  });
});

test('bundle emits package metadata, supports --no-runtime content packs and --runtime-only export', async () => {
  const pkgVersion = JSON.parse(fs.readFileSync(path.join(PKG_ROOT, 'package.json'), 'utf8')).version;
  const { bundleSingleVideo, bundleStaticSite, exportRuntimeAssets, PACKAGE_METADATA_FILE, RUNTIME_METADATA_FILE } =
    await import('../../tools/bundle.mjs');

  await withTempDir('bundle-meta-', async root => {
    fs.mkdirSync(path.join(root, 'videos/demo'), { recursive: true });
    fs.mkdirSync(path.join(root, 'videos/base'), { recursive: true });
    fs.writeFileSync(path.join(root, 'videos/demo/index.html'), '<!doctype html><script src="../base/js/engine.js"></script>');
    fs.writeFileSync(path.join(root, 'videos/base/custom.css'), '/* custom */');

    const singleOut = path.join(root, 'out-single');
    bundleSingleVideo('demo', singleOut, root, { offlinePack: true });
    const singleMeta = JSON.parse(fs.readFileSync(path.join(singleOut, PACKAGE_METADATA_FILE), 'utf8'));
    assert.equal(singleMeta.schemaVersion, 1);
    assert.equal(singleMeta.layout, 'single');
    assert.equal(singleMeta.engineVersion, pkgVersion);
    assert.equal(singleMeta.runtimeIncluded, true);
    assert.deepEqual(singleMeta.customBaseOverrides, ['custom.css']);
    assert.deepEqual(singleMeta.videos, ['demo']);
    const offline = JSON.parse(fs.readFileSync(path.join(singleOut, 'offline-manifest.json'), 'utf8'));
    assert.equal(offline.files.some(f => f.path === PACKAGE_METADATA_FILE), false);

    const noRuntimeOut = path.join(root, 'out-no-runtime');
    bundleSingleVideo('demo', noRuntimeOut, root, { includeRuntime: false });
    assert.equal(fs.existsSync(path.join(noRuntimeOut, 'base')), false);
    const slimMeta = JSON.parse(fs.readFileSync(path.join(noRuntimeOut, PACKAGE_METADATA_FILE), 'utf8'));
    assert.equal(slimMeta.runtimeIncluded, false);
    assert.deepEqual(slimMeta.customBaseOverrides, []);
    assert.throws(() => bundleStaticSite(['demo'], path.join(root, 'bad-site'), { projectRoot: root, includeRuntime: false, offlinePack: true }), /Cannot combine/);

    const runtimeFullOut = path.join(root, 'out-runtime-full');
    exportRuntimeAssets(runtimeFullOut, { projectRoot: root });
    const rtMeta = JSON.parse(fs.readFileSync(path.join(runtimeFullOut, RUNTIME_METADATA_FILE), 'utf8'));
    assert.equal(rtMeta.engineVersion, pkgVersion);
    assert.equal(rtMeta.includesThree, true);
    assert.ok(rtMeta.files.includes('js/engine.js') && rtMeta.files.includes('js/frame-client.js') && rtMeta.files.includes('js/gl.js'));
    assert.equal(fs.existsSync(path.join(runtimeFullOut, 'js/player-host.mjs')), false);

    const cliRuntimeOut = path.join(root, 'out-runtime-cli');
    runCliCmd(['bundle', '--runtime-only', '--no-three', '--out', cliRuntimeOut], root);
    const cliRtMeta = JSON.parse(fs.readFileSync(path.join(cliRuntimeOut, RUNTIME_METADATA_FILE), 'utf8'));
    assert.equal(cliRtMeta.includesThree, false);
    assert.equal(fs.existsSync(path.join(cliRuntimeOut, 'js/gl.js')), false);
    assert.equal(fs.existsSync(path.join(cliRuntimeOut, 'js/engine.js')), true);
  });
});
