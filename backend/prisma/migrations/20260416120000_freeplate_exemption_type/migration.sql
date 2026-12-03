ALTER TABLE "free_plates" ADD COLUMN "exemptionTypeId" TEXT;
ALTER TABLE "free_plates" ADD CONSTRAINT "free_plates_exemptionTypeId_fkey" FOREIGN KEY ("exemptionTypeId") REFERENCES "exemption_types"("id") ON DELETE SET NULL ON UPDATE CASCADE;
