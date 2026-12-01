// 统一基于 node:util parseArgs 的轻量 CLI 参数解析封装
import { parseArgs } from 'node:util';

export function normalizeCliArgs(argv = []) {
  const out = [];
  for (const raw of argv) {
    const a = String(raw);
    const eq = a.startsWith('--') ? a.indexOf('=') : -1;
    if (eq > 2) out.push(a.slice(0, eq), a.slice(eq + 1));
    else out.push(a);
  }
  return out;
}

export function parseCliFlags(argv, options = {}) {
  return parseArgs({
    args: normalizeCliArgs(argv),
    options,
    allowPositionals: true,
    strict: false,
  });
}
