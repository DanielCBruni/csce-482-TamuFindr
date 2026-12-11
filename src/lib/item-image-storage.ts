import 'server-only';

import { randomUUID } from 'node:crypto';
import { mkdir, open, readFile, unlink } from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { ITEM_PHOTO_MAX_BYTES } from './item-photo';

const KEY_PATTERN = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}\.webp$/;

export class InvalidItemPhotoError extends Error {}

function imageDirectory() {
  return process.env.ITEM_IMAGE_DIR?.trim() || path.join(process.cwd(), '.local/item-images');
}

function imageFilePath(directory: string, key: string) {
  // Photos are mounted at runtime and must stay out of the standalone build.
  return path.join(/* turbopackIgnore: true */ directory, key);
}

function isMissing(error: unknown) {
  return (error as NodeJS.ErrnoException)?.code === 'ENOENT';
}

export async function normalizeItemPhoto(file: File) {
  if (file.size === 0 || file.size > ITEM_PHOTO_MAX_BYTES) {
    throw new InvalidItemPhotoError('Choose a non-empty photo of 5 MB or less.');
  }

  const bytes = Buffer.from(await file.arrayBuffer());

  try {
    const image = sharp(bytes, { limitInputPixels: 25_000_000 });
    const { format, pages = 1 } = await image.metadata();
    if (!['jpeg', 'png', 'webp'].includes(format) || pages > 1) {
      throw new InvalidItemPhotoError('Choose a still JPEG, PNG, or WebP photo.');
    }
    return await image
      .autoOrient()
      .resize(1600, 1600, { fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 82 })
      .toBuffer();
  } catch (error) {
    if (error instanceof InvalidItemPhotoError) throw error;
    throw new InvalidItemPhotoError('Use a readable photo with at most 25 megapixels.');
  }
}

export async function storeItemImage(bytes: Buffer) {
  const directory = imageDirectory();
  const key = `${randomUUID()}.webp`;
  await mkdir(directory, { recursive: true, mode: 0o750 });
  const file = await open(imageFilePath(directory, key), 'wx', 0o640);
  try {
    try {
      await file.writeFile(bytes);
      await file.sync();
    } finally {
      await file.close();
    }
  } catch (error) {
    await discardItemImage(key);
    throw error;
  }
  return key;
}

export async function discardItemImage(key: string) {
  if (!KEY_PATTERN.test(key)) return;
  try {
    await unlink(/* turbopackIgnore: true */ imageFilePath(imageDirectory(), key));
  } catch (error) {
    if (!isMissing(error)) console.error('Failed to remove item photo:', error);
  }
}

export async function readItemImage(key: string) {
  if (!KEY_PATTERN.test(key)) return null;
  try {
    return await readFile(/* turbopackIgnore: true */ imageFilePath(imageDirectory(), key));
  } catch (error) {
    if (!isMissing(error)) console.error('Failed to read item photo:', error);
    return null;
  }
}
