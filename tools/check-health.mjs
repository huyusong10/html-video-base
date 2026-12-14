// 仓库静态健康报告。只读源码和本地 Git 历史，只有 --update-baseline 会写文件。
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import { CC_LIMITS, scanSources, sourceGroup, walkJs } from './check-complexity.mjs';
import { PKG_ROOT, isMainModule } from './lib/paths.mjs';

// 沿用 scene3d-engine 的四维权重与超限分档。行数改按语句计量，保留原有 500/800/1500
// 预警刻度，避免同时改变采样和阈值。只有圈复杂度参与原有的强制门禁。
const WEIGHTS = { control: 0.3, structure: 0.3, state: 0.2, coupling: 0.2 };
const METRICS = {
  cc:        { dimension: 'control',   weight: 0.65, warn: 10, limit: CC_LIMITS.production, cap: 25, label: '圈复杂度' },
  nesting:   { dimension: 'control',   weight: 0.35, warn: 3, limit: 4, cap: 7, label: '嵌套' },
  lines:     { dimension: 'structure', weight: 0.5, warn: 500, limit: 800, cap: 1500, label: '逻辑行数' },
  functions: { dimension: 'structure', weight: 0.5, warn: 50, limit: 80, cap: 160, label: '函数数量' },
  state:     { dimension: 'state',     weight: 1, warn: 12, limit: 20, cap: 45, label: '可变状态' },
  inputs:    { dimension: 'coupling',  weight: 0.65, warn: 12, limit: 20, cap: 40, label: '接口宽度' },
  imports:   { dimension: 'coupling',  weight: 0.35, warn: 15, limit: 25, cap: 45, label: '静态依赖' },
};

function specsFor(group) {
  if (group !== 'tests') return METRICS;
  const ratio = CC_LIMITS.tests / CC_LIMITS.production;
  const cc = METRICS.cc;
  return { ...METRICS, cc: { ...cc, warn: Math.round(cc.warn * ratio), limit: CC_LIMITS.tests, cap: Math.round(cc.cap * ratio) } };
}

function scopeStats(params, body) {
  const patterns = params.map(p => p.type === 'AssignmentPattern' ? p.left : p);
  const ids = new Set(patterns.filter(p => p.type === 'Identifier').map(p => p.name));
  let inputs = patterns.reduce((sum, p) => sum + (p.properties?.length ?? 1), 0);
  let state = 0;
  for (const stmt of body) {
    const decl = stmt.type === 'ExportNamedDeclaration' ? stmt.declaration : stmt;
    if (decl?.type !== 'VariableDeclaration') continue;
    if (decl.kind !== 'const') state += decl.declarations.length;
    for (const { id, init } of decl.declarations) {
      if (id.type === 'ObjectPattern' && ids.has(init?.name)) inputs = Math.max(inputs, id.properties.length);
    }
  }
  return { state, inputs };
}

// 语句和声明各计一次。忽略空语句、块和导出包装，避免分号、花括号和换行改变规模。
function isLogicalLine(node) {
  if (node.type === 'BlockStatement' || node.type === 'EmptyStatement') return false;
  if (node.type === 'MethodDefinition' || node.type === 'PropertyDefinition') return true;
  return node.type.endsWith('Statement') || (node.type.endsWith('Declaration') && !node.declaration?.type?.endsWith('Declaration'));
}

function bindPattern(scope, pattern) {
  if (!pattern) return;
  switch (pattern.type) {
    case 'Identifier':
      scope.names[pattern.name] = { name: pattern.name, scope: scope.label };
      break;
    case 'AssignmentPattern': bindPattern(scope, pattern.left); break;
    case 'RestElement': bindPattern(scope, pattern.argument); break;
    case 'ArrayPattern': pattern.elements.forEach(p => bindPattern(scope, p)); break;
    case 'ObjectPattern': pattern.properties.forEach(p => bindPattern(scope, p.value ?? p.argument)); break;
  }
}

