import ts from 'typescript';
import type { FileEntry } from '../contracts.js';
import { createSourceFileForEntry } from '../walker.js';
import { directoryOf } from './project-paths.js';

/** A folder (repo-relative, '' for the root) that a loader enumerates. */
interface LoadedDir {
  dir: string;
  recursive: boolean;
}

/**
 * A value known without running the code: either a plain string, or a path
 * anchored at the scanned root (built from `__dirname` and friends).
 */
interface StaticValue {
  anchored: boolean;
  text: string;
}

const READDIR_NAMES = new Set(['readdirSync', 'readdir']);
const CODE_EXT_RE = /\.(?:[cm]?[jt]s|[jt]sx)$/;
/** Bounds identifier chasing, so `const a = a` cannot loop. */
const MAX_DEPTH = 8;

/** Joins relative segments onto a root-relative path; null when it escapes the root. */
function joinWithinRoot(base: string, rest: string): string | null {
  const out = base ? base.split('/') : [];
  for (const part of rest.split('/')) {
    if (!part || part === '.') continue;
    if (part !== '..') out.push(part);
    else if (out.pop() === undefined) return null;
  }
  return out.join('/');
}

function anchored(text: string | null): StaticValue | null {
  return text === null ? null : { anchored: true, text };
}

function append(left: StaticValue, right: StaticValue, separator: string): StaticValue | null {
  if (right.anchored) return null;
  if (!left.anchored) return { anchored: false, text: left.text + separator + right.text };
  // `__dirname + 'x'` names a sibling of the folder, not a child; not modelled.
  if (!separator && right.text && !right.text.startsWith('/')) return null;
  return anchored(joinWithinRoot(left.text, right.text));
}

function calleeName(node: ts.CallExpression): string {
  const callee = node.expression;
  if (ts.isIdentifier(callee)) return callee.text;
  return ts.isPropertyAccessExpression(callee) ? callee.name.text : '';
}

function isImportMeta(node: ts.Expression, property: string): boolean {
  return ts.isPropertyAccessExpression(node) && ts.isMetaProperty(node.expression) && node.name.text === property;
}

/** The `const`/`let` initializer or parameter that `name` refers to at `from`. */
function lookup(name: string, from: ts.Node): ts.Expression | ts.ParameterDeclaration | null {
  for (let scope: ts.Node | undefined = from.parent; scope; scope = scope.parent) {
    if (ts.isFunctionLike(scope)) {
      const param = scope.parameters.find((p) => ts.isIdentifier(p.name) && p.name.text === name);
      if (param) return param;
    }
    if (!ts.isBlock(scope) && !ts.isSourceFile(scope)) continue;
    for (const statement of scope.statements) {
      if (!ts.isVariableStatement(statement)) continue;
      for (const decl of statement.declarationList.declarations) {
        if (ts.isIdentifier(decl.name) && decl.name.text === name) return decl.initializer ?? null;
      }
    }
  }
  return null;
}

function evaluateCall(node: ts.CallExpression, relPath: string, depth: number): StaticValue | null {
  const name = calleeName(node);
  const [first, ...rest] = node.arguments;
  if (!first) return null;
  if (name === 'fileURLToPath') return evaluate(first, relPath, depth + 1);
  if (name === 'dirname') {
    const inner = evaluate(first, relPath, depth + 1);
    return inner?.anchored ? anchored(directoryOf(inner.text)) : null;
  }
  if (name !== 'join' && name !== 'resolve') return null;
  let value = evaluate(first, relPath, depth + 1);
  for (const arg of rest) {
    const next = evaluate(arg, relPath, depth + 1);
    if (!value || !next) return null;
    value = append(value, next, '/');
  }
  return value;
}

/** `new URL('./x', import.meta.url)`. */
function evaluateUrl(node: ts.NewExpression, relPath: string): StaticValue | null {
  const [spec, base] = node.arguments ?? [];
  if (!spec || !base || !ts.isStringLiteralLike(spec) || !isImportMeta(base, 'url')) return null;
  return anchored(joinWithinRoot(directoryOf(relPath), spec.text));
}

