BEGIN;

ALTER TABLE "Message"
  ADD COLUMN IF NOT EXISTS "contentBlocks" JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS "attachments" JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS "toolCalls" JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS "toolResults" JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS "metadata" JSONB NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS "status" TEXT NOT NULL DEFAULT 'completed',
  ADD COLUMN IF NOT EXISTS "clientRequestId" TEXT,
  ADD COLUMN IF NOT EXISTS "completedAt" TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT now();

UPDATE "Message" SET "completedAt" = "createdAt" WHERE "completedAt" IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS "Message_conversationId_clientRequestId_role_key"
  ON "Message" ("conversationId", "clientRequestId", "role")
  WHERE "clientRequestId" IS NOT NULL;

CREATE INDEX IF NOT EXISTS "Message_conversationId_id_idx" ON "Message" ("conversationId", "id");

COMMIT;
