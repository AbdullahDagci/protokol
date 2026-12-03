-- CreateEnum
CREATE TYPE "VehicleType" AS ENUM ('BINEK', 'BUYUK');

-- AlterTable
ALTER TABLE "subscribers" ADD COLUMN     "vehicleType" "VehicleType" NOT NULL DEFAULT 'BINEK';

-- AlterTable
ALTER TABLE "tariffs" ADD COLUMN     "maxMinutes" INTEGER,
ADD COLUMN     "minMinutes" INTEGER,
ADD COLUMN     "vehicleType" "VehicleType";

-- AlterTable
ALTER TABLE "vehicle_logs" ADD COLUMN     "vehicleType" "VehicleType" NOT NULL DEFAULT 'BINEK';
