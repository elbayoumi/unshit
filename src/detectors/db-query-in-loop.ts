import ts from 'typescript';
import type { Detector, DetectorContext, Finding, Span } from '../contracts.js';

type Orm = 'prisma' | 'typeorm' | 'drizzle';
type QueryKind = 'read' | 'write' | 'raw';

interface QueryDescriptor {
  orm: Orm;
  kind: QueryKind;
  target: string;
}

const PRISMA_MODEL_METHODS = new Set([
  'findUnique',
  'findUniqueOrThrow',
  'findFirst',
  'findFirstOrThrow',
  'findMany',
  'create',
  'createMany',
  'createManyAndReturn',
  'update',
  'updateMany',
  'updateManyAndReturn',
  'upsert',
  'delete',
  'deleteMany',
  'count',
  'aggregate',
  'groupBy',
]);

const PRISMA_WRITE_METHODS = new Set([
  'create',
  'createMany',
  'createManyAndReturn',
  'update',
  'updateMany',
  'updateManyAndReturn',
  'upsert',
  'delete',
  'deleteMany',
]);

const TYPEORM_METHODS = new Set([
  'find',
  'findBy',
  'findOne',
  'findOneBy',
  'findOneOrFail',
  'findOneByOrFail',
  'findAndCount',
  'findAndCountBy',
  'save',
  'insert',
  'update',
  'upsert',
  'delete',
  'softDelete',
  'remove',
  'query',
  'createQueryBuilder',
]);

const TYPEORM_WRITE_METHODS = new Set([
  'save',
  'insert',
  'update',
  'upsert',
  'delete',
  'softDelete',
  'remove',
]);

const TYPEORM_RECEIVER_RE = /(^|\.)(repo|repository|manager|dataSource|connection|getRepository)$/i;
const DRIZZLE_ROOT_RE = /(^|\.)(db|drizzle|.*db.*)$/i;
const DRIZZLE_ACTIONS = new Set(['select', 'insert', 'update', 'delete', 'execute']);

function spanOf(sf: ts.SourceFile, node: ts.Node): Span {
  const start = sf.getLineAndCharacterOfPosition(node.getStart(sf));
  const end = sf.getLineAndCharacterOfPosition(node.getEnd());
  return {
    line: start.line + 1,
    column: start.character + 1,
    endLine: end.line + 1,
    endColumn: end.character + 1,
    startOffset: node.getStart(sf),
    endOffset: node.getEnd(),
  };
}

function snippet(sf: ts.SourceFile, node: ts.Node): string {
  return node.getText(sf).replace(/\s+/g, ' ').slice(0, 120);
}

function isTestFile(relPath: string): boolean {
  return /\.(test|spec)\.|__tests__|\/tests?\//i.test(relPath);
}

function isLoopNode(node: ts.Node): node is ts.IterationStatement {
  return (
    ts.isForOfStatement(node)
    || ts.isForInStatement(node)
    || ts.isForStatement(node)
    || ts.isDoStatement(node)
    || ts.isWhileStatement(node)
  );
}

function isUnboundedPaginationLoop(node: ts.IterationStatement): boolean {
  if (ts.isWhileStatement(node)) {
    return node.expression.kind === ts.SyntaxKind.TrueKeyword;
  }
  if (ts.isForStatement(node)) {
    return !node.condition && !node.initializer && !node.incrementor;
  }
  return false;
}

function isArrayCallbackLoop(node: ts.Node): node is ts.FunctionLikeDeclaration {
  if (!ts.isFunctionLike(node) || !node.parent) return false;
  const parent = node.parent;
  if (!ts.isCallExpression(parent)) return false;
  if (!parent.arguments.some((arg) => arg === node)) return false;
  const callee = parent.expression;
  if (!ts.isPropertyAccessExpression(callee)) return false;
  return ['map', 'forEach', 'flatMap', 'filter', 'reduce'].includes(callee.name.text);
}

