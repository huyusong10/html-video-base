// 全仓圈复杂度（Cyclomatic Complexity）硬门禁校验器（基于 acorn AST 与 Python ast，生产函数 CC < 15）
// 用法：node tools/check-complexity.mjs [--max 14] [--test-max 20] [--root <目录>]
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { parse } from 'acorn';
import { isMainModule, PKG_ROOT, resolvePython } from './lib/paths.mjs';

// lint:cc 和健康度报告共用 CONTRIBUTING.md 约定的生产、测试上限。
export const CC_LIMITS = { production: 14, tests: 20 };
const SKIP_DIRS = new Set(['node_modules', '.git', '.runtime', 'vendor', '__pycache__', 'dist']);
const FN_TYPES = new Set(['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression']);
const SIMPLE_BRANCH_TYPES = new Set([
  'IfStatement',
  'ConditionalExpression',
  'ForStatement',
  'ForInStatement',
  'ForOfStatement',
  'WhileStatement',
  'DoWhileStatement',
  'CatchClause',
]);
const LOGICAL_ASSIGN_OPS = new Set(['&&=', '||=', '??=']);

function parseNumFlag(args, name, fallback) {
  const idx = args.indexOf(name);
  if (idx < 0) return fallback;
  const val = Number(args[idx + 1]);
  return Number.isFinite(val) && val > 0 ? val : fallback;
}

function parseSourceRoot(args) {
  const index = args.indexOf('--root');
  if (index < 0) return PKG_ROOT;
  const directory = args[index + 1];
  if (!directory || directory.startsWith('--')) throw new Error('--root requires a source directory.');
  const root = path.resolve(directory);
  if (!fs.statSync(root, { throwIfNoEntry: false })?.isDirectory()) {
    throw new Error(`Source directory not found: ${root}`);
  }
  return root;
}

function parseCliOpts(args) {
  const hasMax = args.includes('--max');
  const maxDefault = parseNumFlag(args, '--max', CC_LIMITS.production);
  const testMax = args.includes('--test-max')
    ? parseNumFlag(args, '--test-max', CC_LIMITS.tests)
    : (hasMax ? maxDefault : CC_LIMITS.tests);
  return { maxDefault, testMax, sourceRoot: parseSourceRoot(args) };
}

function shouldSkipFile(filePath) {
  const norm = filePath.replace(/\\/g, '/');
  // 跳过由源码自动拼接的产物（engine.js 与 frame-client.js），避免同一函数被重复统计。
  return norm.endsWith('/runtime/base/js/engine.js')
    || norm.endsWith('/base/js/engine.js')
    || norm.endsWith('/runtime/base/js/frame-client.js')
    || norm.endsWith('/base/js/frame-client.js');
}

function collectSourceFiles(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) collectSourceFiles(full, out);
    else if (entry.isFile() && /\.(m?js|py)$/.test(entry.name) && !shouldSkipFile(full)) out.push(full);
  }
  return out;
}

function parseJsAst(src, filePath) {
  const opts = { ecmaVersion: 'latest', allowHashBang: true, locations: true };
  try {
    return parse(src, { ...opts, sourceType: 'module' });
  } catch {
    try {
      return parse(src, { ...opts, sourceType: 'script' });
    } catch (err) {
      throw new Error(`JS parse failed in ${filePath}: ${err.message}`, { cause: err });
    }
  }
}

function pushChildValues(val, out) {
  if (Array.isArray(val)) {
    for (const item of val) {
      if (item && typeof item.type === 'string') out.push(item);
    }
  } else if (val && typeof val.type === 'string') {
    out.push(val);
  }
}

function collectChildNodes(node) {
  const out = [];
  for (const [key, val] of Object.entries(node)) {
    if (key === 'loc' || key === 'start' || key === 'end') continue;
    pushChildValues(val, out);
  }
  return out;
}

function propertyKeyName(key) {
  if (!key) return '';
  if (key.type === 'Identifier') return key.name;
  if (key.type === 'Literal') return String(key.value);
  return '';
}

function resolveAssignName(left) {
  if (!left) return '';
  if (left.type === 'Identifier') return left.name;
  if (left.type === 'MemberExpression' && left.property) return left.property.name || '';
  return '';
}

function resolveParentName(node, parent) {
  if ((parent.type === 'Property' || parent.type === 'MethodDefinition') && parent.value === node) {
    return propertyKeyName(parent.key);
  }
  if (parent.type === 'VariableDeclarator' && parent.init === node && parent.id) {
    return parent.id.name || '';
  }
  if (parent.type === 'AssignmentExpression' && parent.right === node) {
    return resolveAssignName(parent.left);
  }
  return '';
}

