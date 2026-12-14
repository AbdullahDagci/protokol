-- Ücretsiz plaka sahipliği: KURUM (servisten seçilen) / SAHIS (elle eklenen)
CREATE TYPE "FreePlateOwnerType" AS ENUM ('KURUM', 'SAHIS');

ALTER TABLE "free_plates"
  ADD COLUMN "ownerType"   "FreePlateOwnerType" NOT NULL DEFAULT 'SAHIS',
  ADD COLUMN "department"  TEXT,
  ADD COLUMN "vehicleKind" INTEGER,
  ADD COLUMN "externalId"  TEXT;

CREATE INDEX "free_plates_ownerType_idx" ON "free_plates"("ownerType");
