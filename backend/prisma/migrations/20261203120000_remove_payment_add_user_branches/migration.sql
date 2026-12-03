-- =====================================================================
-- Ödeme / abonelik / tarife / e-fatura / ödeme cihazı / araç yıkama / mobil / vardiya kaldırma
-- + kullanıcı ↔ şube çoklu atama (user_branches) — şube veri izolasyonu
--
-- DİKKAT: Geri alınamaz. Uygulamadan ÖNCE veritabanı yedeği alın:
--   pg_dump -Fc -f parknet-oncesi.dump "<DATABASE_URL>"
--
-- Not: Production şemasının bir kısmı geçmişte `prisma db push` ile oluşturulduğu için
-- (shifts, sms_*, blacklisted_plates…) silme ifadeleri IF EXISTS ile yazıldı; tablo/kolon
-- yoksa hata vermeden geçer.
-- =====================================================================

-- 1) user_branches tablosu + mevcut tekil şube atamalarının taşınması (users.branchId silinmeden ÖNCE)
-- CreateTable
CREATE TABLE "user_branches" (
    "userId" TEXT NOT NULL,
    "branchId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "user_branches_pkey" PRIMARY KEY ("userId","branchId")
);

-- CreateIndex
CREATE INDEX "user_branches_branchId_idx" ON "user_branches"("branchId");

-- AddForeignKey
ALTER TABLE "user_branches" ADD CONSTRAINT "user_branches_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "user_branches" ADD CONSTRAINT "user_branches_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "branches"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Mevcut users.branchId atamalarını taşı
INSERT INTO "user_branches" ("userId", "branchId")
SELECT "id", "branchId" FROM "users" WHERE "branchId" IS NOT NULL
ON CONFLICT DO NOTHING;

-- 2) Kaldırılan roller (VEZNE / YIKAMA / MUHASEBE) → OPERATOR + PASİF.
--    Bu roller ödeme/kasa/yıkama içindi; hesaplar kapatılır, gerekirse ADMIN yeniden aktifleştirir.
UPDATE "users" SET "role" = 'OPERATOR', "isActive" = false
WHERE "role"::text IN ('VEZNE', 'YIKAMA', 'MUHASEBE');

-- 3) "Ödeme bekliyor" statüsündeki araçlar hâlâ içeride → PARKED
UPDATE "vehicle_logs" SET "status" = 'PARKED' WHERE "status"::text = 'PAYMENT_PENDING';

-- 3b) Ödeme / KentKart / abonelik / fatura kategorili sistem logları (kayıt da kalmasın)
DELETE FROM "system_logs" WHERE "category" IN ('PAYMENT', 'KENTKART', 'SUBSCRIBER', 'INVOICE', 'CAR_WASH', 'SHIFT');

-- 3c) Ödeme / e-fatura dönemine ait, artık kullanılmayan tablolar:
--     operator_alerts (ödeme hatası / kontrol merkezi uyarıları), system_settings (yalnız e-fatura aç/kapa)
DROP TABLE IF EXISTS "operator_alerts" CASCADE;
DROP TABLE IF EXISTS "system_settings" CASCADE;

-- 4) Şema değişiklikleri (prisma migrate diff çıktısı)
-- AlterEnum
BEGIN;
CREATE TYPE "UserRole_new" AS ENUM ('ADMIN', 'MANAGER', 'OPERATOR');
ALTER TABLE "users" ALTER COLUMN "role" DROP DEFAULT;
ALTER TABLE "users" ALTER COLUMN "role" TYPE "UserRole_new" USING ("role"::text::"UserRole_new");
ALTER TYPE "UserRole" RENAME TO "UserRole_old";
ALTER TYPE "UserRole_new" RENAME TO "UserRole";
DROP TYPE IF EXISTS "UserRole_old";
ALTER TABLE "users" ALTER COLUMN "role" SET DEFAULT 'OPERATOR';
COMMIT;

-- AlterEnum
BEGIN;
CREATE TYPE "VehicleStatus_new" AS ENUM ('PARKED', 'EXITED', 'CANCELLED', 'EXITING', 'ENTRY_PENDING');
ALTER TABLE "vehicle_logs" ALTER COLUMN "status" DROP DEFAULT;
ALTER TABLE "vehicle_logs" ALTER COLUMN "status" TYPE "VehicleStatus_new" USING ("status"::text::"VehicleStatus_new");
ALTER TYPE "VehicleStatus" RENAME TO "VehicleStatus_old";
ALTER TYPE "VehicleStatus_new" RENAME TO "VehicleStatus";
DROP TYPE IF EXISTS "VehicleStatus_old";
ALTER TABLE "vehicle_logs" ALTER COLUMN "status" SET DEFAULT 'PARKED';
COMMIT;

-- DropForeignKey
ALTER TABLE IF EXISTS "users" DROP CONSTRAINT IF EXISTS "users_branchId_fkey";

-- DropForeignKey
ALTER TABLE IF EXISTS "shifts" DROP CONSTRAINT IF EXISTS "shifts_userId_fkey";

-- DropForeignKey
ALTER TABLE IF EXISTS "shifts" DROP CONSTRAINT IF EXISTS "shifts_branchId_fkey";