const SCOPES = new Set([
  'BlockStatement', 'ForStatement', 'ForInStatement', 'ForOfStatement', 'SwitchStatement', 'CatchClause',
  'ClassExpression', 'ClassDeclaration', 'StaticBlock',
]);

// 类的实例字段、方法和箭头回调共用 this。静态成员不计入实例状态，普通嵌套函数另有 this。
function thisBinding(outer, node, parent, fnLabel) {
  if (node.type === 'ClassExpression' || node.type === 'ClassDeclaration') {
    return { name: node.id?.name || parent.id?.name || '<class>' };
  }
  if (node.type === 'StaticBlock' || node.static) return null;
  if (fnLabel && node.type !== 'ArrowFunctionExpression' && parent.type !== 'MethodDefinition') {
    return { name: 'this', scope: fnLabel };
  }
  return outer.self;
}

// 名字表沿词法作用域查找，字段按声明对象去重。闭包共享外层声明，同名参数和局部变量各自独立。
function enterScope(outer, node, parent, fnLabel) {
  if (!outer) {
    const root = { names: Object.create(null), label: '<module>', self: { name: 'this' } };
    root.vars = root;
    return root;
  }
  if (!fnLabel && !node.static && !SCOPES.has(node.type)) return outer;
  const scope = {
    names: Object.create(outer.names), label: fnLabel || outer.label,
    self: thisBinding(outer, node, parent, fnLabel),
  };
  scope.vars = fnLabel || node.type === 'StaticBlock' ? scope : outer.vars;
  return scope;
}

function declareNames(scope, outer, node) {
  if (node.type === 'VariableDeclaration') {
    const target = node.kind === 'var' ? scope.vars : scope;
    for (const decl of node.declarations) bindPattern(target, decl.id);
  } else if (node.type === 'ImportDeclaration') {
    // 只有实际引用导入绑定时才跳过字段统计，同名参数仍然计入。
    for (const spec of node.specifiers) scope.names[spec.local.name] = { imported: true };
  } else if (node.type === 'CatchClause') bindPattern(scope, node.param);
  else if (node.params || node.type === 'ClassDeclaration' || node.type === 'ClassExpression') {
    bindPattern(node.type.endsWith('Declaration') ? outer : scope, node.id);
    for (const param of node.params || []) bindPattern(scope, param);
  }
}

function recordField(objects, target, key, node) {
  if (!target || target.imported) return;
  if (!objects.has(target)) objects.set(target, { name: target.name || target, scope: target.scope, line: node.loc.start.line, keys: new Set() });
  const obj = objects.get(target);
  obj.keys.add(key);
  obj.line = Math.min(obj.line, node.loc.start.line);
}

function fieldKey(key) {
  if (key.type === 'PrivateIdentifier') return '#' + key.name;
  // 无法静态求值时用节点本身去重，源码偏移会随排版变化，也可能与数字字段同名。
  return key.type === 'Literal' ? String(key.value) : key.name ?? key;
}

function recordReference({ node, parent, scope }, reads, writes) {
  const { object } = node;
  if (object.type !== 'Identifier' && object.type !== 'ThisExpression') return;
  const target = object.type === 'ThisExpression' ? scope.self : scope.names[object.name] ?? object.name;
  const key = fieldKey(node.property);
  const assigned = parent.type === 'AssignmentExpression' && parent.left === node;
  // 注册方法不算数据写入，复合赋值同时读写。
  if (!assigned || parent.operator !== '=') recordField(reads, target, key, node);
  if (parent.type === 'UpdateExpression' || (assigned && !['FunctionExpression', 'ArrowFunctionExpression'].includes(parent.right.type))) {
    recordField(writes, target, key, node);
  }
}

