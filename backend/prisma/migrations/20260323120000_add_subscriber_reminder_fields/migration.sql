-- AlterTable
ALTER TABLE "subscribers" ADD COLUMN "lastReminderAt" TIMESTAMP(3);
ALTER TABLE "subscribers" ADD COLUMN "reminderCount" INTEGER NOT NULL DEFAULT 0;
