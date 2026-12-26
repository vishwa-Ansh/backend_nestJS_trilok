BEGIN;

CREATE TABLE IF NOT EXISTS "Project" (
  "id" SERIAL PRIMARY KEY,
  "userId" INTEGER REFERENCES "User"("id") ON DELETE CASCADE,
  "guestId" UUID,
  "name" TEXT NOT NULL,
  "description" TEXT NOT NULL DEFAULT '',
  "instructions" TEXT NOT NULL DEFAULT '',
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT now(),
  "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT "Project_exactly_one_owner" CHECK (("userId" IS NOT NULL) <> ("guestId" IS NOT NULL)),
  CONSTRAINT "Project_id_userId_key" UNIQUE ("id", "userId")
);

CREATE INDEX IF NOT EXISTS "Project_userId_updatedAt_idx" ON "Project" ("userId", "updatedAt" DESC);
CREATE INDEX IF NOT EXISTS "Project_guestId_updatedAt_idx" ON "Project" ("guestId", "updatedAt" DESC);

CREATE TABLE IF NOT EXISTS "ProjectDocument" (
  "id" SERIAL PRIMARY KEY,
  "projectId" INTEGER NOT NULL REFERENCES "Project"("id") ON DELETE CASCADE,
  "name" TEXT NOT NULL,
  "content" TEXT NOT NULL,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT now(),
  "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS "ProjectDocument_projectId_createdAt_idx" ON "ProjectDocument" ("projectId", "createdAt");

CREATE UNIQUE INDEX IF NOT EXISTS "Conversation_id_userId_key" ON "Conversation" ("id", "userId");

CREATE TABLE IF NOT EXISTS "ProjectConversation" (
  "conversationId" INTEGER PRIMARY KEY,
  "projectId" INTEGER NOT NULL,
  "userId" INTEGER NOT NULL,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT "ProjectConversation_project_owner_fkey"
    FOREIGN KEY ("projectId", "userId") REFERENCES "Project"("id", "userId") ON DELETE CASCADE,
  CONSTRAINT "ProjectConversation_conversation_owner_fkey"
    FOREIGN KEY ("conversationId", "userId") REFERENCES "Conversation"("id", "userId") ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS "ProjectConversation_projectId_createdAt_idx" ON "ProjectConversation" ("projectId", "createdAt");
CREATE INDEX IF NOT EXISTS "ProjectConversation_userId_idx" ON "ProjectConversation" ("userId");

COMMIT;