function evaluate(node: ts.Expression, relPath: string, depth = 0): StaticValue | null {
  if (depth > MAX_DEPTH) return null;
  if (ts.isStringLiteralLike(node)) return { anchored: false, text: node.text };
  if (ts.isParenthesizedExpression(node)) return evaluate(node.expression, relPath, depth + 1);
  if (isImportMeta(node, 'dirname')) return anchored(directoryOf(relPath));
  if (isImportMeta(node, 'filename') || isImportMeta(node, 'url')) return anchored(relPath);
  if (ts.isIdentifier(node)) {
    if (node.text === '__dirname') return anchored(directoryOf(relPath));
    if (node.text === '__filename') return anchored(relPath);
    const found = lookup(node.text, node);
    return found && !ts.isParameter(found) ? evaluate(found, relPath, depth + 1) : null;
  }
  if (ts.isCallExpression(node)) return evaluateCall(node, relPath, depth);
  if (ts.isNewExpression(node)) return evaluateUrl(node, relPath);
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const left = evaluate(node.left, relPath, depth + 1);
    const right = evaluate(node.right, relPath, depth + 1);
    return left && right ? append(left, right, '') : null;
  }
  if (ts.isTemplateExpression(node)) {
    let value: StaticValue | null = node.head.text ? { anchored: false, text: node.head.text } : null;
    for (const span of node.templateSpans) {
      const part = evaluate(span.expression, relPath, depth + 1);
      if (!part) return null;
      value = value ? append(value, part, '') : part;
      if (value && span.literal.text) value = append(value, { anchored: false, text: span.literal.text }, '');
      if (!value) return null;
    }
    return value;
  }
  return null;
}

/** What the binding of `id` takes its value from: an initializer or the iterated expression. */
function sourceOf(id: ts.Identifier): ts.Node | null {
  const declares = (list: ts.VariableDeclarationList): ts.VariableDeclaration | undefined =>
    list.declarations.find((d) => bindsName(d.name, id.text));
  for (let scope: ts.Node | undefined = id.parent; scope; scope = scope.parent) {
    // A callback parameter gets its values from the call: `list.forEach((x) => …)`.
    if (ts.isFunctionLike(scope) && scope.parameters.some((p) => bindsName(p.name, id.text))) {
      return ts.isCallExpression(scope.parent) ? scope.parent : null;
    }
    if (ts.isForOfStatement(scope) || ts.isForInStatement(scope)) {
      const loop = scope.initializer;
      if (ts.isVariableDeclarationList(loop) && declares(loop)) return scope.expression;
    }
    if (!ts.isBlock(scope) && !ts.isSourceFile(scope)) continue;
    for (const statement of scope.statements) {
      const decl = ts.isVariableStatement(statement) ? declares(statement.declarationList) : undefined;
      if (decl) return decl.initializer ?? null;
    }
  }
  return null;
}

function bindsName(binding: ts.BindingName, name: string): boolean {
  if (ts.isIdentifier(binding)) return binding.text === name;
  return binding.elements.some((e) => ts.isBindingElement(e) && bindsName(e.name, name));
}

/** True when the value of `node` is computed from the result of the `listing` call. */
function comesFrom(node: ts.Node, listing: ts.CallExpression, seen = new Set<ts.Node>()): boolean {
  if (node === listing) return true;
  if (seen.has(node)) return false;
  seen.add(node);
  // A callback's source is the whole call; only its receiver and non-function arguments feed it.
  if (ts.isFunctionLike(node)) return false;
  if (ts.isPropertyAccessExpression(node)) return comesFrom(node.expression, listing, seen);
  if (ts.isIdentifier(node)) {
    const source = sourceOf(node);
    return source !== null && comesFrom(source, listing, seen);
  }
  return ts.forEachChild(node, (child) => comesFrom(child, listing, seen) || undefined) ?? false;
}

