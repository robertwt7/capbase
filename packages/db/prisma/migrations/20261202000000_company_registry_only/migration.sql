-- AlterTable
ALTER TABLE "Company" ADD COLUMN     "registryOnly" BOOLEAN NOT NULL DEFAULT false;

-- CreateIndex
CREATE INDEX "Company_moderationStatus_registryOnly_idx" ON "Company"("moderationStatus", "registryOnly");