function resolveFnName(node, parent) {
  if (node.id && node.id.name) return node.id.name;
  const fromParent = parent ? resolveParentName(node, parent) : '';
  if (fromParent) return fromParent;
  return node.type === 'ArrowFunctionExpression' ? '<arrow>' : '<anonymous>';
}

function nodeBranchCost(node) {
  if (SIMPLE_BRANCH_TYPES.has(node.type)) return 1;
  if (node.type === 'SwitchCase' && node.test !== null) return 1;
  if (node.type === 'LogicalExpression') return 1;
  if (node.type === 'AssignmentExpression' && LOGICAL_ASSIGN_OPS.has(node.operator)) return 1;
  if ((node.type === 'MemberExpression' || node.type === 'CallExpression') && node.optional) return 1;
  return 0;
}

const NESTED_BLOCKS = new Set([
  'IfStatement', 'ForStatement', 'ForInStatement', 'ForOfStatement', 'WhileStatement',
  'DoWhileStatement', 'SwitchStatement', 'TryStatement',
]);

function measureFlow(fnNode) {
  let cc = 1;
  let nesting = 0;
  const stack = [...fnNode.params, fnNode.body].map(node => ({ node, depth: 0 }));
  while (stack.length > 0) {
    const { node, depth } = stack.pop();
    if (FN_TYPES.has(node.type)) continue;
    cc += nodeBranchCost(node);
    const next = depth + Number(NESTED_BLOCKS.has(node.type));
    nesting = Math.max(nesting, next);
    for (const child of collectChildNodes(node)) {
      // 同一条 else if 链上的条件平级，分支数仍按原有门禁逐个累计。
      const chained = node.type === 'IfStatement' && child === node.alternate && child.type === 'IfStatement';
      stack.push({ node: child, depth: chained ? depth : next });
    }
  }
  return { cc, nesting };
}

export function* walkJs(ast) {
  const stack = [{ node: ast, parent: null }];
  while (stack.length > 0) {
    const entry = stack.pop();
    yield entry;
    for (const child of collectChildNodes(entry.node)) stack.push({ node: child, parent: entry.node });
  }
}

function analyzeJsFile(filePath) {
  const src = fs.readFileSync(filePath, 'utf8');
  const ast = parseJsAst(src, filePath);
  const functions = [];
  for (const { node, parent } of walkJs(ast)) {
    if (!FN_TYPES.has(node.type)) continue;
    functions.push({ node, name: resolveFnName(node, parent), line: node.loc.start.line, ...measureFlow(node) });
  }
  const lines = src ? src.split(/\r?\n/).length - Number(src.endsWith('\n')) : 0;
  return { file: filePath, lines, ast, functions };
}

function analyzePyFiles(pyFiles) {
  if (!pyFiles.length) return [];
  const script = path.join(PKG_ROOT, 'tools/lib/source-metrics.py');
  const r = spawnSync(resolvePython(PKG_ROOT), [script, ...pyFiles], { encoding: 'utf8' });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error(`Python AST check failed: ${r.stderr}`);
  return JSON.parse(r.stdout);
}

// 逐文件交给调用方，避免在全仓统计时同时持有所有 JS 语法树。
export function* scanSources(sourceRoot) {
  const pyFiles = [];
  for (const file of collectSourceFiles(sourceRoot).sort()) {
    if (file.endsWith('.py')) pyFiles.push(file);
    else yield analyzeJsFile(file);
  }
  yield* analyzePyFiles(pyFiles);
}

export function sourceGroup(filePath, sourceRoot) {
  const rel = path.relative(sourceRoot, filePath).replace(/\\/g, '/');
  return rel.startsWith('tests/') ? 'tests' : 'production';
}

function main() {
  const { maxDefault, testMax, sourceRoot } = parseCliOpts(process.argv.slice(2));
  const violations = [];
  let files = 0, count = 0, peak = 0;
  for (const { file, functions } of scanSources(sourceRoot)) {
    files++;
    const limit = sourceGroup(file, sourceRoot) === 'tests' ? testMax : maxDefault;
    for (const { name, line, cc } of functions) {
      count++;
      peak = Math.max(peak, cc);
      if (cc > limit) violations.push({ file, name, line, cc, limit });
    }
  }
  if (violations.length > 0) {
    console.error(`❌ Cyclomatic complexity check FAILED (${violations.length} function(s) exceeded limit):`);
    for (const v of violations.sort((a, b) => b.cc - a.cc)) {
      console.error(`  [CC=${v.cc} > ${v.limit}] ${path.relative(sourceRoot, v.file)}:${v.line} -> ${v.name}`);
    }
    process.exitCode = 1;
    return;
  }
  console.log(`✅ Cyclomatic complexity check PASSED: ${count} functions across ${files} files (peak CC=${peak}, prod<=${maxDefault}, tests<=${testMax}).`);
}

if (isMainModule(import.meta.url)) main();
