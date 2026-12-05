import path from 'node:path';
import ts from 'typescript';
import type { Detector, DetectorContext, FileEntry, Finding, Span } from '../contracts.js';
import { createSourceFileForEntry } from '../walker.js';

const RULE = 'express/router-parent-param';
const SCRIPT = /^\.(?:[cm]?[jt]s|[jt]sx)$/;
const ROUTE_METHODS = new Set(['get', 'post', 'put', 'patch', 'delete', 'all', 'head', 'options']);

type Scope = ts.SourceFile | ts.Block;
type Binding = { value?: ts.Expression; fn?: ts.FunctionDeclaration; imported?: { module: string; name: string } };

function staticString(expr: ts.Expression | undefined): string | undefined {
  return expr && (ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr)) ? expr.text : undefined;
}

function requireModule(expr: ts.Expression | undefined): string | undefined {
  return expr && ts.isCallExpression(expr) && ts.isIdentifier(expr.expression)
    && expr.expression.text === 'require' && expr.arguments.length === 1
    ? staticString(expr.arguments[0])
    : undefined;
}

function constDeclaration(declaration: ts.VariableDeclaration): boolean {
  return ts.isVariableDeclarationList(declaration.parent) &&
    (declaration.parent.flags & ts.NodeFlags.Const) !== 0;
}

class ModuleIndex {
  readonly scopes = new Map<Scope, Map<string, Binding>>();
  readonly calls: ts.CallExpression[] = [];

  constructor(readonly file: FileEntry, readonly source: ts.SourceFile) {
    this.walk(source, source);
  }

  private walk(node: ts.Node, scope: Scope): void {
    if (ts.isBlock(node)) scope = node;
    let vars = this.scopes.get(scope);
    if (!vars) this.scopes.set(scope, vars = new Map());
    if (ts.isFunctionDeclaration(node) && node.name) {
      vars.set(node.name.text, { fn: node });
    }
    // Only configuration-time registrations in module and feature-flag blocks.
    if (ts.isFunctionLike(node) || ts.isClassLike(node)) return;
    if (ts.isVariableDeclaration(node)) {
      const init = constDeclaration(node) ? node.initializer : undefined;
      if (ts.isIdentifier(node.name)) {
        vars.set(node.name.text, { value: init });
      } else if (ts.isObjectBindingPattern(node.name)) {
        const module = requireModule(init);
        for (const item of node.name.elements) {
          if (!ts.isIdentifier(item.name)) continue;
          const key = item.propertyName ?? item.name;
          const name = ts.isIdentifier(key) || ts.isStringLiteral(key) ? key.text : undefined;
          const imported = module && name && !item.initializer && !item.dotDotDotToken
            ? { module, name }
            : undefined;
          vars.set(item.name.text, { imported });
        }
      }
    } else if (ts.isImportDeclaration(node)) {
      const module = staticString(node.moduleSpecifier);
      const clause = node.importClause;
      if (module && clause && !clause.isTypeOnly) {
        if (clause.name) vars.set(clause.name.text, { imported: { module, name: 'default' } });
        if (clause.namedBindings && ts.isNamespaceImport(clause.namedBindings)) {
          vars.set(clause.namedBindings.name.text, { imported: { module, name: '*' } });
        } else if (clause.namedBindings && ts.isNamedImports(clause.namedBindings)) {
          for (const item of clause.namedBindings.elements) {
            if (!item.isTypeOnly) vars.set(item.name.text, { imported: { module, name: (item.propertyName ?? item.name).text } });
          }
        }
      }
    } else if (ts.isCallExpression(node) && ts.isExpressionStatement(node.parent)) {
      this.calls.push(node);
    }
    ts.forEachChild(node, (child) => this.walk(child, scope));
  }

  binding(name: string, location: ts.Node): Binding | undefined {
    for (let node: ts.Node | undefined = location; node; node = node.parent) {
      if (ts.isSourceFile(node) || ts.isBlock(node)) {
        const binding = this.scopes.get(node)?.get(name);
        if (binding) return binding;
      }
    }
    return undefined;
  }