-- DropForeignKey
ALTER TABLE IF EXISTS "shifts" DROP CONSTRAINT IF EXISTS "shifts_gateId_fkey";

-- DropForeignKey
ALTER TABLE IF EXISTS "vehicle_logs" DROP CONSTRAINT IF EXISTS "vehicle_logs_subscriberId_fkey";

-- DropForeignKey
ALTER TABLE IF EXISTS "vehicle_logs" DROP CONSTRAINT IF EXISTS "vehicle_logs_tariffId_fkey";

-- DropForeignKey
ALTER TABLE IF EXISTS "subscribers" DROP CONSTRAINT IF EXISTS "subscribers_branchId_fkey";

-- DropForeignKey
ALTER TABLE IF EXISTS "subscribers" DROP CONSTRAINT IF EXISTS "subscribers_tariffId_fkey";

-- DropForeignKey
ALTER TABLE IF EXISTS "tariff_time_rules" DROP CONSTRAINT IF EXISTS "tariff_time_rules_tariffId_fkey";

-- DropForeignKey
ALTER TABLE IF EXISTS "free_plates" DROP CONSTRAINT IF EXISTS "free_plates_exemptionTypeId_fkey";

-- DropForeignKey
ALTER TABLE IF EXISTS "payments" DROP CONSTRAINT IF EXISTS "payments_branchId_fkey";

-- DropForeignKey
ALTER TABLE IF EXISTS "payments" DROP CONSTRAINT IF EXISTS "payments_vehicleLogId_fkey";

-- DropForeignKey
ALTER TABLE IF EXISTS "payments" DROP CONSTRAINT IF EXISTS "payments_subscriberId_fkey";

-- DropForeignKey
ALTER TABLE IF EXISTS "car_wash_discounts" DROP CONSTRAINT IF EXISTS "car_wash_discounts_branchId_fkey";

-- DropForeignKey
ALTER TABLE IF EXISTS "car_wash_discounts" DROP CONSTRAINT IF EXISTS "car_wash_discounts_vehicleLogId_fkey";

-- DropForeignKey
ALTER TABLE IF EXISTS "invoices" DROP CONSTRAINT IF EXISTS "invoices_branchId_fkey";

-- DropForeignKey
ALTER TABLE IF EXISTS "invoices" DROP CONSTRAINT IF EXISTS "invoices_paymentId_fkey";

-- DropForeignKey
ALTER TABLE IF EXISTS "sms_logs" DROP CONSTRAINT IF EXISTS "sms_logs_templateId_fkey";

-- AlterTable
ALTER TABLE "users" DROP COLUMN IF EXISTS "branchId";

-- AlterTable
ALTER TABLE "branches" DROP COLUMN IF EXISTS "invoice_enabled",
DROP COLUMN IF EXISTS "payment_enabled",
DROP COLUMN IF EXISTS "subscriber_capacity",
DROP COLUMN IF EXISTS "vat_rate";

-- AlterTable
ALTER TABLE "gates" DROP COLUMN IF EXISTS "serialBridgeUrl";

-- AlterTable
ALTER TABLE "vehicle_logs" DROP COLUMN IF EXISTS "amount",
DROP COLUMN IF EXISTS "invoiceNumber",
DROP COLUMN IF EXISTS "isSubscriber",
DROP COLUMN IF EXISTS "subscriberId",
DROP COLUMN IF EXISTS "tariffId";

-- AlterTable
ALTER TABLE "free_plates" DROP COLUMN IF EXISTS "exemptionTypeId",
DROP COLUMN IF EXISTS "type";

-- DropTable
DROP TABLE IF EXISTS "shifts" CASCADE;

-- DropTable
DROP TABLE IF EXISTS "subscribers" CASCADE;

-- DropTable
DROP TABLE IF EXISTS "tariffs" CASCADE;

-- DropTable
DROP TABLE IF EXISTS "tariff_time_rules" CASCADE;

-- DropTable
DROP TABLE IF EXISTS "exemption_types" CASCADE;

-- DropTable
DROP TABLE IF EXISTS "payments" CASCADE;

-- DropTable
DROP TABLE IF EXISTS "car_wash_discounts" CASCADE;

-- DropTable
DROP TABLE IF EXISTS "invoices" CASCADE;

-- DropTable
DROP TABLE IF EXISTS "invoice_sequences" CASCADE;

-- DropTable
DROP TABLE IF EXISTS "mobile_users" CASCADE;

-- DropTable
DROP TABLE IF EXISTS "sms_verifications" CASCADE;

-- DropTable
DROP TABLE IF EXISTS "sms_templates" CASCADE;

-- DropTable
DROP TABLE IF EXISTS "sms_logs" CASCADE;

-- DropEnum
DROP TYPE IF EXISTS "SubscriptionStatus";

-- DropEnum
DROP TYPE IF EXISTS "TariffType";

-- DropEnum
DROP TYPE IF EXISTS "DayType";

-- DropEnum
DROP TYPE IF EXISTS "FreePlateType";

-- DropEnum
DROP TYPE IF EXISTS "PaymentMethodType";

-- DropEnum
DROP TYPE IF EXISTS "PaymentStatus";

-- DropEnum
DROP TYPE IF EXISTS "CarWashStatus";

-- DropEnum
DROP TYPE IF EXISTS "InvoiceStatus";

