-- AlterTable
ALTER TABLE "Company" ADD COLUMN     "thinProfile" BOOLEAN NOT NULL DEFAULT false;

-- CreateIndex
CREATE INDEX "Company_moderationStatus_thinProfile_partnerOnly_idx" ON "Company"("moderationStatus", "thinProfile", "partnerOnly");

-- No fill here: computing the flag takes minutes on the full dataset, longer than
-- the api container's healthcheck allows for its boot-time `migrate deploy`. The
-- default (false) keeps every row indexable until @repo/db `refreshThinProfile`
-- runs — at the end of every ingest run (the daily Form D cron included), or by
-- hand with `make backfill-registry-only[-prod]`.
