import 'server-only';

import type { Prisma } from '@/generated/prisma/client';

export function openLostReportsFor(userId: string): Prisma.ItemWhereInput {
  return { userId, type: 'LOST', status: 'OPEN', softDeletedAt: null };
}

export const visibleFoundMatches = {
  where: {
    status: 'PENDING',
    score: { gte: 0.4 },
    potentialMatch: { type: 'FOUND', status: 'OPEN', softDeletedAt: null },
  },
  orderBy: [{ score: 'desc' }, { potentialMatchId: 'asc' }],
  take: 5,
} satisfies Prisma.Item$lostMatchesArgs;
