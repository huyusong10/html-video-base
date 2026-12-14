import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { withTempDir } from '../helpers/temp-dir.mjs';
import { PKG_ROOT } from '../../tools/lib/paths.mjs';
import { scanHealth } from '../../tools/check-health.mjs';

function run(root, ...args) {
  return spawnSync(process.execPath, [path.join(PKG_ROOT, 'tools/check-health.mjs'), '--root', root, '--json', ...args],
    { cwd: root, encoding: 'utf8' });
}

test('Python 仅解析源码，嵌套异步函数独立计分，elif 不加深嵌套', async () => {
  await withTempDir('health-python-', root => {
    fs.writeFileSync(path.join(root, '语音.py'), [
      'import os, sys', 'from os import path', 'raise RuntimeError("do not execute")',
      'def outer(x):', '    counter = 0', '    counter += 1', '    async def inner(a, b, c):',
      '        if a: return', '        elif b:', '            for item in c: pass', '    return inner',
    ].join('\n'));
    const [file] = scanHealth(root).files;
    assert.equal(file.physicalLines, 11);
    assert.deepEqual(file.metrics, { cc: 4, nesting: 2, lines: 13, functions: 2, imports: 2, state: 1, inputs: 3 });
    assert.deepEqual(file.locations.cc, { name: 'inner', line: 7 });
  });
});

test('Python 按声明区分同名对象，保留闭包共享，文档字符串与排版不计分', async () => {
  await withTempDir('health-python-scope-', root => {
    const target = path.join(root, 'sample.py');
    const code = [
      'import os as st',
      'st.getcwd(); st.listdir(); st.getpid(); st.getppid(); st.getlogin()',
      'def outer(st):',
      '    st.x = st.a; st.y = st.b',
      '    def inner():',
      '        st.z = st.c',
      '        return st.d',
      '    return inner',
      'def other(st): st.f = st.e',
    ].join('\n');
    fs.writeFileSync(target, code);
    const [before] = scanHealth(root).files;
    assert.equal(before.metrics.inputs, 4);
    assert.equal(before.metrics.state, 3);
    assert.deepEqual(before.locations.inputs, { name: 'st', line: 4, scope: 'outer@L3' });
    fs.writeFileSync(target, '"""模块说明"""\n\n' + code.replace('st.x = st.a; st.y', '"""函数说明"""\n    # 说明\n    st.x = (\n        st.a\n    )\n    st.y'));
    const [after] = scanHealth(root).files;
    assert.notEqual(after.physicalLines, before.physicalLines);
    assert.deepEqual(after.metrics, before.metrics);
    assert.equal(after.locations.inputs.line, 9);
  });
});

test('命令行按模式返回退出码，空目录和解析失败不能生成或覆盖基线', async () => {
  await withTempDir('health-cli-', root => {
    const baseline = path.join(root, 'limits.json');
    const flags = ['--baseline', baseline];
    assert.equal(run(root, ...flags, '--update-baseline').status, 2);
    assert.equal(fs.existsSync(baseline), false);
    const target = path.join(root, 'module.js');
    fs.writeFileSync(target, 'const x = 1;\n' + '\n'.repeat(800));
    assert.equal(run(root, '--strict').status, 0);
    fs.writeFileSync(target, 'run();'.repeat(801));
    const created = run(root, ...flags, '--update-baseline');
    assert.equal(created.status, 0, created.stderr);
    const saved = fs.readFileSync(baseline, 'utf8');
    assert.deepEqual(JSON.parse(saved), { 'module.js': { lines: 801 } });
    assert.equal(run(root, ...flags).status, 0);
    assert.equal(run(root, ...flags, '--strict').status, 1);
    fs.appendFileSync(target, '\n// 注释\n' + '\n'.repeat(800));
    assert.equal(run(root, ...flags).status, 0);
    fs.appendFileSync(target, 'run();');
    const growth = run(root, ...flags);
    assert.equal(growth.status, 1);
    assert.equal(JSON.parse(growth.stdout).gate.regressions[0].after, 802);
    fs.writeFileSync(path.join(root, 'module.js'), 'const x = 1;');
    const cleared = run(root, ...flags);
    assert.equal(cleared.status, 1);
    assert.equal(JSON.parse(cleared.stdout).gate.staleCeilings[0].key, 'lines');
    fs.writeFileSync(path.join(root, 'bad.mjs'), 'function (');
    const broken = run(root, ...flags, '--update-baseline');
    assert.equal(broken.status, 2);
    assert.match(broken.stderr, /bad\.mjs/);
    assert.equal(fs.readFileSync(baseline, 'utf8'), saved);
  });
});
