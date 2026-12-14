import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { parse } from 'acorn';
import { walkJs } from '../../tools/check-complexity.mjs';

test('播放器内部命令均有唯一提供者，包括按配置启用的控件', () => {
  const dir = new URL('../../runtime/base/js/core/', import.meta.url);
  const owners = new Map(), uses = [];
  // 运行时按工厂拼装 fn。只检查真实读写，避免另外维护一份容易过期的声明清单。
  for (const file of fs.readdirSync(dir).filter(name => /^13.*\.js$/.test(name))) {
    const ast = parse(fs.readFileSync(new URL(file, dir), 'utf8'), {ecmaVersion:'latest', locations:true});
    for (const {node} of walkJs(ast)) {
      if (node.type === 'MemberExpression' && node.object.name === 'fn') {
        uses.push([node.property.name, file + ':' + node.loc.start.line]);
      }
      if (node.type !== 'CallExpression' || node.callee.object?.name !== 'Object'
        || node.callee.property.name !== 'assign' || node.arguments[0]?.name !== 'fn') continue;
      for (const prop of node.arguments[1].properties) {
        const key = prop.key.name;
        assert.ok(!owners.has(key), key + ' registered by ' + owners.get(key) + ' and ' + file);
        owners.set(key, file);
      }
    }
  }
  assert.ok(uses.length);
  for (const [key, site] of uses) assert.ok(owners.has(key), site + ' missing fn.' + key);
});