// 先收齐声明再解析引用，避免遍历顺序或声明位置影响闭包与 var 的绑定。
function jsStats(ast, functions) {
  const reads = new Map(), writes = new Map();
  const labels = new Map(functions.map(f => [f.node, f.name + '@L' + f.line]));
  const scopes = new WeakMap(), references = [];
  let lines = 0;
  for (const { node, parent } of walkJs(ast)) {
    if (isLogicalLine(node)) lines++;
    const outer = scopes.get(parent);
    const scope = enterScope(outer, node, parent, labels.get(node));
    scopes.set(node, scope);
    declareNames(scope, outer, node);
    if (node.type === 'PropertyDefinition') recordField(writes, scope.self, fieldKey(node.key), node);
    if (node.type === 'MemberExpression' && !node.computed) references.push({ node, parent, scope });
  }
  for (const ref of references) recordReference(ref, reads, writes);
  const fields = [];
  for (const { keys, ...loc } of reads.values()) fields.push({ ...loc, inputs: keys.size });
  for (const { keys, ...loc } of writes.values()) fields.push({ ...loc, state: keys.size });
  fields.push({ name: '<module>', line: 1, state: scopeStats([], ast.body).state });
  return { logicalLines: lines, imports: new Set(ast.body.filter(n => n.source).map(n => n.source.value)).size, fields };
}

function measureFile(source, ccLimit) {
  const { ast, functions, lines: physicalLines } = source;
  const { logicalLines, imports, fields } = ast ? jsStats(ast, functions) : source;
  const metrics = { cc: 0, nesting: 0, lines: logicalLines, functions: functions.length, state: 0, inputs: 0, imports };
  const locations = {};
  const atLimit = [];
  function peak(key, value, { name, line, scope }) {
    if (value <= metrics[key]) return;
    metrics[key] = value;
    locations[key] = scope ? { name, line, scope } : { name, line };
  }
  for (const obj of fields) {
    peak('inputs', obj.inputs || 0, obj);
    peak('state', obj.state || 0, obj);
  }
  for (const fn of functions) {
    const stats = fn.node ? scopeStats(fn.node.params, fn.node.body.type === 'BlockStatement' ? fn.node.body.body : []) : fn;
    peak('cc', fn.cc, fn);
    peak('nesting', fn.nesting, fn);
    peak('state', stats.state, fn);
    peak('inputs', stats.inputs, fn);
    if (fn.cc === ccLimit) atLimit.push({ name: fn.name, line: fn.line });
  }
  return { metrics, physicalLines, locations, atLimit };
}

const round = value => Number(value.toFixed(1));
const keys = Object.keys(METRICS);
const dimensionKeys = Object.fromEntries(Object.keys(WEIGHTS).map(name =>
  [name, keys.filter(key => METRICS[key].dimension === name)]));

// 与参考脚本同一分档公式。文件和单维分别归一化，越线后按最严重一项及累计幅度各占一半扣分。
function subsetScore(metrics, subset, specs) {
  const weight = key => WEIGHTS[specs[key].dimension] * specs[key].weight;
  const totalWeight = subset.reduce((sum, key) => sum + weight(key), 0);
  let warning = 0, count = 0, max = 0, sum = 0;
  for (const key of subset) {
    const { warn, limit, cap } = specs[key];
    const value = metrics[key] ?? 0;
    if (value > warn) warning += weight(key) / totalWeight * Math.min(1, (value - warn) / (limit - warn));
    if (value <= limit) continue;
    const breach = (value - limit) / (cap - limit);
    count++;
    max = Math.max(max, breach);
    sum += breach;
  }
  if (max > 1 || count >= 3) {
    const divisor = Math.min(5, Math.max(2, subset.length));
    const excess = (Math.min(1, Math.max(0, max - 1)) + Math.min(1, sum / divisor)) / 2;
    return Math.min(59.9, round(60 * (1 - excess)));
  }
  if (count) {
    const pressure = (max + Math.min(1, sum / Math.min(3, subset.length))) / 2;
    return Math.min(79.9, round(80 - 20 * pressure));
  }
  return Math.max(80, round(100 - 30 * warning));
}

