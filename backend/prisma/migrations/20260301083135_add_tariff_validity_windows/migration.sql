-- AlterTable
ALTER TABLE "tariffs" ADD COLUMN     "validDays" "DayType",
ADD COLUMN     "validEndTime" TEXT,
ADD COLUMN     "validStartTime" TEXT;
