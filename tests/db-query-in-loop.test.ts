import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { DEFAULT_CONFIG } from '../src/config.js';
import { dbQueryInLoopDetector } from '../src/detectors/db-query-in-loop.js';
import { runScan } from '../src/core/scanner.js';

async function withTempProject(files: Record<string, string>, fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'unshit-dbloop-'));
  try {
    for (const [name, content] of Object.entries(files)) {
      await writeFile(join(dir, name), content, 'utf8');
    }
    await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const PRISMA_PREAMBLE = `import type { PrismaClient } from "@prisma/client";\ndeclare const prisma: PrismaClient;\n`;

const POSITIVES = PRISMA_PREAMBLE + `
export async function p1_forOf(userIds: string[]) {
  const users = [];
  for (const id of userIds) {
    const user = await prisma.user.findUnique({ where: { id } });
    if (user) users.push(user);
  }
  return users;
}

export async function p2_classicFor(userIds: string[]) {
  const posts = [];
  for (let i = 0; i < userIds.length; i++) {
    const p = await prisma.post.findMany({ where: { authorId: userIds[i] } });
    posts.push(...p);
  }
  return posts;
}

export async function p3_forIn(record: Record<string, string>) {
  const out = [];
  for (const key in record) {
    out.push(await prisma.order.findFirst({ where: { code: record[key] } }));
  }
  return out;
}

export async function p4_promiseAllMap(userIds: string[]) {
  return Promise.all(
    userIds.map((id) => prisma.user.findUnique({ where: { id } })),
  );
}

export async function p5_forEach(userIds: string[]) {
  const results: unknown[] = [];
  userIds.forEach(async (id) => {
    results.push(await prisma.profile.findUnique({ where: { userId: id } }));
  });
  return results;
}

export async function p6_writeInLoop(updates: Array<{ id: string; active: boolean }>) {
  for (const item of updates) {
    await prisma.user.update({
      where: { id: item.id },
      data: { active: item.active },
    });
  }
}

export class UserService {
  constructor(private readonly db: PrismaClient) {}

  async getAll(ids: string[]) {
    const out = [];
    for (const id of ids) {
      out.push(await this.db.user.findUnique({ where: { id } }));
    }
    return out;
  }
}

export async function p8_whileLoop(queue: string[]) {
  const res = [];
  while (queue.length > 0) {
    const id = queue.shift()!;
    res.push(await prisma.task.findUnique({ where: { id } }));
  }
  return res;
}

export async function h1_rawQueryInLoop(ids: string[]) {
  const out = [];
  for (const id of ids) {
    out.push(await prisma.$queryRaw\`SELECT * FROM users WHERE id = \${id}\`);
  }
  return out;
}

export async function h2_upsertInLoop(items: Array<{ id: string; name: string }>) {
  for (const item of items) {
    await prisma.tag.upsert({
      where: { id: item.id },
      update: { name: item.name },
      create: { id: item.id, name: item.name },
    });
  }
}
`;

const NEGATIVES = PRISMA_PREAMBLE + `
export async function n1_batchedInClause(userIds: string[]) {
  const users = await prisma.user.findMany({
    where: { id: { in: userIds } },
  });
  const byId = new Map<string, (typeof users)[number]>();
  for (const u of users) {
    byId.set(u.id, u);
  }
  return byId;
}

export function n2_arrayFindInLoop(
  ids: string[],
  users: Array<{ id: string; name: string }>,
) {
  const out = [];
  for (const id of ids) {
    const found = users.find((u) => u.id === id);
    if (found) out.push(found);
  }
  return out;
}

export async function n3_fixedPromiseAll(userId: string) {
  const [user, posts, profile] = await Promise.all([
    prisma.user.findUnique({ where: { id: userId } }),
    prisma.post.findMany({ where: { authorId: userId } }),
    prisma.profile.findUnique({ where: { userId } }),
  ]);
  return { user, posts, profile };
}

export async function n4_createManyAfterLoop(names: string[]) {
  const rows = [];
  for (const name of names) {
    rows.push({ name });
  }
  return prisma.tag.createMany({ data: rows });
}

export async function n5_includeRelation() {
  return prisma.user.findMany({
    include: { posts: true },
  });
}

export function n6_commentedOut(ids: string[]) {
  const out: string[] = [];
  for (const id of ids) {
    // await prisma.user.findUnique({ where: { id } });
    out.push(id);
  }
  return out;
}

export async function h3_transactionNoLoop(id: string) {
  return prisma.$transaction([
    prisma.user.update({ where: { id }, data: { active: false } }),
    prisma.session.deleteMany({ where: { userId: id } }),
  ]);
}

export function h4_mapGetInLoop(ids: string[], cache: Map<string, string>) {
  const out = [];
  for (const id of ids) {
    const val = cache.get(id);
    if (val) out.push(val);
  }
  return out;
}
`;

const AMBIGUOUS = PRISMA_PREAMBLE + `
export async function a1_earlyReturn(emails: string[]) {
  for (const email of emails) {
    const user = await prisma.user.findUnique({ where: { email } });
    if (user) return user;
  }
  return null;
}

export async function a2_cursorPagination() {
  let cursor: string | undefined;
  const all = [];
  while (true) {
    const page = await prisma.auditLog.findMany({
      take: 100,
      ...(cursor ? { skip: 1, cursor: { id: cursor } } : {}),
    });
    all.push(...page);
    if (page.length < 100) break;
    cursor = page[page.length - 1]?.id;
  }
  return all;
}

async function fetchOne(id: string) {
  return prisma.user.findUnique({ where: { id } });
}

export async function a3_helperInLoop(ids: string[]) {
  const out = [];
  for (const id of ids) {
    out.push(await fetchOne(id));
  }
  return out;
}
`;

test('db/query-in-loop: all 10 frozen Prisma positives flagged', async () => {
  await withTempProject({ 'positives.ts': POSITIVES }, async (dir) => {
    const scan = await runScan(dir, { ...DEFAULT_CONFIG });
    const hits = scan.findings.filter((f) => f.ruleId === 'db/query-in-loop');
    assert.equal(hits.length, 10, `expected 10, got ${hits.length}`);
  });
});

test('db/query-in-loop: all 8 frozen Prisma hard negatives produce 0 findings', async () => {
  await withTempProject({ 'negatives.ts': NEGATIVES }, async (dir) => {
    const scan = await runScan(dir, { ...DEFAULT_CONFIG });
    const hits = scan.findings.filter((f) => f.ruleId === 'db/query-in-loop');
    assert.equal(hits.length, 0, `expected 0, got ${hits.length}`);
  });
});

test('db/query-in-loop: ambiguous a1 flagged confidence 0.8; a2,a3 abstained', async () => {
  await withTempProject({ 'ambiguous.ts': AMBIGUOUS }, async (dir) => {
    const scan = await runScan(dir, { ...DEFAULT_CONFIG });
    const hits = scan.findings.filter((f) => f.ruleId === 'db/query-in-loop');
    assert.equal(hits.length, 1, `expected 1, got ${hits.length}`);
    assert.equal(hits[0]?.confidence, 0.8);
  });
});

test('db/query-in-loop: TypeORM inside vs outside loop', async () => {
  const content = `
export async function insideFind(ids: string[]) {
  for (const id of ids) {
    await repo.findOne({ where: { id } });
  }
}
export async function outsideFind(id: string) {
  return repo.findOne({ where: { id } });
}
export async function insideSave(items: Array<{ id: string }>) {
  for (const item of items) {
    await repo.save(item);
  }
}
export async function outsideSave(item: { id: string }) {
  return repo.save(item);
}
export async function insideQb(ids: string[]) {
  for (const id of ids) {
    await repo.createQueryBuilder().where('id = :id', { id }).getOne();
  }
}
export async function outsideQb(id: string) {
  return repo.createQueryBuilder().where('id = :id', { id }).getOne();
}
`;
  await withTempProject({ 'typeorm.ts': content }, async (dir) => {
    const scan = await runScan(dir, { ...DEFAULT_CONFIG });
    const hits = scan.findings.filter((f) => f.ruleId === 'db/query-in-loop');
    assert.equal(hits.length, 3, `expected 3, got ${hits.length}`);
  });
});

test('db/query-in-loop: Drizzle inside vs outside loop', async () => {
  const content = `
export async function insideSelect(ids: string[]) {
  for (const id of ids) {
    await db.select().from(users).where(eq(users.id, id));
  }
}
export async function outsideSelect(id: string) {
  return db.select().from(users).where(eq(users.id, id));
}
export async function insideInsert(rows: Array<{ name: string }>) {
  for (const r of rows) {
    await db.insert(users).values(r);
  }
}
export async function outsideInsert(r: { name: string }) {
  return db.insert(users).values(r);
}
export async function insideFindFirst(ids: string[]) {
  for (const id of ids) {
    await db.query.users.findFirst({ where: eq(users.id, id) });
  }
}
export async function outsideFindFirst(id: string) {
  return db.query.users.findFirst({ where: eq(users.id, id) });
}
`;
  await withTempProject({ 'drizzle.ts': content }, async (dir) => {
    const scan = await runScan(dir, { ...DEFAULT_CONFIG });
    const hits = scan.findings.filter((f) => f.ruleId === 'db/query-in-loop');
    assert.equal(hits.length, 3, `expected 3, got ${hits.length}`);
  });
});

test('db/query-in-loop: warning-only invariant', async () => {
  assert.equal(dbQueryInLoopDetector.severity, 'warn');
  assert.equal(dbQueryInLoopDetector.category, 'performance');
  // fix is optional; must be undefined
  assert.equal(dbQueryInLoopDetector.fix, undefined);

  await withTempProject({ 'positives.ts': POSITIVES }, async (dir) => {
    const scan = await runScan(dir, { ...DEFAULT_CONFIG });
    const hits = scan.findings.filter((f) => f.ruleId === 'db/query-in-loop');
    assert.ok(hits.length > 0);
    for (const h of hits) {
      assert.equal(h.severity, 'warn');
      assert.equal(h.fixability, 'manual');
    }
  });
});

test('db/query-in-loop: Map/Set deletes are not database writes', async () => {
  const src = `
const cache = new Map<string, number>();
const seen: Set<string> = new Set();
export function purge(keys: string[]) {
  for (const k of keys) {
    cache.delete(k);
    seen.delete(k);
  }
}
export class Store {
  private items = new Map<string, { id: string }>();
  clear(ids: string[]) {
    for (const id of ids) this.items.delete(id);
  }
}
export function nested(registry: { users: Map<string, number> }, ids: string[]) {
  for (const id of ids) registry.users.delete(id);
}
`;
  await withTempProject({ 'a.ts': src }, async (dir) => {
    const scan = await runScan(dir, DEFAULT_CONFIG);
    assert.deepEqual(scan.findings.filter((f) => f.ruleId === 'db/query-in-loop'), []);
  });
});

test('db/query-in-loop: name-only client without an ORM import is reported at low confidence', async () => {
  const src = `
declare const db: any;
export async function f(ids: string[]) {
  for (const id of ids) await db.user.delete({ where: { id } });
}
export function g(thing: any, ids: string[]) {
  for (const id of ids) thing.user.delete(id);
}
`;
  await withTempProject({ 'a.ts': src }, async (dir) => {
    const scan = await runScan(dir, DEFAULT_CONFIG);
    const hits = scan.findings.filter((f) => f.ruleId === 'db/query-in-loop');
    assert.equal(hits.length, 1);
    assert.ok(hits[0]!.confidence < 0.7);
  });
});

test('db/query-in-loop: a file importing an ORM keeps full confidence', async () => {
  const src = `import { PrismaClient } from '@prisma/client';
const prisma = new PrismaClient();
export async function f(ids: string[]) {
  for (const id of ids) await prisma.user.delete({ where: { id } });
}
`;
  await withTempProject({ 'a.ts': src }, async (dir) => {
    const scan = await runScan(dir, DEFAULT_CONFIG);
    const hits = scan.findings.filter((f) => f.ruleId === 'db/query-in-loop');
    assert.equal(hits.length, 1);
    assert.ok(hits[0]!.confidence >= 0.9);
  });
});
