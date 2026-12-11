'use server';

import { getCurrentUser } from '@/lib/auth/current-user';
import { embedItemImage } from '@/lib/item-image-embedding';
import {
  discardItemImage,
  InvalidItemPhotoError,
  normalizeItemPhoto,
  storeItemImage,
} from '@/lib/item-image-storage';
import { prisma } from '@/lib/prisma';
import { ItemCondition, PrimaryColor } from '@/generated/prisma/enums';
import type { CreateReportInput } from './report-action';
import { revalidatePath } from 'next/cache';

export async function updateLostReport(
  itemId: string,
  data: Omit<CreateReportInput, 'type'>,
  attachment?: FormData,
) {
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
  if (attachment !== undefined && !(attachment instanceof FormData)) {
    return { success: false, error: 'Choose one photo or remove the current photo.' };
  }
  const photos = attachment?.getAll('photo') ?? [];
  const removals = attachment?.getAll('removePhoto') ?? [];
  const photo = photos[0];
  const removePhoto = removals[0] === 'true';
  if (
    photos.length > 1 ||
    (photo !== undefined && !(photo instanceof File)) ||
    removals.length > 1 ||
    (removals.length === 1 && (!removePhoto || photo !== undefined))
  ) {
    return { success: false, error: 'Choose one photo or remove the current photo.' };
  }

  const where = { id: itemId, userId: user.id, type: 'LOST' as const, softDeletedAt: null };
  const unavailable = {
    success: false,
    error: 'This report is unavailable or does not belong to you.',
  };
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
    let imageKey: string | undefined;
    let embedding: Awaited<ReturnType<typeof embedItemImage>>;
    if (photo) {
      if (!(await prisma.item.findFirst({ where, select: { id: true } }))) return unavailable;
      try {
        const bytes = await normalizeItemPhoto(photo);
        imageKey = await storeItemImage(bytes);
        embedding = await embedItemImage(bytes);
      } catch (error) {
        if (error instanceof InvalidItemPhotoError) return { success: false, error: error.message };
        console.error('Failed to store item photo:', error);
        return { success: false, error: 'Unable to save the photo. Please try again.' };
      }
    }

    const result = await prisma.$transaction(async (tx) => {
      const updated = await tx.item.updateMany({
        where,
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
      if (!updated.count) return false;

      if (imageKey || removePhoto) {
        await tx.itemImage.deleteMany({ where: { itemId, isPrimary: true } });
      }
      if (imageKey) {
        await tx.itemImage.create({ data: { itemId, imageKey, isPrimary: true, ...embedding } });
      }
      return true;
    });
    if (!result) {
      if (imageKey) await discardItemImage(imageKey);
      return unavailable;
    }
  } catch {
    return { success: false, error: 'Unable to save your report. Please try again.' };
  }
  for (const path of ['/activity', '/home', '/admin', '/potential-matches']) revalidatePath(path);
  return { success: true };
}
