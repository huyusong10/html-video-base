// 校验文档、CLI 帮助与 package.json 导出入口之间的一致性，防止参数/链接/版本号漂移
import { resolveStageSpec } from '../../tools/render.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { PKG_ROOT } from '../../tools/lib/paths.mjs';

function readRel(relPath) {
  return fs.readFileSync(path.join(PKG_ROOT, relPath), 'utf8');
}

function extractRelativeLinks(markdown) {
  const links = [];
  const re = /\[[^\]]+\]\(([^)]+)\)/g;
  let m;
  while ((m = re.exec(markdown))) {
    const raw = m[1].trim();
    if (/^(?:https?:|mailto:|#)/i.test(raw)) continue;
    const target = raw.split('#')[0];
    if (target) links.push(target);
  }
  return links;
}

function extractCliSubcommands(cliSource) {
  const m = /const COMMANDS = \{([\s\S]*?)\};/.exec(cliSource);
  assert.ok(m, 'COMMANDS object must exist in tools/cli.mjs');
  const cmds = [];
  for (const line of m[1].split('\n')) {
    const k = /^\s*(?:'([^']+)'|([a-zA-Z0-9-]+))\s*:/.exec(line);
    if (!k) continue;
    const name = k[1] || k[2];
    if (name === 'new' || name === 'check-cc') continue;
    cmds.push(name);
  }
  return cmds;
}

test('docs links, CLI commands, bitrate defaults and package exports stay in sync', () => {
  const refsDir = path.join(PKG_ROOT, 'skills/html-video/references');
  const referenceDocs = fs.readdirSync(refsDir).filter(f => f.endsWith('.md')).sort().map(f => `skills/html-video/references/${f}`);
  const docsWithLinks = [
    'README.md',
    'README.en.md',
    'CONTRIBUTING.md',
    'skills/html-video/SKILL.md',
    ...referenceDocs,
  ];

  for (const rel of docsWithLinks) {
    const content = readRel(rel);
    const baseDir = path.dirname(path.join(PKG_ROOT, rel));
    for (const target of extractRelativeLinks(content)) {
      const resolved = path.resolve(baseDir, target);
      assert.ok(fs.existsSync(resolved), `${rel}: broken markdown link (${target})`);
    }
    if (rel !== 'skills/html-video/SKILL.md') {
      assert.ok(!content.includes('·'), `${rel}: must not contain middle dot ·`);
    }
  }

  for (const hostDoc of ['skills/html-video/references/player-host.md', 'skills/html-video/references/player-host.en.md']) {
    const content = readRel(hostDoc);
    assert.match(content, /frame-ancestors/);
    assert.match(content, /sandboxedByHeader/);
    assert.match(content, /@font-face/);
    assert.doesNotMatch(content, /(?:import|导入).*base\/js\/player-host\.mjs/);
  }

  const policySrc = readRel('runtime/base/js/src/embedding-policy.js');
  const sdkSrc = readRel('runtime/base/js/player-host.mjs');
  for (const token of ["STANDARD: 'standard'", "SANDBOX: 'sandbox'", "'html-video-mode'", "'html-video-host-origin'"]) {
    assert.ok(policySrc.includes(token), `embedding-policy.js missing protocol token: ${token}`);
    assert.ok(sdkSrc.includes(token), `player-host.mjs missing protocol token: ${token}`);
  }
  assert.match(readRel('skills/html-video/references/player-host.md'), /loadingProgress/);
  assert.match(readRel('skills/html-video/references/player-host.en.md'), /loadingProgress/);
  for (const hostDoc of ['skills/html-video/references/player-host.md', 'skills/html-video/references/player-host.en.md']) {
    const hostTxt = readRel(hostDoc);
    for (const token of ['expectedEngineVersion', 'html-video-package.json', 'getCues', '--runtime-only', 'allow="autoplay"']) {
      assert.ok(hostTxt.includes(token), `${hostDoc} missing host mounting doc token: ${token}`);
    }
  }
  assert.match(readRel('skills/html-video/references/external-sources.md'), /runSteps/);
  assert.match(readRel('skills/html-video/references/frame-interfaces.md'), /getPerf/);

  for (const readmeRel of ['README.md', 'README.en.md']) {
    const md = readRel(readmeRel);
    assert.doesNotMatch(md, /"html-video-base"\s*:\s*"[\^~]?\d+\.\d+\.\d+"/, `${readmeRel}: must not pin package semver`);
    assert.doesNotMatch(md, /\bv\d+\.\d+\.\d+\b/, `${readmeRel}: must not mention hardcoded vX.Y.Z version`);
    assert.doesNotMatch(md, /--bitrate\s+128k\b/, `${readmeRel}: stale --bitrate 128k`);
  }

  const cliSource = readRel('tools/cli.mjs');
  const commands = extractCliSubcommands(cliSource);
  assert.ok(commands.length >= 12);
  for (const cmd of commands) {
    assert.ok(readRel('README.md').includes(`html-video ${cmd}`), `README.md missing CLI command: ${cmd}`);
    assert.ok(readRel('README.en.md').includes(`html-video ${cmd}`), `README.en.md missing CLI command: ${cmd}`);
    assert.ok(cliSource.includes(`html-video ${cmd}`), `tools/cli.mjs printHelp missing CLI command: ${cmd}`);
  }

  assert.doesNotMatch(cliSource, /--bitrate\s+128k\b/, 'tools/cli.mjs: stale --bitrate 128k');
  assert.match(cliSource, /--bitrate\s+160k\b/);
  assert.doesNotMatch(readRel('skills/html-video/SKILL.md'), /--bitrate\s+128k\b/, 'SKILL.md: stale --bitrate 128k');
  assert.equal(resolveStageSpec({}, {}).audioBitrate, '160k');

  const pkg = JSON.parse(readRel('package.json'));
  const entryTargets = [
    ...Object.values(pkg.bin || {}),
    ...Object.values(pkg.exports || {}),
  ];
  for (const relTarget of entryTargets) {
    assert.ok(fs.existsSync(path.join(PKG_ROOT, relTarget)), `package.json target missing: ${relTarget}`);
  }
});
