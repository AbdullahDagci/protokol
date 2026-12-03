-- Ödeme yöntemlerini validatör cihaz ile sınırla
-- Eski: CREDIT_CARD, KENTKART, CASH, FREE, POS_TERMINAL
-- Yeni: KENTKART, TEMASSIZ_KART

-- Mevcut verileri temizle (eski ödeme yöntemlerini KENTKART'a çevir)
UPDATE "payments" SET "paymentMethod" = 'KENTKART' WHERE "paymentMethod" IN ('CREDIT_CARD', 'CASH', 'FREE', 'POS_TERMINAL');
UPDATE "subscribers" SET "paymentMethod" = 'KENTKART' WHERE "paymentMethod" IN ('CREDIT_CARD', 'CASH', 'FREE', 'POS_TERMINAL');

-- AlterEnum
BEGIN;
CREATE TYPE "PaymentMethodType_new" AS ENUM ('KENTKART', 'TEMASSIZ_KART');
ALTER TABLE "subscribers" ALTER COLUMN "paymentMethod" DROP DEFAULT;
ALTER TABLE "subscribers" ALTER COLUMN "paymentMethod" TYPE "PaymentMethodType_new" USING ("paymentMethod"::text::"PaymentMethodType_new");
ALTER TABLE "payments" ALTER COLUMN "paymentMethod" TYPE "PaymentMethodType_new" USING ("paymentMethod"::text::"PaymentMethodType_new");
ALTER TYPE "PaymentMethodType" RENAME TO "PaymentMethodType_old";
ALTER TYPE "PaymentMethodType_new" RENAME TO "PaymentMethodType";
DROP TYPE "PaymentMethodType_old";
ALTER TABLE "subscribers" ALTER COLUMN "paymentMethod" SET DEFAULT 'KENTKART';
COMMIT;
