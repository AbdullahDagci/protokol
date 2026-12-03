-- Kurum (institutions) + Sirket (companies) tablolari ve free_plates iliskileri.

-- CreateTable
CREATE TABLE "institutions" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "institutions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "companies" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "institutionId" TEXT NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "companies_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "institutions_name_key" ON "institutions"("name");

-- CreateIndex
CREATE INDEX "companies_institutionId_idx" ON "companies"("institutionId");

-- CreateIndex
CREATE UNIQUE INDEX "companies_institutionId_name_key" ON "companies"("institutionId", "name");

-- AlterTable
ALTER TABLE "free_plates" ADD COLUMN "institutionId" TEXT;
ALTER TABLE "free_plates" ADD COLUMN "companyId" TEXT;

-- CreateIndex
CREATE INDEX "free_plates_institutionId_idx" ON "free_plates"("institutionId");

-- CreateIndex
CREATE INDEX "free_plates_companyId_idx" ON "free_plates"("companyId");

-- AddForeignKey
ALTER TABLE "companies" ADD CONSTRAINT "companies_institutionId_fkey" FOREIGN KEY ("institutionId") REFERENCES "institutions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "free_plates" ADD CONSTRAINT "free_plates_institutionId_fkey" FOREIGN KEY ("institutionId") REFERENCES "institutions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "free_plates" ADD CONSTRAINT "free_plates_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE SET NULL ON UPDATE CASCADE;
