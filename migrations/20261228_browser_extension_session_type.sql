BEGIN;

ALTER TABLE "DeveloperBridgeSession"
  ADD COLUMN IF NOT EXISTS "clientType" TEXT NOT NULL DEFAULT 'vscode';

COMMIT;
