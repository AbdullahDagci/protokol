-- AlterTable
ALTER TABLE "subscribers" ADD COLUMN     "company_address" TEXT,
ADD COLUMN     "company_name" TEXT,
ADD COLUMN     "invoice_type" TEXT NOT NULL DEFAULT 'BIREYSEL',
ADD COLUMN     "tax_no" TEXT,
ADD COLUMN     "tax_office" TEXT;
