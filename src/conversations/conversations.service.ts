import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import type { ConversationMessageDto } from './conversation.dto.js';
import { ProjectsService } from '../projects/projects.service.js';

const MAX_CONVERSATIONS = 200;
const MAX_MESSAGES_PER_CONVERSATION = 1000;
const INTERRUPTED_RESPONSE_MARKER = '\u2063[TRILOK_RESPONSE_INCOMPLETE]';

export type PersistedContentBlock = { version: 1; id: string; type: string; data: Record<string, unknown> };
type MessageRow = { id: number; conversationId: number; role: string; content: string; contentBlocks: string; attachments: string; toolCalls: string; toolResults: string; metadata: string; status: string; createdAt: string; updatedAt: string; completedAt: string | null; clientRequestId: string | null };

function jsonValue(value: string | null | undefined, fallback: unknown) {
  if (!value) return fallback;
  try { return JSON.parse(value) as unknown; } catch { return fallback; }
}

function publicMessage(row: MessageRow) {
  return {
    id: String(row.id), conversationId: String(row.conversationId), role: row.role, content: row.content,
    contentBlocks: jsonValue(row.contentBlocks, []), attachments: jsonValue(row.attachments, []),
    toolCalls: jsonValue(row.toolCalls, []), toolResults: jsonValue(row.toolResults, []), metadata: jsonValue(row.metadata, {}),
    status: row.status, createdAt: row.createdAt, updatedAt: row.updatedAt, completedAt: row.completedAt,
  };
}

const CONTENT_BLOCK_TYPES = new Set(['TEXT', 'IMAGE', 'IMAGE_GALLERY', 'GENERATED_IMAGE', 'CODE', 'TABLE', 'CHART', 'CITATION', 'RESEARCH_RESULTS', 'ATTACHMENT', 'BROWSER_RESULT', 'TOOL_RESULT', 'ERROR']);

