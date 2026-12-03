-- CreateEnum
CREATE TYPE "CarWashStatus" AS ENUM ('ACTIVE', 'USED', 'EXPIRED', 'CANCELLED');

-- CreateTable
CREATE TABLE "car_wash_discounts" (
    "id" TEXT NOT NULL,
    "plateNumber" TEXT NOT NULL,
    "branchId" TEXT NOT NULL,
    "vehicleLogId" TEXT,
    "freeMinutes" INTEGER NOT NULL DEFAULT 120,
    "status" "CarWashStatus" NOT NULL DEFAULT 'ACTIVE',
    "createdBy" TEXT,
    "usedAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "car_wash_discounts_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "car_wash_discounts_vehicleLogId_key" ON "car_wash_discounts"("vehicleLogId");

-- CreateIndex
CREATE INDEX "car_wash_discounts_plateNumber_branchId_status_idx" ON "car_wash_discounts"("plateNumber", "branchId", "status");

-- AddForeignKey
ALTER TABLE "car_wash_discounts" ADD CONSTRAINT "car_wash_discounts_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "branches"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "car_wash_discounts" ADD CONSTRAINT "car_wash_discounts_vehicleLogId_fkey" FOREIGN KEY ("vehicleLogId") REFERENCES "vehicle_logs"("id") ON DELETE SET NULL ON UPDATE CASCADE;
