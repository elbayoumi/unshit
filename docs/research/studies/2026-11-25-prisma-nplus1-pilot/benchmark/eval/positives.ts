// Positive cases: each function contains a Prisma query executed once per loop iteration (N+1).
// Ground truth: every case here MUST be flagged as a query-in-loop / N+1 issue.

import type { PrismaClient } from "@prisma/client";

declare const prisma: PrismaClient;

// P1: await prisma query inside for...of
export async function p1_forOf(userIds: string[]) {
  const users = [];
  for (const id of userIds) {
    const user = await prisma.user.findUnique({ where: { id } });
    if (user) users.push(user);
  }
  return users;
}

// P2: await prisma query inside classic C-style for loop
export async function p2_classicFor(userIds: string[]) {
  const posts = [];
  for (let i = 0; i < userIds.length; i++) {
    const p = await prisma.post.findMany({ where: { authorId: userIds[i] } });
    posts.push(...p);
  }
  return posts;
}

// P3: await prisma query inside for...in loop
export async function p3_forIn(record: Record<string, string>) {
  const out = [];
  for (const key in record) {
    out.push(await prisma.order.findFirst({ where: { code: record[key] } }));
  }
  return out;
}

// P4: Promise.all(items.map(async item => prisma...)) — parallel N+1 (still N queries!)
export async function p4_promiseAllMap(userIds: string[]) {
  return Promise.all(
    userIds.map((id) => prisma.user.findUnique({ where: { id } })),
  );
}

// P5: array.forEach(async item => prisma...)
export async function p5_forEach(userIds: string[]) {
  const results: unknown[] = [];
  userIds.forEach(async (id) => {
    results.push(await prisma.profile.findUnique({ where: { userId: id } }));
  });
  return results;
}

// P6: write/mutation (update/create/delete) inside for...of loop
export async function p6_writeInLoop(updates: Array<{ id: string; active: boolean }>) {
  for (const item of updates) {
    await prisma.user.update({
      where: { id: item.id },
      data: { active: item.active },
    });
  }
}

// P7: aliased / injected PrismaClient (this.prisma or db) inside for...of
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

// P8: while loop with Prisma query per iteration
export async function p8_whileLoop(queue: string[]) {
  const res = [];
  while (queue.length > 0) {
    const id = queue.shift()!;
    res.push(await prisma.task.findUnique({ where: { id } }));
  }
  return res;
}