  isExpressNamespace(expr: ts.Expression): boolean {
    if (!ts.isIdentifier(expr)) return false;
    const b = this.binding(expr.text, expr);
    return requireModule(b?.value) === 'express'
      || (b?.imported?.module === 'express' && ['*', 'default'].includes(b.imported.name));
  }

  router(binding: Binding | undefined): { call: ts.CallExpression; missingMergeParams: boolean } | undefined {
    const call = binding?.value;
    if (!call || !ts.isCallExpression(call)) return undefined;
    const callee = call.expression;
    if (ts.isPropertyAccessExpression(callee)) {
      if (callee.name.text !== 'Router' || !this.isExpressNamespace(callee.expression)) return;
    } else if (ts.isIdentifier(callee)) {
      const factory = this.binding(callee.text, callee)?.imported;
      if (factory?.module !== 'express' || factory.name !== 'Router') return;
    } else return;
    if (!call.arguments.length) return { call, missingMergeParams: true };
    const options = call.arguments[0];
    if (!options || !ts.isObjectLiteralExpression(options) || call.arguments.length !== 1) return;
    // Unknown keys, spread, shorthand and non-literal mergeParams remain undetermined.
    if (!options.properties.every((prop) => ts.isPropertyAssignment(prop)
      && (ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name)))) return;
    const merge = options.properties.filter((prop): prop is ts.PropertyAssignment =>
      ts.isPropertyAssignment(prop) && (ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name))
      && prop.name.text === 'mergeParams');
    if (merge.length > 1 || (merge[0] && ![ts.SyntaxKind.TrueKeyword, ts.SyntaxKind.FalseKeyword]
      .includes(merge[0].initializer.kind))) return;
    return { call, missingMergeParams: merge[0]?.initializer.kind !== ts.SyntaxKind.TrueKeyword };
  }

  isParent(expressBinding: Binding): boolean {
    return !!this.router(expressBinding) || (!!expressBinding.value && ts.isCallExpression(expressBinding.value)
      && this.isExpressNamespace(expressBinding.value.expression));
  }

  exportedHandler(name: string): ts.FunctionLikeDeclaration | undefined {
    const declarations = this.scopes.get(this.source);
    const local = (node: ts.Expression): ts.FunctionLikeDeclaration | undefined => {
      if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) return node;
      if (ts.isIdentifier(node)) return functionOf(declarations?.get(node.text));
      return undefined;
    };
    const candidates: ts.FunctionLikeDeclaration[] = [];
    for (const st of this.source.statements) {
      if (ts.isFunctionDeclaration(st) || ts.isVariableStatement(st)) {
        const modifiers = ts.canHaveModifiers(st) ? ts.getModifiers(st) : undefined;
        if (!modifiers?.some((mod) => mod.kind === ts.SyntaxKind.ExportKeyword)) continue;
        if (ts.isFunctionDeclaration(st)) {
          const isDefault = modifiers.some((mod) => mod.kind === ts.SyntaxKind.DefaultKeyword);
          if (name === (isDefault ? 'default' : st.name?.text) && st.body) candidates.push(st);
        } else {
          for (const d of st.declarationList.declarations) {
            if (!ts.isIdentifier(d.name) || d.name.text !== name) continue;
            const f = functionOf(declarations?.get(name));
            if (f) candidates.push(f);
          }
        }
      } else if (ts.isExportAssignment(st) && name === 'default') {
        const f = local(st.expression);
        if (f) candidates.push(f);
      } else if (ts.isExpressionStatement(st) && ts.isBinaryExpression(st.expression)
        && st.expression.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
        const { left, right } = st.expression;
        if (left.getText(this.source) === 'module.exports' && ts.isObjectLiteralExpression(right)) {
          // A spread/reassignment can override a previously observed export.
          if (right.properties.some((prop) => ts.isSpreadAssignment(prop) || prop.name && ts.isComputedPropertyName(prop.name))) return;
          for (const prop of right.properties) {
            if (prop.name?.getText(this.source).replace(/^['"]|['"]$/g, '') !== name) continue;
            const f = ts.isShorthandPropertyAssignment(prop) ? local(prop.name)
              : ts.isPropertyAssignment(prop) ? local(prop.initializer) : undefined;
            if (f) candidates.push(f);
          }
        } else if (left.getText(this.source) === 'module.exports.' + name || left.getText(this.source) === 'exports.' + name) {
          const f = local(right);
          if (f) candidates.push(f);
        }
      }
    }
    return candidates.length === 1 ? candidates[0] : undefined;
  }
}

function functionOf(binding: Binding | undefined): ts.FunctionLikeDeclaration | undefined {
  if (binding?.fn?.body) return binding.fn;
  const val = binding?.value;
  return val && (ts.isArrowFunction(val) || ts.isFunctionExpression(val)) ? val : undefined;
}

function routeParams(route: string): Set<string> | undefined {
  if (!route.startsWith('/')) return;
  const names = new Set<string>();
  for (const segment of route.split('/')) {
    if (/^:[A-Za-z_]\w*$/.test(segment)) names.add(segment.slice(1));
    else if (!/^[\w.~%-]*$/.test(segment)) return;
  }
  return names;
}

function requestParamsRead(handler: ts.FunctionLikeDeclaration): Set<string> {
  const keys = new Set<string>();
  const req = handler.parameters[0]?.name;
  if (!req || !ts.isIdentifier(req) || !handler.body) return keys;
  const reqName = req.text;
  let shadowed = false;
  let mutated = false;
  const isParams = (expr: ts.Expression | undefined) => expr && ts.isPropertyAccessExpression(expr)
    && expr.name.text === 'params' && ts.isIdentifier(expr.expression) && expr.expression.text === reqName;
  function walk(node: ts.Node): void {
    if (ts.isFunctionLike(node)) return;
    if (ts.isVariableDeclaration(node) && node.name.getText() === reqName) shadowed = true;
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
      const lhs = node.left;
      if (isParams(lhs) || ((ts.isPropertyAccessExpression(lhs) || ts.isElementAccessExpression(lhs))
        && isParams(lhs.expression))) mutated = true;
    }
    if (ts.isPropertyAccessExpression(node) && isParams(node.expression)) keys.add(node.name.text);
    if (ts.isElementAccessExpression(node) && isParams(node.expression)) {
      const name = staticString(node.argumentExpression);
      if (name) keys.add(name);
    }
    if (ts.isVariableDeclaration(node) && ts.isObjectBindingPattern(node.name) && isParams(node.initializer)) {
      for (const item of node.name.elements) {
        if (item.dotDotDotToken) continue;
        const key = item.propertyName ?? item.name;
        if (ts.isIdentifier(key) || ts.isStringLiteral(key)) keys.add(key.text);
      }
    }
    ts.forEachChild(node, walk);
  }
  walk(handler.body);
  return shadowed || mutated ? new Set() : keys;
}