function containsEarlyReturn(loopNode: ts.IterationStatement): boolean {
  let found = false;
  const visit = (node: ts.Node): void => {
    if (found) return;
    if (ts.isReturnStatement(node)) {
      found = true;
      return;
    }
    if (
      ts.isFunctionLike(node)
      || ts.isClassLike(node)
    ) {
      return;
    }
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(loopNode.statement, visit);
  return found;
}

interface LoopContext {
  loopNode: ts.IterationStatement | ts.FunctionLikeDeclaration;
  earlyReturn: boolean;
}

function findLoopContext(node: ts.Node): LoopContext | null {
  let current: ts.Node | undefined = node.parent;
  while (current) {
    if (isLoopNode(current)) {
      if (isUnboundedPaginationLoop(current)) return null;
      return { loopNode: current, earlyReturn: containsEarlyReturn(current) };
    }
    if (isArrayCallbackLoop(current)) {
      return { loopNode: current, earlyReturn: false };
    }
    if (ts.isFunctionLike(current) || ts.isClassLike(current)) {
      return null;
    }
    current = current.parent;
  }
  return null;
}

function receiverText(expr: ts.Expression, sf: ts.SourceFile): string {
  if (ts.isPropertyAccessExpression(expr)) return expr.expression.getText(sf);
  if (ts.isElementAccessExpression(expr)) return expr.expression.getText(sf);
  return expr.getText(sf);
}

function isTypeOrmReceiver(expr: ts.Expression, sf: ts.SourceFile): boolean {
  const text = receiverText(expr, sf);
  if (TYPEORM_RECEIVER_RE.test(text)) return true;
  // getRepository(...).method(...)
  if (ts.isCallExpression(expr)) {
    const callee = expr.expression;
    if (ts.isIdentifier(callee) && callee.text === 'getRepository') return true;
    if (ts.isPropertyAccessExpression(callee) && callee.name.text === 'getRepository') return true;
  }
  if (ts.isPropertyAccessExpression(expr) && ts.isCallExpression(expr.expression)) {
    const callee = expr.expression.expression;
    if (ts.isIdentifier(callee) && callee.text === 'getRepository') return true;
    if (ts.isPropertyAccessExpression(callee) && callee.name.text === 'getRepository') return true;
  }
  return false;
}

function isDrizzleRoot(expr: ts.Expression, sf: ts.SourceFile): boolean {
  if (ts.isIdentifier(expr)) return DRIZZLE_ROOT_RE.test(expr.text);
  if (ts.isPropertyAccessExpression(expr)) return DRIZZLE_ROOT_RE.test(expr.getText(sf));
  if (ts.isCallExpression(expr)) return isDrizzleRoot(expr.expression, sf);
  return DRIZZLE_ROOT_RE.test(expr.getText(sf));
}

function normalizeQuery(node: ts.Node, sf: ts.SourceFile): QueryDescriptor | null {
  if (ts.isCallExpression(node)) {
    const callee = node.expression;

    if (ts.isPropertyAccessExpression(callee)) {
      const method = callee.name.text;
      const recv = callee.expression;

      // Prisma: <receiver>.<model>.<method>(...)
      if (ts.isPropertyAccessExpression(recv) && PRISMA_MODEL_METHODS.has(method)) {
        return {
          orm: 'prisma',
          kind: PRISMA_WRITE_METHODS.has(method) ? 'write' : 'read',
          target: recv.name.text,
        };
      }

      // Prisma raw: prisma.$queryRaw(...)
      if (method === '$queryRaw' || method === '$executeRaw') {
        return { orm: 'prisma', kind: 'raw', target: method };
      }

      // TypeORM: repo.find(...), manager.save(...), getRepository(...).find(...)
      if (TYPEORM_METHODS.has(method) && isTypeOrmReceiver(recv, sf)) {
        return {
          orm: 'typeorm',
          kind: TYPEORM_WRITE_METHODS.has(method) ? 'write' : 'read',
          target: method,
        };
      }

      // Drizzle: db.select/insert/update/delete/execute(...)
      if (DRIZZLE_ACTIONS.has(method) && isDrizzleRoot(recv, sf)) {
        return {
          orm: 'drizzle',
          kind: method === 'select' || method === 'execute' ? 'read' : 'write',
          target: method,
        };
      }

      // Drizzle: db.query.<table>.findFirst/findMany(...)
      if ((method === 'findFirst' || method === 'findMany') && ts.isPropertyAccessExpression(recv)) {
        const tableAccess = recv;
        const queryAccess = tableAccess.expression;
        if (
          ts.isPropertyAccessExpression(queryAccess)
          && queryAccess.name.text === 'query'
          && isDrizzleRoot(queryAccess.expression, sf)
        ) {
          return { orm: 'drizzle', kind: 'read', target: `query.${tableAccess.name.text}.${method}` };
        }
      }
    }
  }

  if (ts.isTaggedTemplateExpression(node)) {
    const tag = node.tag;
    if (ts.isPropertyAccessExpression(tag)) {
      const method = tag.name.text;
      if (method === '$queryRaw' || method === '$executeRaw' || method === '$queryRawUnsafe' || method === '$executeRawUnsafe') {
        return { orm: 'prisma', kind: 'raw', target: method };
      }
    }
  }

  return null;
}

const ORM_MODULE_RE = /^(?:@prisma\/|\.prisma\/|typeorm$|drizzle-orm(?:\/|$)|@mikro-orm\/|sequelize$|kysely$|knex$)/;
const ORM_REFERENCE_RE = /\bPrismaClient\b|\bPrismaService\b|\bDataSource\b|\bEntityManager\b|\bdrizzle\s*\(/;
const CLIENT_NAME_RE = /^(?:this\.)?(?:prisma|_prisma|db|_db|database|tx|trx|transaction|client|orm|manager|dataSource|conn|connection)$|prisma|database/i;

/** True when the file imports an ORM package or names an ORM client type. */
function fileUsesOrm(sf: ts.SourceFile): boolean {
  for (const stmt of sf.statements) {
    if (ts.isImportDeclaration(stmt) && ts.isStringLiteral(stmt.moduleSpecifier)
      && ORM_MODULE_RE.test(stmt.moduleSpecifier.text)) return true;
  }
  return ORM_REFERENCE_RE.test(sf.text) || /require\(\s*['"](?:@prisma\/client|typeorm|drizzle-orm)/.test(sf.text);
}

/** Leftmost text of a receiver chain: `this.prisma.user` -> `this.prisma`, `cache.items` -> `cache`. */
function clientRoot(expr: ts.Expression, sf: ts.SourceFile): string {
  const parts: string[] = [];
  let cur: ts.Expression = expr;
  for (;;) {
    if (ts.isPropertyAccessExpression(cur)) {
      parts.unshift(cur.name.text);
      cur = cur.expression;
    } else if (ts.isCallExpression(cur) || ts.isNonNullExpression(cur) || ts.isParenthesizedExpression(cur)) {
      cur = cur.expression;
    } else break;
  }
  const head = cur.getText(sf);
  return head === 'this' ? `this.${parts[0] ?? ''}` : head;
}

/** Names bound to `new Map/Set/WeakMap/...` anywhere in the file: never a database client. */
function collectionNames(sf: ts.SourceFile): Set<string> {
  const names = new Set<string>();
  const visit = (node: ts.Node): void => {
    if ((ts.isVariableDeclaration(node) || ts.isPropertyDeclaration(node)) && ts.isIdentifier(node.name)) {
      const init = node.initializer;
      const typeText = node.type?.getText(sf) ?? '';
      if ((init && ts.isNewExpression(init) && /^(?:Weak)?(?:Map|Set)$|^Array$/.test(init.expression.getText(sf)))
        || /^(?:Readonly)?(?:Weak)?(?:Map|Set)\b|\[\]$/.test(typeText)) names.add(node.name.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return names;
}

/**
 * How sure we are the call targets a database. Prisma's `<x>.<model>.<method>` shape also matches
 * `cache.items.delete(k)`, so a receiver that is a known collection is rejected, and without an ORM
 * import or client type in the file the receiver name alone gives low confidence.
 */
function clientEvidence(call: ts.CallExpression | ts.TaggedTemplateExpression, desc: QueryDescriptor,
  sf: ts.SourceFile, orm: boolean, collections: Set<string>): 'strong' | 'weak' | 'none' {
  if (desc.kind === 'raw' || desc.orm !== 'prisma') return orm ? 'strong' : 'weak';
  const callee = ts.isCallExpression(call) ? call.expression : undefined;
  if (!callee || !ts.isPropertyAccessExpression(callee)) return 'weak';
  const modelAccess = callee.expression;
  if (!ts.isPropertyAccessExpression(modelAccess)) return 'none';
  const root = clientRoot(modelAccess.expression, sf);
  const rootName = root.replace(/^this\./, '');
  if (collections.has(rootName) || collections.has(modelAccess.name.text)) return 'none';
  if (orm) return 'strong';
  return CLIENT_NAME_RE.test(root) ? 'weak' : 'none';
}

function findingMessage(desc: QueryDescriptor): string {
  return `${desc.orm} ${desc.kind} query (${desc.target}) runs inside a loop; batch outside the loop or use a single bulk/in-query where possible.`;
}

export const dbQueryInLoopDetector: Detector = {
  id: 'db/query-in-loop',
  category: 'performance',
  tier: 'structural',
  severity: 'warn',
  description: 'Flags ORM query calls executed inside loops (N+1 / query-in-loop).',
  detect(ctx: DetectorContext): Finding[] {
    const findings: Finding[] = [];

    for (const file of ctx.files) {
      if (!file.sourceFile || /\.d\.ts$/.test(file.relPath) || isTestFile(file.relPath)) continue;
      const sf = file.sourceFile;
      const orm = fileUsesOrm(sf);
      const collections = collectionNames(sf);

      const visit = (node: ts.Node): void => {
        const desc = normalizeQuery(node, sf);
        if (desc) {
          const loop = findLoopContext(node);
          const evidence = loop ? clientEvidence(node as ts.CallExpression, desc, sf, orm, collections) : 'none';
          if (loop && evidence !== 'none') {
            findings.push({
              ruleId: this.id,
              category: this.category,
              tier: this.tier,
              severity: this.severity,
              fixability: 'manual',
              confidence: evidence === 'weak' ? 0.55 : loop.earlyReturn ? 0.8 : 0.95,
              file: file.relPath,
              span: spanOf(sf, node),
              message: findingMessage(desc),
              evidence: snippet(sf, node),
            });
          }
        }
        ts.forEachChild(node, visit);
      };

      visit(sf);
    }

    return findings;
  },
};