/** `require(x)` or `import(x)` whose target is only known at run time. */
function isRuntimeLoad(node: ts.CallExpression, relPath: string): boolean {
  const isImport = node.expression.kind === ts.SyntaxKind.ImportKeyword;
  const isRequire = ts.isIdentifier(node.expression) && node.expression.text === 'require';
  const arg = node.arguments[0];
  if ((!isImport && !isRequire) || !arg || ts.isStringLiteralLike(arg)) return false;
  return !evaluate(arg, relPath)?.anchored;
}

function asksForRecursion(call: ts.CallExpression): boolean {
  const options = call.arguments[1];
  if (!options || !ts.isObjectLiteralExpression(options)) return false;
  return options.properties.some(
    (p) => ts.isPropertyAssignment(p) && p.name.getText() === 'recursive' && p.initializer.kind === ts.SyntaxKind.TrueKeyword,
  );
}

function functionName(fn: ts.SignatureDeclaration): string | null {
  if (fn.name && ts.isIdentifier(fn.name)) return fn.name.text;
  return ts.isVariableDeclaration(fn.parent) && ts.isIdentifier(fn.parent.name) ? fn.parent.name.text : null;
}

function isInside(node: ts.Node, ancestor: ts.Node): boolean {
  for (let current: ts.Node | undefined = node; current; current = current.parent) {
    if (current === ancestor) return true;
  }
  return false;
}

/**
 * The folders one `readdir` call enumerates. A folder passed in as a parameter,
 * as in `function load(dir) { readdirSync(dir) … load(sub) }`, is resolved
 * from the calls to that function in the same file.
 */
function enumeratedDirs(call: ts.CallExpression, calls: ts.CallExpression[], relPath: string): LoadedDir[] {
  const arg = call.arguments[0];
  if (!arg) return [];
  const recursive = asksForRecursion(call);
  const direct = evaluate(arg, relPath);
  if (direct) return direct.anchored ? [{ dir: direct.text, recursive }] : [];

  const param = ts.isIdentifier(arg) ? lookup(arg.text, arg) : null;
  if (!param || !ts.isParameter(param)) return [];
  const fn = param.parent;
  const name = functionName(fn);
  if (!name) return [];
  const index = fn.parameters.indexOf(param);
  const sites = calls.filter((c) => ts.isIdentifier(c.expression) && c.expression.text === name);
  const callsItself = sites.some((c) => isInside(c, fn));
  const dirs: LoadedDir[] = [];
  for (const site of sites) {
    const passed = site.arguments[index];
    const value = passed ? evaluate(passed, relPath) : null;
    if (value?.anchored) dirs.push({ dir: value.text, recursive: recursive || callsItself });
  }
  return dirs;
}

function loadedDirsOf(file: FileEntry): LoadedDir[] {
  if (!file.content.includes('readdir')) return [];
  const sourceFile = file.sourceFile ?? createSourceFileForEntry(file);
  if (!sourceFile) return [];
  const calls: ts.CallExpression[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) calls.push(node);
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  const loads = calls.filter((call) => isRuntimeLoad(call, file.relPath));
  if (loads.length === 0) return [];
  return calls
    .filter((call) => READDIR_NAMES.has(calleeName(call)))
    .filter((call) => loads.some((load) => comesFrom(load.arguments[0]!, call)))
    .flatMap((call) => enumeratedDirs(call, calls, file.relPath));
}

function isLoadedBy(relPath: string, { dir, recursive }: LoadedDir): boolean {
  const parent = directoryOf(relPath);
  if (parent === dir) return true;
  return recursive && (dir === '' || parent.startsWith(`${dir}/`));
}

/**
 * Scanned code files reachable through a folder loader: a `readdir` whose result
 * feeds the computed path of a `require`/`import()` in the same file,
 * e.g. Sequelize's `models/index.js`. Which of the folder's files it filters out
 * is not modelled, so all of them count as used.
 */
export function folderLoadedFiles(files: FileEntry[]): Set<string> {
  const loaded = new Set<string>();
  for (const loader of files) {
    for (const target of loadedDirsOf(loader)) {
      for (const { relPath } of files) {
        if (relPath !== loader.relPath && CODE_EXT_RE.test(relPath) && isLoadedBy(relPath, target)) loaded.add(relPath);
      }
    }
  }
  return loaded;
}
