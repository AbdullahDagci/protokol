-- CreateEnum
CREATE TYPE "DayType" AS ENUM ('ALL', 'WEEKDAY', 'WEEKEND');

-- CreateTable
CREATE TABLE "tariff_time_rules" (
    "id" TEXT NOT NULL,
    "tariffId" TEXT NOT NULL,
    "dayType" "DayType" NOT NULL DEFAULT 'ALL',
    "startHour" INTEGER NOT NULL,
    "endHour" INTEGER NOT NULL,
    "price" DECIMAL(10,2) NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "tariff_time_rules_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "tariff_time_rules_tariffId_dayType_startHour_key" ON "tariff_time_rules"("tariffId", "dayType", "startHour");

-- AddForeignKey
ALTER TABLE "tariff_time_rules" ADD CONSTRAINT "tariff_time_rules_tariffId_fkey" FOREIGN KEY ("tariffId") REFERENCES "tariffs"("id") ON DELETE CASCADE ON UPDATE CASCADE;
