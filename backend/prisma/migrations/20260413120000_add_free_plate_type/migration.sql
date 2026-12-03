-- CreateEnum
CREATE TYPE "FreePlateType" AS ENUM ('FREE', 'GAZI', 'SEHIT_YAKINI');

-- AlterTable
ALTER TABLE "free_plates" ADD COLUMN "type" "FreePlateType" NOT NULL DEFAULT 'FREE';
