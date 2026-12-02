// 全仓圈复杂度（Cyclomatic Complexity）硬门禁校验器（基于 acorn AST 与 Python ast，生产函数 CC < 15）
// 用法：node tools/check-complexity.mjs [--max 14] [--test-max 20] [--root <目录>]
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parse } from 'acorn';

const PKG_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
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
  const maxDefault = parseNumFlag(args, '--max', 14);
  const testMax = args.includes('--test-max')
    ? parseNumFlag(args, '--test-max', 20)
    : (hasMax ? maxDefault : 20);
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
    else if (/\.(m?js|py)$/.test(entry.name) && !shouldSkipFile(full)) out.push(full);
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

function countScopeCc(fnNode) {
  let cc = 1;
  const stack = [];
  for (const param of fnNode.params || []) stack.push(param);
  if (fnNode.body) stack.push(fnNode.body);
  while (stack.length > 0) {
    const node = stack.pop();
    if (FN_TYPES.has(node.type)) continue;
    cc += nodeBranchCost(node);
    for (const child of collectChildNodes(node)) stack.push(child);
  }
  return cc;
}

function collectAllFunctions(ast) {
  const fns = [];
  const stack = [{ node: ast, parent: null }];
  while (stack.length > 0) {
    const { node, parent } = stack.pop();
    if (FN_TYPES.has(node.type)) fns.push({ node, parent });
    for (const child of collectChildNodes(node)) stack.push({ node: child, parent: node });
  }
  return fns;
}

function analyzeJsFile(filePath) {
  const src = fs.readFileSync(filePath, 'utf8');
  const ast = parseJsAst(src, filePath);
  return collectAllFunctions(ast).map(({ node, parent }) => ({
    file: filePath,
    name: resolveFnName(node, parent),
    line: node.loc?.start?.line || 1,
    cc: countScopeCc(node),
  }));
}

const PY_AST_SCRIPT = `
import ast, json, sys

BRANCH_TYPES = (ast.If, ast.IfExp, ast.For, ast.AsyncFor, ast.While, ast.ExceptHandler)

def node_branch_cost(node):
    if isinstance(node, BRANCH_TYPES):
        return 1
    if hasattr(ast, 'MatchCase') and isinstance(node, ast.MatchCase):
        return 1
    if isinstance(node, ast.BoolOp):
        return len(node.values) - 1
    if isinstance(node, ast.comprehension):
        return 1 + len(node.ifs)
    return 0

def count_scope_cc(root):
    cc = 1
    stack = list(ast.iter_child_nodes(root))
    while stack:
        node = stack.pop()
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
            continue
        cc += node_branch_cost(node)
        stack.extend(ast.iter_child_nodes(node))
    return cc

out = []
for fp in sys.argv[1:]:
    with open(fp, encoding='utf-8') as f:
        tree = ast.parse(f.read(), filename=fp)
    for node in ast.walk(tree):
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            out.append({'file': fp, 'name': node.name, 'line': node.lineno, 'cc': count_scope_cc(node)})
print(json.dumps(out))
`;

function findPythonBin() {
  for (const bin of [process.env.PYTHON_BIN, 'python', 'python3'].filter(Boolean)) {
    const r = spawnSync(bin, ['--version'], { encoding: 'utf8' });
    if (r.status === 0) return bin;
  }
  return null;
}

function analyzePyFiles(pyFiles) {
  if (!pyFiles.length) return [];
  const py = findPythonBin();
  if (!py) throw new Error('Python interpreter required to check .py cyclomatic complexity.');
  const r = spawnSync(py, ['-c', PY_AST_SCRIPT, ...pyFiles], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`Python AST check failed: ${r.stderr}`);
  return JSON.parse(r.stdout);
}

function isTestFile(filePath, sourceRoot) {
  const rel = path.relative(sourceRoot, filePath).replace(/\\/g, '/');
  return rel.startsWith('tests/');
}

const { maxDefault, testMax, sourceRoot } = parseCliOpts(process.argv.slice(2));
const allFiles = collectSourceFiles(sourceRoot);
const jsFiles = allFiles.filter(f => /\.(m?js)$/.test(f));
const pyFiles = allFiles.filter(f => f.endsWith('.py'));

const records = [
  ...jsFiles.flatMap(analyzeJsFile),
  ...analyzePyFiles(pyFiles),
];

const violations = records
  .map(r => ({ ...r, limit: isTestFile(r.file, sourceRoot) ? testMax : maxDefault }))
  .filter(r => r.cc > r.limit)
  .sort((a, b) => b.cc - a.cc);
const peak = records.reduce((m, r) => (r.cc > m ? r.cc : m), 0);

if (violations.length > 0) {
  console.error(`❌ Cyclomatic complexity check FAILED (${violations.length} function(s) exceeded limit):`);
  for (const v of violations) {
    console.error(`  [CC=${v.cc} > ${v.limit}] ${path.relative(sourceRoot, v.file)}:${v.line} -> ${v.name}`);
  }
  process.exit(1);
}

console.log(`✅ Cyclomatic complexity check PASSED: ${records.length} functions across ${allFiles.length} files (peak CC=${peak}, prod<=${maxDefault}, tests<=${testMax}).`);
