-- Idempotency: aynı banka/validator transactionId'si ile ikinci Payment oluşturulamaz
CREATE UNIQUE INDEX "payments_transactionId_key" ON "payments"("transactionId");
