// Hard negative cases: code that looks superficially similar (loops, .find, prisma, Promise.all)
// but does NOT execute a DB query per loop iteration.
// Ground truth: NONE of these should be flagged as N+1.

import type { PrismaClient } from "@prisma/client";

declare const prisma: PrismaClient;

// N1: Batch query with `in` outside loop, then in-memory loop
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

// N2: Array.prototype.find / filter inside a loop (no DB call!)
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

// N3: Promise.all with a fixed small set of independent queries (not inside a loop)
export async function n3_fixedPromiseAll(userId: string) {
  const [user, posts, profile] = await Promise.all([
    prisma.user.findUnique({ where: { id: userId } }),
    prisma.post.findMany({ where: { authorId: userId } }),
    prisma.profile.findUnique({ where: { userId } }),
  ]);
  return { user, posts, profile };
}

// N4: Building data in a loop, then single createMany outside loop
export async function n4_createManyAfterLoop(names: string[]) {
  const rows = [];
  for (const name of names) {
    rows.push({ name });
  }
  return prisma.tag.createMany({ data: rows });
}

// N5: Single prisma query using `include` (relation loading, no loop)
export async function n5_includeRelation() {
  return prisma.user.findMany({
    include: { posts: true },
  });
}

// N6: Commented-out prisma call inside a loop
export function n6_commentedOut(ids: string[]) {
  const out: string[] = [];
  for (const id of ids) {
    // await prisma.user.findUnique({ where: { id } });
    out.push(id);
  }
  return out;
}