function span(source: ts.SourceFile, node: ts.Node): Span {
  const begin = node.getStart(source);
  const location = source.getLineAndCharacterOfPosition(begin);
  return { line: location.line + 1, column: location.character + 1, startOffset: begin, endOffset: node.getEnd() };
}

function detect(ctx: DetectorContext): Finding[] {
  const files = new Map(ctx.files.filter((file) => SCRIPT.test(file.ext)).map((f) => [f.relPath, f]));
  const parsed = new Map<string, ModuleIndex | undefined>();
  function moduleFor(file: FileEntry): ModuleIndex | undefined {
    if (!parsed.has(file.relPath)) {
      const source = file.sourceFile ?? createSourceFileForEntry(file);
      parsed.set(file.relPath, source ? new ModuleIndex(file, source) : undefined);
    }
    return parsed.get(file.relPath);
  }
  function resolveHandler(index: ModuleIndex, arg: ts.Expression | undefined): ts.FunctionLikeDeclaration | undefined {
    if (!arg) return;
    if (ts.isArrowFunction(arg) || ts.isFunctionExpression(arg)) return arg;
    if (!ts.isIdentifier(arg)) return;
    const binding = index.binding(arg.text, arg);
    if (!binding?.imported) return functionOf(binding);
    const { module, name } = binding.imported;
    if (!module.startsWith('.')) return;
    const base = path.posix.normalize(path.posix.join(path.posix.dirname(index.file.relPath), module));
    const exact = files.get(base);
    const matches = exact ? [exact]
      : ['.js', '.cjs', '.mjs', '.ts', '.cts', '.mts', '.tsx', '/index.js', '/index.ts']
        .map((suffix) => files.get(base + suffix)).filter((f): f is FileEntry => !!f);
    return matches.length === 1 ? moduleFor(matches[0]!)?.exportedHandler(name) : undefined;
  }

  const findings: Finding[] = [];
  for (const f of files.values()) {
    if (!/['"]express['"]/.test(f.content)) continue;
    const index = moduleFor(f);
    if (!index) continue;
    const bindings = new Map<Binding, Array<{ method: string; call: ts.CallExpression }>>();
    for (const call of index.calls) {
      const callee = call.expression;
      if (!ts.isPropertyAccessExpression(callee) || !ts.isIdentifier(callee.expression)) continue;
      const binding = index.binding(callee.expression.text, call);
      if (!binding) continue;
      const calls = bindings.get(binding) ?? [];
      calls.push({ method: callee.name.text, call });
      bindings.set(binding, calls);
    }
    for (const [parent, calls] of bindings) {
      if (!index.isParent(parent)) continue;
      for (const { method, call: mount } of calls) {
        const [pattern, child] = mount.arguments;
        if (method !== 'use' || mount.arguments.length !== 2 || !pattern || !child || !ts.isIdentifier(child)) continue;
        const mountPath = staticString(pattern);
        const inherited = mountPath && routeParams(mountPath);
        if (!inherited || !inherited.size) continue;
        const childBinding = index.binding(child.text, child);
        if (!childBinding || childBinding === parent || !index.router(childBinding)?.missingMergeParams) continue;
        const routes = bindings.get(childBinding) ?? [];
        // A child middleware or param callback makes ownership harder to prove.
        if (routes.some((route) => route.method === 'use' || route.method === 'param')) continue;
        const used = new Set<string>();
        for (const route of routes) {
          if (!ROUTE_METHODS.has(route.method) || route.call.arguments.length !== 2) continue;
          const [pattern, argument] = route.call.arguments;
          const routePath = staticString(pattern);
          const own = routePath && routeParams(routePath);
          if (!own) continue;
          const handler = resolveHandler(index, argument);
          if (!handler) continue;
          for (const name of requestParamsRead(handler)) {
            if (inherited.has(name) && !own.has(name)) used.add(name);
          }
        }
        if (!used.size) continue;
        const names = [...used].sort().join(', ');
        findings.push({
          ruleId: RULE, category: 'architecture', tier: 'heuristic', severity: 'info',
          fixability: 'manual', confidence: 0.95, file: f.relPath, span: span(index.source, child),
          message: 'Child Express router handlers read parent-mounted parameter(s) ' + names
            + ', but the child Router does not enable mergeParams. Verify route semantics and add a router test.',
          evidence: child.text + ' mounted on ' + mountPath,
        });
      }
    }
  }
  return findings;
}

export const expressRouterParentParamDetector: Detector = {
  id: RULE, category: 'architecture', tier: 'heuristic', severity: 'info', scope: 'project',
  description: 'Reports proven reads of parent route parameters by child Express routers missing mergeParams.',
  detect,
};
