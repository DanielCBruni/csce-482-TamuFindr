import { UserRole } from '@/generated/prisma/enums';
import { getCurrentUser } from '@/lib/auth/current-user';
import { readItemImage } from '@/lib/item-image-storage';
import { openLostReportsFor, visibleFoundMatches } from '@/lib/potential-matches';
import { prisma } from '@/lib/prisma';

export const runtime = 'nodejs';

const privateHeaders = { 'Cache-Control': 'private, no-store' };

function notFound() {
  return new Response(null, { status: 404, headers: privateHeaders });
}

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) return notFound();

  const { id } = await params;
  const image = await prisma.itemImage.findUnique({
    where: { id },
    select: { imageKey: true, itemId: true, item: { select: { userId: true, type: true } } },
  });
  if (!image) return notFound();

  if (user.role !== UserRole.ADMIN) {
    if (image.item.type === 'LOST') {
      if (image.item.userId !== user.id) return notFound();
    } else {
      const reports = await prisma.item.findMany({
        where: {
          ...openLostReportsFor(user.id),
          lostMatches: {
            some: { ...visibleFoundMatches.where, potentialMatchId: image.itemId },
          },
        },
        select: {
          // Rank all visible candidates before checking for this found item.
          lostMatches: { ...visibleFoundMatches, select: { potentialMatchId: true } },
        },
      });
      const canSeeMatch = reports.some((report) =>
        report.lostMatches.some((match) => match.potentialMatchId === image.itemId),
      );
      if (!canSeeMatch) return notFound();
    }
  }

  const bytes = await readItemImage(image.imageKey);
  if (!bytes) return notFound();

  return new Response(new Uint8Array(bytes), {
    headers: {
      ...privateHeaders,
      'Content-Type': 'image/webp',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}
