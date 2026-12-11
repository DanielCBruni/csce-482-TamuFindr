import { prisma } from '@/lib/prisma';
import { requireUser } from '@/lib/auth/guard';
import { PrimaryColor, ItemCondition } from '@/generated/prisma/enums';
import type { EditableReport } from '@/components/item_form_modal/item_form_modal';
import { itemImageUrl } from '@/lib/item-photo';
import type { ItemStatus } from '@/generated/prisma/enums';
import type { ItemModalData } from '@/components/item_modal/item_modal';
import ActivityClientView from './activity-client-view';
import type { Metadata } from 'next';

export const metadata: Metadata = {
  title: 'Activity | TAMUfindr',
  description: 'View and manage your lost-item reports and found-item matches on TAMUfindr.',
};

// Read current reports on each request instead of prerendering database data.
export const dynamic = 'force-dynamic';

const statusDisplay: Record<ItemStatus, { status: ItemModalData['status']; statusLabel: string }> =
  {
    OPEN: { status: 'open', statusLabel: 'Open' },
    MATCHED: { status: 'possible-match', statusLabel: 'Possible Match' },
    RESOLVED: { status: 'resolved', statusLabel: 'Resolved' },
    CANCELLED: { status: 'cancelled', statusLabel: 'Cancelled' },
  };

export default async function ActivityPage() {
  const { id: userId } = await requireUser();
  const items = await prisma.item.findMany({
    where: { userId, type: 'LOST' },
    orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
    select: {
      id: true,
      title: true,
      categoryId: true,
      itemKindId: true,
      locationId: true,
      incidentDate: true,
      primaryColor: true,
      secondaryColor: true,
      brand: true,
      condition: true,
      softDeletedAt: true,
      type: true,
      status: true,
      description: true,
      createdAt: true,
      locationExtra: true,
      category: { select: { name: true } },
      location: { select: { name: true } },
      submitter: { select: { name: true } },
      images: { where: { isPrimary: true }, orderBy: { id: 'asc' }, take: 1, select: { id: true } },
    },
  });

  const activityItems: ItemModalData[] = items.map((item) => ({
    itemId: item.id,
    title: item.title,
    category: 'Lost item',
    ...statusDisplay[item.status],
    description: item.description,
    reportedDate: `Reported ${item.createdAt.toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      timeZone: 'America/Chicago',
    })}`,
    reportedBy: item.submitter.name,
    location: [item.location.name, item.locationExtra].filter(Boolean).join(' · '),
    itemType: item.category.name,
    imageUrl: item.images[0] && itemImageUrl(item.images[0].id),
  }));

  const [categories, itemKinds, locations] = await Promise.all([
    prisma.category.findMany({ orderBy: { name: 'asc' } }),
    prisma.itemKind.findMany({ orderBy: { name: 'asc' } }),
    prisma.location.findMany({ orderBy: { name: 'asc' } }),
  ]);
  const editableReports: Record<string, EditableReport> = Object.fromEntries(
    items
      .filter((item) => !item.softDeletedAt)
      .map((item) => [
        item.id,
        {
          title: item.title,
          categoryId: item.categoryId,
          itemKindId: item.itemKindId,
          description: item.description ?? '',
          locationId: item.locationId,
          locationAdditional: item.locationExtra ?? '',
          incidentDate: item.incidentDate.toISOString().slice(0, 10),
          primaryColor: item.primaryColor,
          secondaryColor: item.secondaryColor,
          brand: item.brand,
          itemCondition: item.condition,
        },
      ]),
  );
  return (
    <ActivityClientView
      activityItems={activityItems}
      editableReports={editableReports}
      formOptions={{
        categories,
        itemKinds,
        locations,
        colors: Object.values(PrimaryColor),
        conditions: Object.values(ItemCondition),
      }}
    />
  );
}
