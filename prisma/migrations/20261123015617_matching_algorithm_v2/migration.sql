/*
  Warnings:

  - You are about to drop the column `itemKindConfidence` on the `Item` table. All the data in the column will be lost.
  - You are about to drop the column `itemKindSource` on the `Item` table. All the data in the column will be lost.

*/
-- AlterTable
ALTER TABLE "Item" DROP COLUMN "itemKindConfidence",
DROP COLUMN "itemKindSource";

-- DropEnum
DROP TYPE "ItemKindSource";
