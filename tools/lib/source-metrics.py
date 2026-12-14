"""用标准库为复杂度门禁和健康报告采集 Python 指标，不执行被检查的源码。"""
import ast
import json
import sys
from collections import Counter, defaultdict

FUNCTIONS = (ast.FunctionDef, ast.AsyncFunctionDef)
BRANCH_TYPES = (ast.If, ast.IfExp, ast.For, ast.AsyncFor, ast.While, ast.ExceptHandler)
BLOCK_TYPES = (ast.If, ast.For, ast.AsyncFor, ast.While, ast.Try, ast.With, ast.AsyncWith)


def node_branch_cost(node):
    if isinstance(node, BRANCH_TYPES):
        return 1
    if isinstance(node, ast.BoolOp):
        return len(node.values) - 1
    if isinstance(node, ast.comprehension):
        return 1 + len(node.ifs)
    return 0


def children(node, depth):
    # ast 把 elif 表示成 orelse 内的 If，与 JS 的 else if 一样按平级处理。
    for child in ast.iter_child_nodes(node):
        chained = isinstance(node, ast.If) and isinstance(child, ast.If) and child in node.orelse
        yield child, depth + int(isinstance(node, BLOCK_TYPES) and not chained)


def measure_function(root):
    cc, nesting = 1, 0
    writes = Counter()
    stack = list(children(root, 0))
    while stack:
        node, depth = stack.pop()
        if isinstance(node, (*FUNCTIONS, ast.ClassDef)):
            continue
        if isinstance(node, ast.Name) and isinstance(node.ctx, ast.Store):
            writes[node.id] += 1
        cc += node_branch_cost(node)
        nesting = max(nesting, depth + int(isinstance(node, BLOCK_TYPES)))
        stack.extend(children(node, depth))
    args = root.args
    inputs = len(args.posonlyargs + args.args + args.kwonlyargs) + bool(args.vararg) + bool(args.kwarg)
    return dict(name=root.name, line=root.lineno, cc=cc, nesting=nesting, inputs=inputs,
                state=sum(n > 1 for n in writes.values()))


COMPREHENSIONS = (ast.ListComp, ast.SetComp, ast.DictComp, ast.GeneratorExp)


def declare_import(node, names, imports):
    if isinstance(node, ast.Import):
        imports.update(alias.name for alias in node.names)
    else:
        imports.add('.' * node.level + (node.module or ''))
    for alias in node.names:
        names[alias.asname or alias.name.split('.')[0]] = 'import'


def declare(node, names, imports):
    if isinstance(node, (ast.Import, ast.ImportFrom)):
        declare_import(node, names, imports)
    elif isinstance(node, (*FUNCTIONS, ast.ClassDef)):
        names[node.name] = 'local'
    elif isinstance(node, ast.arg):
        names[node.arg] = 'local'
    elif isinstance(node, ast.Name) and isinstance(node.ctx, ast.Store):
        names.setdefault(node.id, 'local')
    elif isinstance(node, ast.ExceptHandler) and node.name:
        names[node.name] = 'local'
    elif isinstance(node, (ast.Global, ast.Nonlocal)):
        for name in node.names:
            names[name] = 'global' if isinstance(node, ast.Global) else 'nonlocal'


def field_owner(scopes, bindings, name):
    for scope in reversed(scopes):
        # 方法内的自由变量从外层函数或模块查找，类属性不在其词法作用域内。
        if isinstance(scope, ast.ClassDef) and scope is not scopes[-1]:
            continue
        kind = bindings[scope].get(name)
        if kind == 'global':
            break
        if kind == 'import':
            return None
        if kind == 'local':
            return scope
    return None if bindings[scopes[0]].get(name) == 'import' else scopes[0]


def scoped_children(node, scopes):
    # 函数默认值和装饰器在外层求值，形参及函数体才属于新作用域。
    if isinstance(node, (*FUNCTIONS, ast.Lambda, ast.ClassDef)):
        inner = (*scopes, node)
        for child in ast.iter_child_nodes(node):
            local = isinstance(child, (ast.arguments, ast.stmt)) or child is node.body
            yield child, inner if local else scopes
        return
    if isinstance(node, COMPREHENSIONS):
        scopes = (*scopes, node)
    for child in ast.iter_child_nodes(node):
        outer = isinstance(node, ast.arguments) and not isinstance(child, ast.arg)
        if isinstance(node, ast.comprehension) and node is scopes[-1].generators[0] and child is node.iter:
            outer = True
        yield child, scopes[:-1] if outer else scopes


def measure_fields(tree):
    bindings, imports, references = defaultdict(dict), set(), []
    stack = [(tree, (tree,))]
    while stack:
        node, scopes = stack.pop()
        declare(node, bindings[scopes[-1]], imports)
        if isinstance(node, ast.Attribute) and isinstance(node.value, ast.Name):
            references.append((node, scopes))
        stack.extend(scoped_children(node, scopes))

    # 收齐整个作用域的声明后再查找，避免把同名参数当成导入模块或拆散闭包的共享状态。
    fields = defaultdict(dict)
    for node, scopes in references:
        name = node.value.id
        owner = field_owner(scopes, bindings, name)
        if owner is None:
            continue
        kind = 'inputs' if isinstance(node.ctx, ast.Load) else 'state'
        attrs = fields[owner, name, kind]
        attrs[node.attr] = min(node.lineno, attrs.get(node.attr, node.lineno))
    widths = []
    for (owner, name, kind), attrs in fields.items():
        label = '<module>' if owner is tree else f"{getattr(owner, 'name', type(owner).__name__)}@L{owner.lineno}"
        widths.append(dict(name=name, line=min(attrs.values()), scope=label, **{kind: len(attrs)}))
    return len(imports), widths


def analyze_file(file):
    with open(file, encoding='utf-8-sig') as source:
        code = source.read()
    tree = ast.parse(code, filename=file)
    imports, fields = measure_fields(tree)
    functions, lines = [], 0
    for node in ast.walk(tree):
        if isinstance(node, FUNCTIONS):
            functions.append(measure_function(node))
        # 文档字符串是语法树中的表达式语句，与注释一样不计入代码规模。
        if isinstance(node, ast.stmt):
            lines += 1
        if isinstance(node, (ast.Module, ast.ClassDef, *FUNCTIONS)) and ast.get_docstring(node, clean=False) is not None:
            lines -= 1
    return dict(file=file, lines=len(code.splitlines()), logicalLines=lines, imports=imports, functions=functions, fields=fields)


if __name__ == '__main__':
    print(json.dumps([analyze_file(file) for file in sys.argv[1:]]))
