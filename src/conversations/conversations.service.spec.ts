import { describe, expect, it, vi } from 'vitest';
import { NotFoundException } from '@nestjs/common';
import type { PrismaService } from '../prisma/prisma.service.js';
import { ConversationsService } from './conversations.service.js';
import type { ProjectsService } from '../projects/projects.service.js';

const projects = { assertOwned: vi.fn(), get: vi.fn() } as unknown as ProjectsService;

describe('ConversationsService ownership boundaries', () => {
  it('scopes conversation reads by both requested ID and authenticated owner', async () => {
    const query = {
      where: vi.fn().mockReturnThis(),
      include: vi.fn().mockReturnThis(),
      first: vi.fn().mockResolvedValue(null),
    };
    const prisma = { client: { orm: { public: { Conversation: query } } } } as unknown as PrismaService;
    const service = new ConversationsService(prisma, projects);

    await expect(service.get(202, '17')).rejects.toBeInstanceOf(NotFoundException);
    expect(query.where).toHaveBeenCalledWith({ id: 17, userId: 202 });
  });

  it('does not append messages when the requested account does not own the conversation', async () => {
    const conversation = {
      where: vi.fn().mockReturnThis(),
      first: vi.fn().mockResolvedValue(null),
    };
    const messageCreate = vi.fn();
    const tx = { orm: { public: { Conversation: conversation, Message: { create: messageCreate } } } };
    const prisma = { client: { transaction: vi.fn((callback: (tx: typeof tx) => unknown) => callback(tx)) } } as unknown as PrismaService;
    const service = new ConversationsService(prisma, projects);

    await expect(service.appendMessage(202, '17', { role: 'user', content: 'private' }))
      .rejects.toBeInstanceOf(NotFoundException);
    expect(conversation.where).toHaveBeenCalledWith({ id: 17, userId: 202 });
    expect(messageCreate).not.toHaveBeenCalled();
  });

  it('returns not found for malformed or guessed IDs before querying the database', async () => {
    const where = vi.fn();
    const prisma = { client: { orm: { public: { Conversation: { where } } } } } as unknown as PrismaService;
    const service = new ConversationsService(prisma, projects);

    await expect(service.get(202, 'not-an-id')).rejects.toBeInstanceOf(NotFoundException);
    expect(where).not.toHaveBeenCalled();
  });
});
