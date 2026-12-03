-- CreateTable
CREATE TABLE "exemption_types" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "description" TEXT,
    "freeMinutes" INTEGER NOT NULL DEFAULT 120,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "exemption_types_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "exemption_types_code_key" ON "exemption_types"("code");

-- CreateIndex
CREATE INDEX "exemption_types_isActive_sortOrder_idx" ON "exemption_types"("isActive", "sortOrder");

-- Seed defaults
INSERT INTO "exemption_types" ("id", "code", "label", "description", "freeMinutes", "isActive", "sortOrder", "createdAt", "updatedAt") VALUES
  (gen_random_uuid()::text, 'GAZI',         'Gazi',         'Gazi kimlik belgesi ibrazıyla', 120, true, 1, NOW(), NOW()),
  (gen_random_uuid()::text, 'SEHIT_YAKINI', 'Şehit Yakını', 'Şehit yakını kartı ibrazıyla',   120, true, 2, NOW(), NOW()),
  (gen_random_uuid()::text, 'ENGELLI',      'Engelli',      'Engelli kimlik kartı ibrazıyla', 120, true, 3, NOW(), NOW());