function isHttpUrl(value: unknown) {
  if (typeof value !== 'string' || value.length > 4_096) return false;
  try { const url = new URL(value); return (url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password; } catch { return false; }
}

function boundedToolValue(value: unknown) {
  const serialized = JSON.stringify(value ?? null);
  return Buffer.byteLength(serialized, 'utf8') <= 20_000 ? value ?? null : { truncated: true, preview: serialized.slice(0, 19_000) };
}

function validateContentBlocks(blocks: PersistedContentBlock[]) {
  if (!Array.isArray(blocks)) return [];
  const safe: PersistedContentBlock[] = [];
  let bytes = 0;
  for (const block of blocks.slice(0, 100)) {
    if (!block || block.version !== 1 || typeof block.id !== 'string' || !/^[\w:.-]{1,180}$/.test(block.id) || !CONTENT_BLOCK_TYPES.has(block.type) || !block.data || typeof block.data !== 'object' || Array.isArray(block.data)) continue;
    const encoded = JSON.stringify(block);
    bytes += Buffer.byteLength(encoded, 'utf8');
    if (bytes > 2 * 1024 * 1024) throw new BadRequestException('Structured message content exceeds the 2 MB limit.');
    if (block.type === 'CITATION' && (!isHttpUrl(block.data.url) || typeof block.data.title !== 'string')) continue;
    if ((block.type === 'IMAGE' || block.type === 'GENERATED_IMAGE') && block.data.imageUrl !== undefined && !isHttpUrl(block.data.imageUrl) && typeof block.data.assetRef !== 'string') continue;
    if (block.type === 'IMAGE_GALLERY') {
      if (!Array.isArray(block.data.items)) continue;
      const items = block.data.items.filter((item) => item && typeof item === 'object' && isHttpUrl((item as Record<string, unknown>).imageUrl) && isHttpUrl((item as Record<string, unknown>).sourceUrl));
      safe.push({ ...block, data: { ...block.data, items } });
      continue;
    }
    safe.push(block);
  }
  return safe;
}

@Injectable()
export class ConversationsService {
  constructor(private readonly prisma: PrismaService, private readonly projects: ProjectsService) {}

  private async projectIdsFor(userId: number) {
    const rows = await this.prisma.client.query(this.prisma.client.raw.sql`SELECT "conversationId", "projectId" FROM "ProjectConversation" WHERE "userId" = ${userId} ORDER BY "createdAt" DESC LIMIT 5000`.returnsRow({
      conversationId: { codecId: 'pg/int4@1', nullable: false },
      projectId: { codecId: 'pg/int4@1', nullable: false },
    }).build());
    return new Map(rows.map((row) => [row.conversationId, String(row.projectId)]));
  }

  private async projectIdFor(userId: number, conversationId: number) {
    const [row] = await this.prisma.client.query(this.prisma.client.raw.sql`SELECT "projectId" FROM "ProjectConversation" WHERE "userId" = ${userId} AND "conversationId" = ${conversationId} LIMIT 1`.returnsRow({
      projectId: { codecId: 'pg/int4@1', nullable: false },
    }).build());
    return row ? String(row.projectId) : undefined;
  }

  async list(userId: number) {
    const rows = await this.prisma.client.orm.public.Conversation
      .where({ userId })
      .select('id', 'title', 'model', 'createdAt', 'updatedAt')
      .orderBy([(conversation) => conversation.updatedAt.desc(), (conversation) => conversation.id.desc()])
      .limit(MAX_CONVERSATIONS)
      .all();
    const projectIds = await this.projectIdsFor(userId);
    return rows.map((row) => ({ ...row, title: row.title || 'New conversation', id: String(row.id), projectId: projectIds.get(row.id) }));
  }

  async search(userId: number, query: string) {
    const term = query.trim().slice(0, 100);
    if (!term) return [];
    const rows = await this.prisma.client.orm.public.Conversation
      .where({ userId })
      .where((conversation) => conversation.title.ilike(`%${term}%`))
      .select('id', 'title', 'model', 'createdAt', 'updatedAt')
      .orderBy([(conversation) => conversation.updatedAt.desc(), (conversation) => conversation.id.desc()])
      .limit(50)
      .all();
    return rows.map((row) => ({ ...row, title: row.title || 'New conversation', id: String(row.id) }));
  }

  async get(userId: number, id: string) {
    const conversationId = this.parseId(id);
    const row = await this.prisma.client.orm.public.Conversation
      .where({ id: conversationId, userId })
      .select('id', 'title', 'model', 'createdAt', 'updatedAt')
      .first();
    if (!row) throw new NotFoundException('Conversation not found.');
    const messages = await this.prisma.client.query(this.prisma.client.raw.sql`
      SELECT "id", "conversationId", "role", "content", "contentBlocks"::text AS "contentBlocks", "attachments"::text AS "attachments",
        "toolCalls"::text AS "toolCalls", "toolResults"::text AS "toolResults", "metadata"::text AS "metadata", "status",
        "createdAt"::text AS "createdAt", "updatedAt"::text AS "updatedAt", "completedAt"::text AS "completedAt", "clientRequestId"
      FROM "Message" WHERE "conversationId" = ${row.id} ORDER BY "id" ASC LIMIT ${MAX_MESSAGES_PER_CONVERSATION}
    `.returnsRow({
      id: { codecId: 'pg/int4@1', nullable: false }, conversationId: { codecId: 'pg/int4@1', nullable: false },
      role: { codecId: 'pg/text@1', nullable: false }, content: { codecId: 'pg/text@1', nullable: false },
      contentBlocks: { codecId: 'pg/text@1', nullable: false }, attachments: { codecId: 'pg/text@1', nullable: false },
      toolCalls: { codecId: 'pg/text@1', nullable: false }, toolResults: { codecId: 'pg/text@1', nullable: false }, metadata: { codecId: 'pg/text@1', nullable: false },
      status: { codecId: 'pg/text@1', nullable: false }, createdAt: { codecId: 'pg/text@1', nullable: false }, updatedAt: { codecId: 'pg/text@1', nullable: false },
      completedAt: { codecId: 'pg/text@1', nullable: true }, clientRequestId: { codecId: 'pg/text@1', nullable: true },
    }).build());
    return { ...row, title: row.title || 'New conversation', id: String(row.id), projectId: await this.projectIdFor(userId, row.id), messages: messages.map((message) => publicMessage(message as MessageRow)) };
  }

  async beginTurn(userId: number, id: string, clientRequestId: string, content: string) {
    const conversationId = this.parseId(id);
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(clientRequestId)) throw new BadRequestException('A valid client request ID is required.');
    return this.prisma.client.transaction(async (tx) => {
      const owned = await tx.query(tx.raw.sql`SELECT "id" FROM "Conversation" WHERE "id" = ${conversationId} AND "userId" = ${userId} FOR UPDATE`.returnsRow({ id: { codecId: 'pg/int4@1', nullable: false } }).build());
      if (!owned.length) throw new NotFoundException('Conversation not found.');
      const prior = await tx.query(tx.raw.sql`SELECT "id", "role" FROM "Message" WHERE "conversationId" = ${conversationId} AND "clientRequestId" = ${clientRequestId}`.returnsRow({ id: { codecId: 'pg/int4@1', nullable: false }, role: { codecId: 'pg/text@1', nullable: false } }).build());
      let generationAllowed = !prior.length;
      if (!prior.length) {
        const existing = await tx.orm.public.Message.where({ conversationId }).select('id').limit(MAX_MESSAGES_PER_CONVERSATION).all();
        if (existing.length + 2 > MAX_MESSAGES_PER_CONVERSATION) throw new BadRequestException('Conversation has reached its message limit.');
        await tx.execute(tx.raw.sql`INSERT INTO "Message" ("conversationId", "role", "content", "status", "clientRequestId", "completedAt") VALUES (${conversationId}, 'user', ${content.slice(0, 200_000)}, 'completed', ${clientRequestId}, now())`.affectedCount().build());
        await tx.execute(tx.raw.sql`INSERT INTO "Message" ("conversationId", "role", "content", "status", "metadata") VALUES (${conversationId}, 'assistant', '', 'pending', ${JSON.stringify({ requestId: clientRequestId })}::jsonb)`.affectedCount().build());
        await tx.orm.public.Conversation.where({ id: conversationId, userId }).update({ updatedAt: new Date().toISOString() });
      }
      const rows = await tx.query(tx.raw.sql`SELECT "id", "role", "status", "content", "contentBlocks"::text AS "contentBlocks" FROM "Message" WHERE "conversationId" = ${conversationId} AND (("clientRequestId" = ${clientRequestId} AND "role" = 'user') OR ("metadata"->>'requestId' = ${clientRequestId} AND "role" = 'assistant')) ORDER BY "id" ASC`.returnsRow({ id: { codecId: 'pg/int4@1', nullable: false }, role: { codecId: 'pg/text@1', nullable: false }, status: { codecId: 'pg/text@1', nullable: false }, content: { codecId: 'pg/text@1', nullable: false }, contentBlocks: { codecId: 'pg/text@1', nullable: false } }).build());
      const userMessage = rows.find((item) => item.role === 'user');
      let assistantMessage = rows.find((item) => item.role === 'assistant');
      if (!userMessage) throw new Error('The idempotent user message could not be loaded.');
      if (!assistantMessage) {
        await tx.execute(tx.raw.sql`INSERT INTO "Message" ("conversationId", "role", "content", "status", "metadata") VALUES (${conversationId}, 'assistant', '', 'pending', ${JSON.stringify({ requestId: clientRequestId })}::jsonb)`.affectedCount().build());
        const refreshed = await tx.query(tx.raw.sql`SELECT "id", "role", "status", "content", "contentBlocks"::text AS "contentBlocks" FROM "Message" WHERE "conversationId" = ${conversationId} AND "metadata"->>'requestId' = ${clientRequestId} AND "role" = 'assistant' ORDER BY "id" DESC LIMIT 1`.returnsRow({ id: { codecId: 'pg/int4@1', nullable: false }, role: { codecId: 'pg/text@1', nullable: false }, status: { codecId: 'pg/text@1', nullable: false }, content: { codecId: 'pg/text@1', nullable: false }, contentBlocks: { codecId: 'pg/text@1', nullable: false } }).build());
        assistantMessage = refreshed[0];
      }
      if (assistantMessage.status === 'interrupted' || assistantMessage.status === 'error' || assistantMessage.status === 'cancelled') {
        await tx.execute(tx.raw.sql`UPDATE "Message" SET "status" = 'pending', "content" = '', "contentBlocks" = '[]'::jsonb, "completedAt" = NULL, "updatedAt" = now() WHERE "id" = ${assistantMessage.id} AND "conversationId" = ${conversationId} AND "role" = 'assistant'`.affectedCount().build());
        assistantMessage = { ...assistantMessage, status: 'pending', content: '' };
        generationAllowed = true;
      }
      return { userMessageId: String(userMessage.id), assistantMessageId: String(assistantMessage.id), status: assistantMessage.status, content: assistantMessage.content, contentBlocks: jsonValue(assistantMessage.contentBlocks, []), generationAllowed };
    });
  }

  async finishMessage(userId: number, id: string, messageId: string, content: string, contentBlocks: PersistedContentBlock[], status: 'completed' | 'interrupted' | 'error' | 'cancelled' = 'completed', toolCalls: Array<Record<string, unknown>> = [], toolResults: Array<Record<string, unknown>> = []) {
    const conversationId = this.parseId(id);
    if (!/^[1-9]\d{0,9}$/.test(messageId)) throw new NotFoundException('Message not found.');
    const safeBlocks = validateContentBlocks(contentBlocks);
    return this.prisma.client.transaction(async (tx) => {
      const owned = await tx.orm.public.Conversation.where({ id: conversationId, userId }).select('id').first();
      if (!owned) throw new NotFoundException('Conversation not found.');
      const safeToolCalls = toolCalls.slice(0, 20).map((tool) => ({ ...tool, input: boundedToolValue(tool.input) }));
      const safeToolResults = toolResults.slice(0, 20).map((tool) => ({ ...tool, output: boundedToolValue(tool.output) }));
      const updated = await tx.query(tx.raw.sql`UPDATE "Message" SET "content" = ${content.slice(0, 200_000)}, "contentBlocks" = ${JSON.stringify(safeBlocks)}::jsonb, "toolCalls" = ${JSON.stringify(safeToolCalls)}::jsonb, "toolResults" = ${JSON.stringify(safeToolResults)}::jsonb, "status" = ${status}, "completedAt" = CASE WHEN ${status} = 'completed' THEN now() ELSE NULL END, "updatedAt" = now() WHERE "id" = ${Number(messageId)} AND "conversationId" = ${conversationId} AND "role" = 'assistant' RETURNING "id"`.returnsRow({ id: { codecId: 'pg/int4@1', nullable: false } }).build());
      if (!updated.length) throw new NotFoundException('Message not found.');
      await tx.orm.public.Conversation.where({ id: conversationId, userId }).update({ updatedAt: new Date().toISOString() });
      return { id: String(updated[0].id), conversationId: String(conversationId), role: 'assistant', content: content.slice(0, 200_000), contentBlocks: safeBlocks, status };
    });
  }

  async getWorkspaces(userId: number, id: string) {
    const conversationId = this.parseId(id);
    const rows = await this.prisma.client.query(this.prisma.client.raw.sql`SELECT "workspaces"::text AS "workspaces" FROM "ConversationWorkspace" WHERE "conversationId" = ${conversationId} AND "userId" = ${userId} LIMIT 1`.returnsRow({
      workspaces: { codecId: 'pg/text@1', nullable: false },
    }).build());
    if (!rows[0]) {
      const owned = await this.prisma.client.orm.public.Conversation.where({ id: conversationId, userId }).select('id').first();
      if (!owned) throw new NotFoundException('Conversation not found.');
      return { workspaces: [] };
    }
    return { workspaces: JSON.parse(rows[0].workspaces) as Array<{ messageId?: string; content: string; workspace: Record<string, unknown> }> };
  }

  async saveWorkspaces(userId: number, id: string, workspaces: Array<{ messageId?: string; content: string; workspace: Record<string, unknown> }>) {
    const conversationId = this.parseId(id);
    const previous = (await this.getWorkspaces(userId, id)).workspaces;
    const preservedWorkspaces = workspaces.map((workspace, index) => {
      if (workspace.messageId) return workspace;
      const match = previous.find((item) => item.messageId && item.content === workspace.content)
        ?? (previous.length === workspaces.length ? previous[index] : undefined);
      return match?.messageId ? { ...workspace, messageId: match.messageId } : workspace;
    });
    const serialized = JSON.stringify(preservedWorkspaces);
    if (Buffer.byteLength(serialized, 'utf8') > 12 * 1024 * 1024) throw new BadRequestException('Workspace data exceeds the 12 MB limit.');
    const owned = await this.prisma.client.orm.public.Conversation.where({ id: conversationId, userId }).select('id').first();
    if (!owned) throw new NotFoundException('Conversation not found.');
    await this.prisma.client.execute(this.prisma.client.raw.sql`INSERT INTO "ConversationWorkspace" ("conversationId", "userId", "workspaces", "updatedAt") VALUES (${conversationId}, ${userId}, ${serialized}::jsonb, now()) ON CONFLICT ("conversationId") DO UPDATE SET "userId" = EXCLUDED."userId", "workspaces" = EXCLUDED."workspaces", "updatedAt" = now()`.affectedCount().build());
    return { saved: true };
  }

  async create(userId: number, title: string, messages: ConversationMessageDto[] = [], projectId?: string) {
    const normalizedTitle = title.trim().slice(0, 160) || 'New conversation';
    if (messages.length > MAX_MESSAGES_PER_CONVERSATION) throw new BadRequestException('Conversation has too many messages.');
    if (projectId) await this.projects.assertOwned({ userId }, projectId);
    const created = await this.prisma.client.transaction(async (tx) => {
      const conversation = await tx.orm.public.Conversation.create({ userId, title: normalizedTitle, model: null });
      if (projectId) await tx.execute(tx.raw.sql`INSERT INTO "ProjectConversation" ("conversationId", "projectId", "userId") VALUES (${conversation.id}, ${Number(projectId)}, ${userId})`.affectedCount().build());
      for (const message of messages) {
        await tx.orm.public.Message.create({ conversationId: conversation.id, role: message.role, content: message.content });
      }
      return conversation;
    });
    return { ...created, id: String(created.id), projectId, messages: [] };
  }

  async moveToProject(userId: number, id: string, projectId: string | null) {
    const conversationId = this.parseId(id);
    const conversation = await this.prisma.client.orm.public.Conversation.where({ id: conversationId, userId }).first();
    if (!conversation) throw new NotFoundException('Conversation not found.');
    if (projectId !== null) await this.projects.assertOwned({ userId }, projectId);
    await this.prisma.client.transaction(async (tx) => {
      await tx.execute(tx.raw.sql`DELETE FROM "ProjectConversation" WHERE "conversationId" = ${conversationId} AND "userId" = ${userId}`.affectedCount().build());
      if (projectId !== null) await tx.execute(tx.raw.sql`INSERT INTO "ProjectConversation" ("conversationId", "projectId", "userId") VALUES (${conversationId}, ${Number(projectId)}, ${userId})`.affectedCount().build());
      await tx.orm.public.Conversation.where({ id: conversationId, userId }).update({ updatedAt: new Date().toISOString() });
    });
    return { id: String(conversationId), projectId };
  }

  async projectContext(userId: number, id: string) {
    const conversationId = this.parseId(id);
    const conversation = await this.prisma.client.orm.public.Conversation.where({ id: conversationId, userId }).select('id').first();
    if (!conversation) throw new NotFoundException('Conversation not found.');
    const projectId = await this.projectIdFor(userId, conversationId);
    if (!projectId) return undefined;
    const project = await this.projects.get({ userId }, projectId);
    return {
      name: project.name,
      instructions: project.instructions,
      documents: project.documents.map(({ name, content }) => ({ name, content: content ?? '' })),
    };
  }

  async rename(userId: number, id: string, title: string) {
    const conversationId = this.parseId(id);
    const normalizedTitle = title.trim().slice(0, 160);
    if (!normalizedTitle) throw new BadRequestException('Conversation title is required.');
    const updated = await this.prisma.client.orm.public.Conversation
      .where({ id: conversationId, userId })
      .update({ title: normalizedTitle });
    if (!updated) throw new NotFoundException('Conversation not found.');
    return { ...updated, id: String(updated.id) };
  }

  async remove(userId: number, id: string) {
    const conversationId = this.parseId(id);
    const deleted = await this.prisma.client.orm.public.Conversation
      .where({ id: conversationId, userId })
      .delete();
    if (!deleted) throw new NotFoundException('Conversation not found.');
    return { deleted: true };
  }

  async appendMessage(userId: number, id: string, message: ConversationMessageDto) {
    const conversationId = this.parseId(id);
    return this.prisma.client.transaction(async (tx) => {
      const owned = await tx.orm.public.Conversation.where({ id: conversationId, userId }).first();
      if (!owned) throw new NotFoundException('Conversation not found.');
      const existing = await tx.orm.public.Message.where({ conversationId }).select('id').limit(MAX_MESSAGES_PER_CONVERSATION).all();
      if (existing.length >= MAX_MESSAGES_PER_CONVERSATION) throw new BadRequestException('Conversation has reached its message limit.');
      const rows = message.clientRequestId
        ? await tx.query(tx.raw.sql`INSERT INTO "Message" ("conversationId", "role", "content", "clientRequestId", "status", "completedAt") VALUES (${conversationId}, ${message.role}, ${message.content.slice(0, 200_000)}, ${message.clientRequestId}, 'completed', now()) ON CONFLICT ("conversationId", "clientRequestId", "role") WHERE "clientRequestId" IS NOT NULL DO NOTHING RETURNING "id", "conversationId", "role", "content"`.returnsRow({ id: { codecId: 'pg/int4@1', nullable: false }, conversationId: { codecId: 'pg/int4@1', nullable: false }, role: { codecId: 'pg/text@1', nullable: false }, content: { codecId: 'pg/text@1', nullable: false } }).build())
        : [];
      let created = rows[0];
      if (!created && message.clientRequestId) {
        const existing = await tx.query(tx.raw.sql`SELECT "id", "conversationId", "role", "content" FROM "Message" WHERE "conversationId" = ${conversationId} AND "clientRequestId" = ${message.clientRequestId} AND "role" = ${message.role} LIMIT 1`.returnsRow({ id: { codecId: 'pg/int4@1', nullable: false }, conversationId: { codecId: 'pg/int4@1', nullable: false }, role: { codecId: 'pg/text@1', nullable: false }, content: { codecId: 'pg/text@1', nullable: false } }).build());
        created = existing[0];
      }
      if (!created) created = await tx.orm.public.Message.create({ conversationId, role: message.role, content: message.content });
      await tx.orm.public.Conversation.where({ id: conversationId, userId }).update({ updatedAt: new Date().toISOString() });
      return { ...created, id: String(created.id), conversationId: String(created.conversationId) };
    });
  }

  async findInterruptedAssistantMessage(userId: number, id: string, content: string) {
    const conversationId = this.parseId(id);
    const owned = await this.prisma.client.orm.public.Conversation.where({ id: conversationId, userId }).select('id').first();
    if (!owned) throw new NotFoundException('Conversation not found.');
    const row = await this.prisma.client.orm.public.Message
      .where({ conversationId, role: 'assistant', content: `${content}${INTERRUPTED_RESPONSE_MARKER}` })
      .select('id')
      .orderBy([(message) => message.id.desc()])
      .first();
    return row ? String(row.id) : undefined;
  }

  async updateAssistantMessage(userId: number, id: string, messageId: string, content: string) {
    const conversationId = this.parseId(id);
    if (!/^[1-9]\d{0,9}$/.test(messageId)) throw new NotFoundException('Message not found.');
    const parsedMessageId = Number(messageId);
    if (!Number.isSafeInteger(parsedMessageId)) throw new NotFoundException('Message not found.');
    return this.prisma.client.transaction(async (tx) => {
      const owned = await tx.orm.public.Conversation.where({ id: conversationId, userId }).select('id').first();
      if (!owned) throw new NotFoundException('Conversation not found.');
      const updated = await tx.orm.public.Message.where({ id: parsedMessageId, conversationId, role: 'assistant' }).update({ content });
      if (!updated) throw new NotFoundException('Message not found.');
      await tx.orm.public.Conversation.where({ id: conversationId, userId }).update({ updatedAt: new Date().toISOString() });
      return { id: String(updated.id), conversationId: String(updated.conversationId), role: updated.role, content: updated.content };
    });
  }

  private parseId(value: string) {
    if (!/^[1-9]\d{0,9}$/.test(value)) throw new NotFoundException('Conversation not found.');
    const id = Number(value);
    if (!Number.isSafeInteger(id)) throw new NotFoundException('Conversation not found.');
    return id;
  }
}
