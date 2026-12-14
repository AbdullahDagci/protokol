-- Ücretsiz plaka: firma ve araç bilgisi (servis / elle giriş)
ALTER TABLE "free_plates"
  ADD COLUMN "firm"        TEXT,
  ADD COLUMN "vehicleInfo" TEXT;
