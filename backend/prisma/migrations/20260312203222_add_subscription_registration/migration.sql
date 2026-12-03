-- AlterEnum
ALTER TYPE "SubscriptionStatus" ADD VALUE 'PENDING';

-- AlterTable
ALTER TABLE "branches" ADD COLUMN     "subscriber_capacity" INTEGER;

-- AlterTable
ALTER TABLE "subscribers" ADD COLUMN     "activatedAt" TIMESTAMP(3),
ADD COLUMN     "activatedBy" TEXT,
ADD COLUMN     "receiptNumber" TEXT;

-- CreateIndex
CREATE INDEX "subscribers_receiptNumber_idx" ON "subscribers"("receiptNumber");
