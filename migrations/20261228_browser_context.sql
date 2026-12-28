BEGIN;

ALTER TABLE "DeveloperBridgeSession"
  ADD COLUMN IF NOT EXISTS "browserContext" TEXT;

COMMIT;
