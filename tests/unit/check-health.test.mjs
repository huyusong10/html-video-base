import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { withTempDir } from '../helpers/temp-dir.mjs';
import { buildBaseline, compareBaseline, scanHealth, scoreFile, summarize } from '../../tools/check-health.mjs';

function write(root, file, source) {
  const target = path.join(root, file);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, source);
}

test('运行时闭包、回调、字段读写与静态依赖独立计数，排除组装产物和第三方代码', async () => {
  await withTempDir('health-js-', root => {
    for (const rel of ['runtime/base/js/engine.js', 'runtime/base/js/frame-client.js', 'vendor/dep.js', '.runtime/x.py', 'dist/test.js', 'node_modules/x.js']) {
      write(root, rel, '!!!');
    }
    write(root, 'runtime/base/js/src/frame-client.js', [
      "import { a } from './lib.js';",
      "export { b } from './lib.js';",
      '(function (V) {',
      '  const S = {};',
      '  V.start = () => { S.a = 1; S.a++; S.b = S.c + S.d; };',
      '  V.stop = function () { S.b = 0; };',
      '  function decide(x) { if (x) return; else if (x?.id) { while (x.ok) break; } }',
      '  const wrap = () => function () { if (a) return; };',
      '})(globalThis.V);',
    ].join('\r\n') + '\r\n');
    const result = scanHealth(root);
    assert.equal(result.summary.files, 1);
    const [f] = result.files;
    assert.equal(f.physicalLines, 9);
    assert.deepEqual(f.metrics, { cc: 5, nesting: 2, lines: 19, functions: 6, inputs: 3, state: 2, imports: 1 });
    assert.deepEqual(f.locations.cc, { name: 'decide', line: 7 });
    assert.deepEqual(f.locations.state, { name: 'S', line: 5, scope: '<anonymous>@L3' });
    assert.equal(f.locations.inputs.name, 'S');
    assert.equal(result.groups.tests, null);
  });
});

test('同名快照分别计量，导入模块不遮蔽同名参数，闭包仍共享同一声明', async () => {
  await withTempDir('health-bindings-', root => {
    write(root, 'toolbar.mjs', [
      'import * as st from "./api.js";',
      'st.a(); st.b(); st.c(); st.d(); st.e();',
      'function playback(st) { st.a = st.x; st.b = st.y; return () => { st.c = st.z; return st.w; }; }',
      'function audio(st) { st.d = st.vol; st.e = st.mute; }',
      'function display({ value: st = {} }) { st.f = st.zoom; }',
    ].join('\n'));
    const [f] = scanHealth(root).files;
    assert.equal(f.metrics.inputs, 4);
    assert.equal(f.metrics.state, 3);
    assert.equal(f.metrics.imports, 1);
    assert.deepEqual(f.locations.inputs, { name: 'st', line: 3, scope: 'playback@L3' });
    assert.deepEqual(f.locations.state, f.locations.inputs);
  });
});

test('块、循环和异常参数各自遮蔽外层绑定，var 仍归属函数', async () => {
  await withTempDir('health-blocks-', root => {
    write(root, 'scope.js', [
      'function setup() {',
      '  const get = () => st.first;',
      '  if (enabled) { var st = {}; st.a = st.second; }',
      '  { const [st] = values; st.d = st.local; }',
      '  for (const st of values) st.e = st.item;',
      '  try { st.b = st.third; } catch (st) { st.f = st.error; }',
      '}',
    ].join('\n'));
    const [f] = scanHealth(root).files;
    assert.equal(f.metrics.inputs, 3);
    assert.equal(f.metrics.state, 2);
    assert.deepEqual(f.locations.inputs, { name: 'st', line: 2, scope: 'setup@L1' });
  });
});

test('压行、折行、缩进、注释和空行不改变文件得分、聚合或基线', async () => {
  await withTempDir('health-format-', root => {
    const compact = 'export function run(st){' + 'use(st.value);'.repeat(801) + '}';
    const expanded = '/* 说明 */\r\nexport function run(st) {\r\n'
      + '\tuse(\r\n\t\tst.value,\r\n\t); // 调用\r\n\r\n'.repeat(801) + '}\r\n';
    write(root, 'main.js', compact);
    for (let i = 0; i < 6; i++) write(root, i + '.js', 'run();\n'.repeat(100));
    const before = scanHealth(root);
    write(root, 'main.js', expanded);
    const after = scanHealth(root);
    const [a] = before.files, [b] = after.files;
    assert.equal(a.metrics.lines, 802);
    assert.deepEqual(b.metrics, a.metrics);
    assert.equal(b.score, a.score);
    assert.notEqual(b.physicalLines, a.physicalLines);
    assert.notEqual(b.locations.inputs.line, a.locations.inputs.line);
    assert.deepEqual(buildBaseline(after.files), { 'main.js': { lines: 802 } });
    assert.deepEqual(after.summary, { ...before.summary, physicalLines: after.summary.physicalLines });
  });
});

