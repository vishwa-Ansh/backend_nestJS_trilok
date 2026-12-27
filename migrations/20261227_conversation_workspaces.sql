BEGIN;

CREATE TABLE IF NOT EXISTS "ConversationWorkspace" (
  "conversationId" INTEGER PRIMARY KEY REFERENCES "Conversation"("id") ON DELETE CASCADE,
  "userId" INTEGER NOT NULL REFERENCES "User"("id") ON DELETE CASCADE,
  "workspaces" JSONB NOT NULL DEFAULT '[]'::jsonb,
  "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS "ConversationWorkspace_userId_idx" ON "ConversationWorkspace" ("userId");

COMMIT;
