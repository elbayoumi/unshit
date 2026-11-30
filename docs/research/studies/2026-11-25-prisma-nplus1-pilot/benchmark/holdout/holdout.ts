// Holdout split: not used for any tuning; evaluated once per tool.

import type { PrismaClient } from "@prisma/client";

declare const prisma: PrismaClient;

// H1 (Positive): Prisma $queryRaw inside for...of
export async function h1_rawQueryInLoop(ids: string[]) {
  const out = [];
  for (const id of ids) {
    out.push(await prisma.$queryRaw`SELECT * FROM users WHERE id = ${id}`);
  }
  return out;
}

// H2 (Positive): Prisma upsert inside for...of
export async function h2_upsertInLoop(items: Array<{ id: string; name: string }>) {
  for (const item of items) {
    await prisma.tag.upsert({
      where: { id: item.id },
      update: { name: item.name },
      create: { id: item.id, name: item.name },
    });
  }
}

// H3 (Hard Negative): Prisma $transaction wrapping batch operations (fixed array, no loop)
export async function h3_transactionNoLoop(id: string) {
  return prisma.$transaction([
    prisma.user.update({ where: { id }, data: { active: false } }),
    prisma.session.deleteMany({ where: { userId: id } }),
  ]);
}

// H4 (Hard Negative): Map.prototype.get inside loop (no DB)
export function h4_mapGetInLoop(ids: string[], cache: Map<string, string>) {
  const out = [];
  for (const id of ids) {
    const val = cache.get(id);
    if (val) out.push(val);
  }
  return out;
}