export function scoreFile(metrics, specs = METRICS) {
  const dimensions = Object.fromEntries(Object.entries(dimensionKeys).map(([name, subset]) =>
    [name, subsetScore(metrics, subset, specs)]));
  const over = Object.fromEntries(keys.filter(k => metrics[k] > specs[k].limit).map(k => [k, metrics[k]]));
  const score = subsetScore(metrics, keys, specs);
  const band = score < 60 ? 'red' : score < 80 ? 'yellow' : 'green';
  const tier = band === 'green' ? (score >= 90 ? 'excellent' : 'pass') : band;
  return { dimensions, score, band, tier, over };
}

function gradeFromScore(score) {
  if (score >= 90) return 'A';
  if (score >= 80) return 'B';
  if (score >= 70) return 'C';
  return score >= 60 ? 'D' : 'F';
}

function compareRisk(a, b) {
  return a.score - b.score || b.metrics.lines - a.metrics.lines || a.file.localeCompare(b.file);
}

export function summarize(files) {
  if (!files.length) return null;
  // 评分、同分排序和聚合权重统一用逻辑行数。物理行数只展示，排版不能改变末尾 5% 的样本。
  const sorted = [...files].sort(compareRisk);
  const tail = sorted.slice(0, Math.max(5, Math.ceil(files.length * 0.05)));
  const sum = fn => files.reduce((total, f) => total + fn(f), 0);
  const weight = f => Math.max(1, f.metrics.lines);
  const totalWeight = sum(weight);
  const dimensions = {};
  function aggregate(pick) {
    const mean = sorted.reduce((total, f) => total + weight(f) * pick(f), 0) / totalWeight;
    const low = tail.reduce((total, f) => total + pick(f), 0) / tail.length;
    return round(0.6 * mean + 0.4 * low);
  }
  for (const key of Object.keys(WEIGHTS)) dimensions[key] = aggregate(f => f.dimensions[key]);
  const score = aggregate(f => f.score);
  const counts = { excellent: 0, pass: 0, yellow: 0, red: 0 };
  for (const f of files) counts[f.tier]++;
  const green = counts.excellent + counts.pass;
  const rawGrade = gradeFromScore(score);
  const capReason = counts.red && score >= 80 ? 'red' : counts.yellow && score >= 90 ? 'yellow' : null;
  const grade = capReason === 'red' ? 'C' : capReason === 'yellow' ? 'B' : rawGrade;
  return {
    files: files.length, lines: sum(f => f.metrics.lines), physicalLines: sum(f => f.physicalLines ?? 0),
    functions: sum(f => f.metrics.functions),
    atLimit: sum(f => f.atLimit.length), tailCount: tail.length, dimensions, score, rawGrade, grade,
    gradeCapped: grade !== rawGrade, capReason, ...counts, green, passRate: round(green / files.length * 100),
    overFiles: files.filter(f => Object.keys(f.over).length).length, overMetrics: sum(f => Object.keys(f.over).length),
  };
}