test('同一份 JS 在 tests 内外使用不同的圈复杂度上限，形参解构与闭包状态可定位', async () => {
  await withTempDir('health-cc-', root => {
    const code = 'function factory(ctx) { let a, b; let c; const { x, y, z, w } = ctx; return () => {'
      + 'if (x) return y;'.repeat(14) + '}; }';
    write(root, 'prod.js', code);
    write(root, 'tests/one.mjs', code);
    const { files, groups } = scanHealth(root);
    assert.equal(groups.production.overMetrics, 1);
    assert.equal(groups.tests.overMetrics, 0);
    assert.deepEqual(buildBaseline(files), { 'prod.js': { cc: 15 } });
    assert.equal(files[0].metrics.inputs, 4);
    assert.equal(files[0].metrics.state, 3);
    assert.equal(files[0].locations.state.name, 'factory');
    assert.equal(files[0].locations.cc.name, '<arrow>');
  });
});

test('类的实例字段与构造赋值去重，不混入静态成员或其他类的状态', async () => {
  await withTempDir('health-fields-', root => {
    write(root, 'types.js', [
      'class First { static config; a; constructor() { this.a = 1; this.b = 2; } }',
      'const Other = class { x; #x; y; static setup() { this.z = 1; } };',
    ].join('\n'));
    const [item] = scanHealth(root).files;
    assert.equal(item.metrics.state, 3);
    assert.deepEqual(item.locations.state, { name: 'Other', line: 2 });
  });
});

test('上限内至少 80 分，超过极限或三项越线判红，仓库等级按红黄灯封顶', () => {
  const metrics = { cc: 10, nesting: 3, lines: 500, functions: 50, state: 12, inputs: 12, imports: 15 };
  const normal = { metrics, ...scoreFile(metrics), atLimit: [] };
  assert.equal(normal.score, 100);
  const limit = scoreFile({ ...metrics, state: 20 });
  assert.equal(limit.dimensions.state, 80);
  assert.equal(limit.score, 94);
  assert.deepEqual(limit.over, {});
  assert.equal(scoreFile({ ...metrics, state: 21 }).tier, 'yellow');
  assert.equal(scoreFile({ ...metrics, state: 45 }).tier, 'yellow');
  assert.equal(scoreFile({ ...metrics, state: 46 }).tier, 'red');
  assert.equal(scoreFile({ cc: 14, nesting: 4, lines: 800, functions: 80, state: 20, inputs: 20, imports: 25 }).score, 80);
  assert.equal(scoreFile({ ...metrics, cc: 15, imports: 26, inputs: 21 }).tier, 'red');
  const worst = scoreFile({ ...metrics, cc: 25, nesting: 7, state: 45 });
  assert.equal(worst.score, 42);
  const files = Array.from({ length: 10 }, (_, i) => ({ ...normal, file: String(i) }));
  Object.assign(files[0], scoreFile({ ...metrics, inputs: 21 }));
  assert.equal(summarize(files).grade, 'B');
  Object.assign(files[0], worst);
  const summary = summarize(files);
  assert.equal(summary.score, 91.9);
  assert.equal(summary.rawGrade, 'A');
  assert.equal(summary.red, 1);
  assert.equal(summary.grade, 'C');
  assert.equal(summary.capReason, 'red');
  assert.equal(summary.passRate, 90);
  assert.equal(summary.tailCount, 5);
  assert.equal(summarize(Array(401).fill(files[1])).tailCount, 21);
  assert.equal(summarize([]), null);
});

test('基线逐文件逐指标比较，可区分新增、恶化、改善和移除', () => {
  const prev = { a: { state: 25, inputs: 26 }, b: { lines: 900 } };
  const next = { a: { state: 24, inputs: 27 }, c: { functions: 85 } };
  const { regressions, improved } = compareBaseline(next, prev);
  assert.deepEqual(regressions.map(c => c.key), ['inputs', 'functions']);
  assert.deepEqual(improved.map(c => c.key), ['state', 'lines']);
});
