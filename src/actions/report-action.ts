// @/actions/report-actions.ts
'use server';

import { embedItemImage } from '@/lib/item-image-embedding';
import { prisma } from '@/lib/prisma';
import { Prisma } from '@/generated/prisma/client';
import { AuthorizationError, requireAdmin, requireUser } from '@/lib/auth/guard';
import {
  discardItemImage,
  InvalidItemPhotoError,
  normalizeItemPhoto,
  storeItemImage,
} from '@/lib/item-image-storage';
import { ItemCondition, PrimaryColor, ItemType } from '../generated/prisma/enums';

export type CreateReportInput = {
  type: ItemType;
  title: string;
  categoryId: string;
  itemKindId: string | null;
  description: string;
  locationId: string;
  locationAdditional?: string;
  incidentDate: string;
  primaryColor: PrimaryColor;
  secondaryColor?: PrimaryColor | null;
  brand?: string | null;
  itemCondition: ItemCondition;
};

export async function createItemReport(data: CreateReportInput, attachment?: FormData) {
  const user = await requireUser();
  if (!Object.values(ItemType).includes(data.type)) {
    return { success: false, error: 'Select a valid item type.' };
  }
  if (data.type === ItemType.FOUND) {
    try {
      await requireAdmin();
    } catch (error) {
      if (!(error instanceof AuthorizationError)) throw error;
      return { success: false, error: 'Only administrators can submit found items.' };
    }
  }

  if (!data.title || data.title.trim().length < 3) {
    return { success: false, error: 'Title must be at least 3 characters long.' };
  }
  if (!data.categoryId || !data.locationId) {
    return { success: false, error: 'Category and Location are required.' };
  }

  if (
    !Object.values(PrimaryColor).includes(data.primaryColor) ||
    !Object.values(ItemCondition).includes(data.itemCondition) ||
    (data.secondaryColor != null && !Object.values(PrimaryColor).includes(data.secondaryColor))
  ) {
    return { success: false, error: 'Select a valid primary color and condition.' };
  }

  const parsedDate = new Date(data.incidentDate);
  if (isNaN(parsedDate.getTime())) {
    return { success: false, error: 'Invalid incident date provided.' };
  }

  if (data.itemKindId) {
    const itemKind = await prisma.itemKind.findFirst({
      where: {
        id: data.itemKindId,
        categoryId: data.categoryId,
      },
      select: {
        id: true,
      },
    });

    if (!itemKind) {
      return {
        success: false,
        error: 'Selected item type does not belong to the selected category.',
      };
    }
  }

  if (attachment !== undefined && !(attachment instanceof FormData)) {
    return { success: false, error: 'Choose one photo for the report.' };
  }

  const photos = attachment?.getAll('photo') ?? [];
  const photo = photos[0];
  if (photos.length > 1 || (photo !== undefined && !(photo instanceof File))) {
    return { success: false, error: 'Choose one photo for the report.' };
  }

  let imageKey: string | undefined;
  let embedding: Awaited<ReturnType<typeof embedItemImage>>;
  if (photo) {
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

  try {
    const newItem = await prisma.item.create({
      data: {
        userId: user.id,
        type: data.type,
        title: data.title.trim(),
        description: data.description.trim(),
        categoryId: data.categoryId,
        itemKindId: data.itemKindId,
        locationId: data.locationId,
        locationExtra: data.locationAdditional || null,
        incidentDate: parsedDate,
        status: 'OPEN',
        primaryColor: data.primaryColor,
        secondaryColor: data.secondaryColor || null,
        brand: data.brand || null,
        condition: data.itemCondition,
        ...(imageKey && { images: { create: { imageKey, isPrimary: true, ...embedding } } }),
      },
    });

    return { success: true, item: newItem };
  } catch (err) {
    // Constraint and validation errors confirm this write did not commit. A connection
    // failure can leave the commit outcome unknown, so the scheduled sweep checks those files.
    if (
      imageKey &&
      (err instanceof Prisma.PrismaClientValidationError ||
        (err instanceof Prisma.PrismaClientKnownRequestError &&
          ['P2000', 'P2002', 'P2003', 'P2004', 'P2011', 'P2025', 'P2034'].includes(err.code)))
    ) {
      await discardItemImage(imageKey);
    }
    console.error('Failed to create item report:', err);
    return { success: false, error: 'Database transaction failed. Please try again.' };
  }
}
