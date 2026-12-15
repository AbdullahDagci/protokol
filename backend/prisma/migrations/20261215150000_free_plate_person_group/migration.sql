-- AlterTable
ALTER TABLE "free_plates" ADD COLUMN "personGroup" TEXT;

-- Şahıs kayıtlarında radio ile seçilen grup daha önce Firma alanına yazılmıştı; yeni alana taşı.
UPDATE "free_plates" SET "personGroup" = "firm", "firm" = NULL
WHERE "ownerType" = 'SAHIS' AND "firm" IN ('Meclis Üyesi', 'EBB Kurum Personeli', 'Dış Kurum Personeli');
