-- Kullanici adi (username) ile giris icin — opsiyonel, benzersiz.
ALTER TABLE "users" ADD COLUMN "username" TEXT;
CREATE UNIQUE INDEX "users_username_key" ON "users"("username");
