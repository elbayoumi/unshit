// Ambiguous cases: edge cases where static analysis may reasonably warn or abstain.
// Recorded separately so they do not distort strict TP/FP/FN counts.

import type { PrismaClient } from "@prisma/client";

declare const prisma: PrismaClient;

// A1: Early return inside loop (at most 1 query if first matches, up to N if none match)
export async function a1_earlyReturn(emails: string[]) {
  for (const email of emails) {
    const user = await prisma.user.findUnique({ where: { email } });
    if (user) return user;
  }
  return null;
}

// A2: Pagination cursor loop (while hasMore) — sequential by design, not N+1 over items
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

// A3: Cross-function call inside loop (query lives in helper function)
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
