import type { Metadata } from 'next';
import { prisma } from '@/lib/prisma';
import { requireUser } from '@/lib/auth/guard';
import { itemImageUrl } from '@/lib/item-photo';
import { openLostReportsFor, visibleFoundMatches } from '@/lib/potential-matches';
import PotentialMatchesClientView from './potential-matches-client-view';

export const metadata: Metadata = {
  title: 'Matches | TAMUfindr',
  description:
    'Review algorithm-generated matches between lost and found item reports on TAMUfindr.',
};

export const dynamic = 'force-dynamic';

const formatDate = (date: Date) =>
  date.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'America/Chicago',
  });

export default async function PotentialMatchesPage() {
  const { id: userId } = await requireUser();

  const reports = await prisma.item.findMany({
    where: openLostReportsFor(userId),
    orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
    select: {
      id: true,
      title: true,
      createdAt: true,
      lostMatches: {
        ...visibleFoundMatches,
        select: {
          id: true,
          score: true,
          potentialMatch: {
            select: {
              id: true,
              title: true,
              description: true,
              incidentDate: true,
              createdAt: true,
              locationExtra: true,
              location: { select: { name: true } },
              category: { select: { name: true } },
              images: {
                where: { isPrimary: true },
                orderBy: { id: 'asc' },
                take: 1,
                select: { id: true },
              },
            },
          },
        },
      },
    },
  });
  return (
    <PotentialMatchesClientView
      reports={reports.map((report) => ({
        id: report.id,
        title: report.title,
        reportedDate: formatDate(report.createdAt),
        matches: report.lostMatches.map((match) => ({
          id: match.id,
          score: match.score,
          incidentDate: formatDate(match.potentialMatch.incidentDate),
          item: {
            itemId: match.potentialMatch.id,
            title: match.potentialMatch.title,
            description: match.potentialMatch.description,
            category: 'Found item',
            status: 'open' as const,
            statusLabel: 'Open',
            reportedDate: `Reported ${formatDate(match.potentialMatch.createdAt)}`,
            location: [match.potentialMatch.location.name, match.potentialMatch.locationExtra]
              .filter(Boolean)
              .join(' · '),
            itemType: match.potentialMatch.category.name,
            imageUrl:
              match.potentialMatch.images[0] && itemImageUrl(match.potentialMatch.images[0].id),
          },
        })),
      }))}
    />
  );
}
