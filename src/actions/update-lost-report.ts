'use server';

import { getCurrentUser } from '@/lib/auth/current-user';
import { prisma } from '@/lib/prisma';
import { ItemCondition, PrimaryColor } from '@/generated/prisma/enums';
import type { CreateReportInput } from './report-action';
import { revalidatePath } from 'next/cache';

export async function updateLostReport(itemId: string, data: Omit<CreateReportInput, 'type'>) {
  const user = await getCurrentUser();
  if (!user) return { success: false, error: 'Please sign in again to edit your report.' };
  if (
    typeof itemId !== 'string' ||
    !itemId.trim() ||
    !data ||
    typeof data.title !== 'string' ||
    data.title.trim().length < 3 ||
    typeof data.description !== 'string' ||
    typeof data.categoryId !== 'string' ||
    !data.categoryId ||
    typeof data.locationId !== 'string' ||
    !data.locationId ||
    (data.itemKindId != null && typeof data.itemKindId !== 'string') ||
    (data.brand != null && typeof data.brand !== 'string') ||
    (data.locationAdditional != null && typeof data.locationAdditional !== 'string') ||
    !Object.values(PrimaryColor).includes(data.primaryColor) ||
    !Object.values(ItemCondition).includes(data.itemCondition) ||
    (data.secondaryColor != null && !Object.values(PrimaryColor).includes(data.secondaryColor))
  )
    return {
      success: false,
      error: 'Please provide valid report details and a title of at least 3 characters.',
    };

  const date = new Date(data.incidentDate);
  if (
    typeof data.incidentDate !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}$/.test(data.incidentDate) ||
    !Number.isFinite(date.getTime()) ||
    date.toISOString().slice(0, 10) !== data.incidentDate ||
    date > new Date()
  ) {
    return { success: false, error: 'Select a valid date that is not in the future.' };
  }
  try {
    const [category, location, kind] = await Promise.all([
      prisma.category.findUnique({ where: { id: data.categoryId }, select: { id: true } }),
      prisma.location.findUnique({ where: { id: data.locationId }, select: { id: true } }),
      data.itemKindId
        ? prisma.itemKind.findFirst({
            where: { id: data.itemKindId, categoryId: data.categoryId },
            select: { id: true },
          })
        : null,
    ]);
    if (!category || !location || (data.itemKindId && !kind)) {
      return { success: false, error: 'Select a valid category, item type, and location.' };
    }
    const result = await prisma.item.updateMany({
      where: { id: itemId, userId: user.id, type: 'LOST', softDeletedAt: null },
      // Explicit allowlist: ownership, status, and administrative fields cannot be edited here.
      data: {
        title: data.title.trim(),
        description: data.description.trim() || null,
        categoryId: data.categoryId,
        itemKindId: data.itemKindId || null,
        locationId: data.locationId,
        locationExtra: data.locationAdditional?.trim() || null,
        incidentDate: date,
        primaryColor: data.primaryColor,
        secondaryColor: data.secondaryColor || null,
        brand: data.brand?.trim().toLowerCase() || null,
        condition: data.itemCondition,
      },
    });
    if (!result.count)
      return { success: false, error: 'This report is unavailable or does not belong to you.' };
  } catch {
    return { success: false, error: 'Unable to save your report. Please try again.' };
  }
  for (const path of ['/activity', '/home', '/admin', '/potential-matches']) revalidatePath(path);
  return { success: true };
}