function recentTouches(root) {
  try {
    // 只做优先级参考，浅克隆或未安装 Git 不影响静态分数。
    const list = execFileSync('git', ['log', '-20', '--pretty=format:', '--name-only', '-z', '--', '.'],
      { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    const counts = new Map();
    for (const file of list.split('\0').filter(Boolean)) counts.set(file, (counts.get(file) || 0) + 1);
    return counts;
  } catch { return null; }
}

export function scanHealth(root) {
  const files = [];
  const touches = recentTouches(root);
  for (const source of scanSources(root)) {
    const file = path.relative(root, source.file).replace(/\\/g, '/');
    const group = sourceGroup(source.file, root);
    const specs = specsFor(group);
    const data = measureFile(source, specs.cc.limit);
    files.push({ file, group, touches: touches ? touches.get(file) || 0 : null, ...data, ...scoreFile(data.metrics, specs) });
  }
  if (!files.length) throw new Error('没有找到可评估的 JS、MJS 或 Python 源码。');
  files.sort(compareRisk);
  const groups = {};
  for (const name of ['production', 'tests']) groups[name] = summarize(files.filter(f => f.group === name));
  const dirs = new Map();
  for (const item of files) {
    const dir = path.posix.dirname(item.file);
    if (!dirs.has(dir)) dirs.set(dir, []);
    dirs.get(dir).push(item);
  }
  const directories = [...dirs].map(([dir, list]) => ({ dir, ...summarize(list) })).sort((a, b) => a.score - b.score);
  return { summary: summarize(files), groups, directories, files };
}

// 基线只保存逐文件超限值。改进项单独提示，不允许一个指标的改善抵消另一个指标的回退。
export function buildBaseline(files) {
  return Object.fromEntries(files.filter(f => Object.keys(f.over).length)
    .map(f => [f.file, f.over]).sort(([a], [b]) => a.localeCompare(b)));
}

export function compareBaseline(current, baseline) {
  const regressions = [], improved = [];
  for (const file of new Set([...Object.keys(current), ...Object.keys(baseline)])) {
    const prev = baseline[file] || {};
    const next = current[file] || {};
    for (const key of new Set([...Object.keys(prev), ...Object.keys(next)])) {
      const before = prev[key] ?? null, after = next[key] ?? null;
      if (before === after) continue;
      const entries = before === null || (after !== null && after > before) ? regressions : improved;
      entries.push({ file, key, before, after });
    }
  }
  return { regressions, improved };
}

function readBaseline(filename) {
  const base = JSON.parse(fs.readFileSync(filename, 'utf8'));
  if (!base || typeof base !== 'object' || Array.isArray(base)) throw new Error('健康度基线应为对象。');
  for (const [file, values] of Object.entries(base)) {
    if (!values || typeof values !== 'object' || Array.isArray(values)) throw new Error(`基线格式错误 ${file}`);
    for (const [key, value] of Object.entries(values)) {
      if (!Object.hasOwn(METRICS, key) || !Number.isInteger(value) || value <= 0) {
        throw new Error(`无效的基线项 ${file} ${key}`);
      }
    }
  }
  return base;
}

function evaluate(files, options) {
  const current = buildBaseline(files);
  const filename = options.baseline;
  if (options['update-baseline']) {
    if (!filename || options.strict) throw new Error('--update-baseline 需指定 --baseline <文件>，且不能与 --strict 同用。');
    if (fs.existsSync(filename)) readBaseline(filename);
    fs.writeFileSync(filename, JSON.stringify(current, null, 2) + '\n');
    return { mode: 'updated', filename };
  }
  if (options.strict) return { mode: 'strict', ...compareBaseline(current, {}) };
  if (filename) {
    const changes = compareBaseline(current, readBaseline(filename));
    // 仍越线的部分改善只提示，已经达标或文件移除时必须清除旧豁免，防止回退被放行。
    const staleCeilings = changes.improved.filter(change => change.after === null);
    return { mode: 'baseline', ...changes, staleCeilings };
  }
  return { mode: 'report' };
}

function formatSummary(label, stats) {
  const { control, structure, state, coupling } = stats.dimensions;
  const cap = stats.gradeCapped ? `，原始 ${stats.rawGrade}，${stats.capReason === 'red' ? '红灯' : '黄灯'}封顶` : '';
  return `${label}  ${stats.score}/100 (${stats.grade}${cap})  ${stats.files} 文件 / ${stats.lines} 逻辑行 / ${stats.physicalLines} 物理行 / ${stats.functions} 函数`
    + `  通过率 ${stats.passRate}% (${stats.green}/${stats.files})`
    + `  控制 ${control}  结构 ${structure}  状态 ${state}  耦合 ${coupling}`
    + `  超限 ${stats.overFiles} 文件 ${stats.overMetrics} 项  CC 达上限 ${stats.atLimit} 个`;
}

function formatFinding(item) {
  const labels = { red: '红灯', yellow: '黄灯', pass: '通过' };
  const specs = specsFor(item.group);
  const parts = Object.entries(item.over).map(([key, value]) => {
    const loc = item.locations[key];
    const where = loc ? ` (${loc.name} L${loc.line}${loc.scope ? '，作用域 ' + loc.scope : ''})` : '';
    return `${specs[key].label} ${value}>${specs[key].limit}${where}`;
  });
  const hot = item.touches == null ? '' : `  近20次提交改动 ${item.touches} 次`;
  return `  [${labels[item.tier]}] ${item.score}  ${item.file}  ${parts.join('，')}${hot}`;
}

function printReport({ summary, groups, directories, files, gate }) {
  console.log(formatSummary('全仓', summary));
  for (const [key, label] of [['production', '非测试'], ['tests', '测试']]) {
    if (groups[key]) console.log(formatSummary(label, groups[key]));
  }
  console.log(`红灯 ${summary.red}  黄灯 ${summary.yellow}  绿灯 ${summary.green}  最低 ${summary.tailCount} 个文件占总分 40%`);
  console.log(`绿灯中优秀 ${summary.excellent}  通过 ${summary.pass}`);
  if (summary.overFiles) {
    console.log('\n有超限项的目录');
    for (const dir of directories.filter(d => d.overFiles)) console.log(formatSummary(dir.dir, dir));
    console.log('\n超限文件（按得分升序）');
    for (const item of files.filter(f => Object.keys(f.over).length)) console.log(formatFinding(item));
  }
  if (summary.pass) {
    console.log('\n通过但低于 90 分的文件');
    for (const item of files.filter(f => f.tier === 'pass')) console.log(formatFinding(item));
  }
  printGate(gate);
}

function printGate(gate) {
  if (gate.mode === 'updated') console.log(`已写入基线 ${gate.filename}`);
  if (gate.mode === 'strict') console.log(`严格检查发现 ${gate.regressions.length} 项超限。`);
  if (gate.mode !== 'baseline') return;
  if (gate.staleCeilings.length) console.log(`有 ${gate.staleCeilings.length} 项过期豁免，请从基线移除。`);
  console.log(`\n基线对比  新增或恶化 ${gate.regressions.length} 项，改善或移除 ${gate.improved.length} 项`);
  for (const change of [...gate.regressions, ...gate.improved]) {
    console.log(`  ${change.file}  ${METRICS[change.key].label}  ${change.before ?? '未超限'} → ${change.after ?? '已消除'}`);
  }
}

function main() {
  const { values } = parseArgs({ options: {
    root: { type: 'string', default: PKG_ROOT }, json: { type: 'boolean' }, strict: { type: 'boolean' },
    baseline: { type: 'string' }, 'update-baseline': { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
  } });
  if (values.help) {
    console.log('node tools/check-health.mjs [--root 目录] [--json] [--strict | --baseline 文件 [--update-baseline]]');
    console.log('默认只报告。--strict 拦截全部超限项，--baseline 拦截新增、恶化和过期豁免。--update-baseline 显式写入当前超限值。');
    return;
  }
  // 扫描必须完整成功后才能比对或写入基线，避免漏扫被当作改进。
  const result = scanHealth(path.resolve(values.root));
  result.gate = evaluate(result.files, values);
  if (values.json) {
    const specs = { production: METRICS, tests: specsFor('tests') };
    console.log(JSON.stringify({ weights: WEIGHTS, specs, ...result }, null, 2));
  } else printReport(result);
  if (result.gate.regressions?.length || result.gate.staleCeilings?.length) process.exitCode = 1;
}

if (isMainModule(import.meta.url)) {
  try { main(); } catch (error) {
    console.error(`健康度检查失败  ${error.message}`);
    process.exitCode = 2;
  }
}
