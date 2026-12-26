import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import type { ConversationMessageDto } from './conversation.dto.js';
import { ProjectsService } from '../projects/projects.service.js';

const MAX_CONVERSATIONS = 200;
const MAX_MESSAGES_PER_CONVERSATION = 1000;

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
      .include('messages', (messages) => messages
        .select('id', 'role', 'content', 'createdAt')
        .orderBy([(message) => message.createdAt.asc(), (message) => message.id.asc()])
        .limit(MAX_MESSAGES_PER_CONVERSATION))
      .first();
    if (!row) throw new NotFoundException('Conversation not found.');
    return { ...row, title: row.title || 'New conversation', id: String(row.id), projectId: await this.projectIdFor(userId, row.id), messages: row.messages.map((message) => ({ ...message, id: String(message.id) })) };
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
      const created = await tx.orm.public.Message.create({ conversationId, role: message.role, content: message.content });
      await tx.orm.public.Conversation.where({ id: conversationId, userId }).update({ updatedAt: new Date().toISOString() });
      return { ...created, id: String(created.id), conversationId: String(created.conversationId) };
    });
  }

  private parseId(value: string) {
    if (!/^[1-9]\d{0,9}$/.test(value)) throw new NotFoundException('Conversation not found.');
    const id = Number(value);
    if (!Number.isSafeInteger(id)) throw new NotFoundException('Conversation not found.');
    return id;
  }
}
