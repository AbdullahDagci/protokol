-- CreateTable
CREATE TABLE "free_plates" (
    "id" TEXT NOT NULL,
    "plateNumber" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "reason" TEXT,
    "branchId" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "free_plates_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "free_plates_plateNumber_idx" ON "free_plates"("plateNumber");

-- CreateIndex
CREATE INDEX "free_plates_isActive_idx" ON "free_plates"("isActive");

-- AddForeignKey
ALTER TABLE "free_plates" ADD CONSTRAINT "free_plates_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "branches"("id") ON DELETE SET NULL ON UPDATE CASCADE;
