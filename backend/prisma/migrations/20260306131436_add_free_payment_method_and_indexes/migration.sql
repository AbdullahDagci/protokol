-- AlterEnum
ALTER TYPE "PaymentMethodType" ADD VALUE 'FREE';

-- CreateIndex
CREATE INDEX "anpr_events_processed_idx" ON "anpr_events"("processed");
