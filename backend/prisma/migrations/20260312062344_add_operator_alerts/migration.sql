-- CreateTable
CREATE TABLE "operator_alerts" (
    "id" TEXT NOT NULL,
    "branchId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "severity" TEXT NOT NULL DEFAULT 'WARNING',
    "title" TEXT NOT NULL,
    "details" JSONB,
    "plateNumber" TEXT,
    "cameraId" TEXT,
    "gateId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "claimedBy" TEXT,
    "claimedAt" TIMESTAMP(3),
    "resolvedBy" TEXT,
    "resolvedAt" TIMESTAMP(3),
    "resolution" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "operator_alerts_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "operator_alerts_status_createdAt_idx" ON "operator_alerts"("status", "createdAt");

-- CreateIndex
CREATE INDEX "operator_alerts_branchId_idx" ON "operator_alerts"("branchId");
