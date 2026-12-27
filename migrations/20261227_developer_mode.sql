BEGIN;

ALTER TABLE "User"
  ADD COLUMN IF NOT EXISTS "developerModeEnabled" BOOLEAN NOT NULL DEFAULT FALSE;

CREATE TABLE IF NOT EXISTS "DeveloperBridgeSession" (
  "tokenHash" TEXT PRIMARY KEY,
  "userId" INTEGER NOT NULL REFERENCES "User"("id") ON DELETE CASCADE,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT now(),
  "expiresAt" TIMESTAMPTZ NOT NULL,
  "revokedAt" TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS "DeveloperBridgeSession_userId_expiresAt_idx"
  ON "DeveloperBridgeSession" ("userId", "expiresAt");

COMMIT;
