BEGIN;

CREATE TABLE IF NOT EXISTS "BrowserPairingRequest" (
  "id" TEXT PRIMARY KEY,
  "pollSecretHash" TEXT NOT NULL,
  "pkceChallenge" TEXT NOT NULL,
  "redirectUri" TEXT NOT NULL,
  "userId" INTEGER REFERENCES "User"("id") ON DELETE CASCADE,
  "authorizationCodeHash" TEXT,
  "expiresAt" TIMESTAMPTZ NOT NULL,
  "consumedAt" TIMESTAMPTZ,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS "BrowserPairingRequest_expiresAt_idx" ON "BrowserPairingRequest" ("expiresAt");

ALTER TABLE "DeveloperBridgeSession"
  ADD COLUMN IF NOT EXISTS "lastSeenAt" TIMESTAMPTZ;

COMMIT;
