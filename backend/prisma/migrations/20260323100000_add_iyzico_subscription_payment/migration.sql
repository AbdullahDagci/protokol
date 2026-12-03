-- Migration: add_iyzico_subscription_payment
-- Abonelik onay akışı ve iyzico online ödeme entegrasyonu

-- SubscriptionStatus enum'a APPROVED ekle
ALTER TYPE "SubscriptionStatus" ADD VALUE IF NOT EXISTS 'APPROVED';

-- PaymentMethodType enum'a ONLINE_IYZICO ekle
ALTER TYPE "PaymentMethodType" ADD VALUE IF NOT EXISTS 'ONLINE_IYZICO';

-- Subscriber tablosuna iyzico ve onay alanları ekle
ALTER TABLE "subscribers"
  ADD COLUMN IF NOT EXISTS "approvedAt"           TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "approvedBy"           TEXT,
  ADD COLUMN IF NOT EXISTS "iyzicoToken"          TEXT,
  ADD COLUMN IF NOT EXISTS "iyzicoConversationId" TEXT,
  ADD COLUMN IF NOT EXISTS "onlinePaymentStatus"  TEXT;

-- iyzicoToken unique index
CREATE UNIQUE INDEX IF NOT EXISTS "subscribers_iyzicoToken_key"
  ON "subscribers"("iyzicoToken");
