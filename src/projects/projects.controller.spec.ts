import { describe, expect, it, vi } from 'vitest';
import { ProjectsController } from './projects.controller.js';
import type { ProjectsService } from './projects.service.js';
import type { ConversationIdentityService } from '../conversations/conversation-identity.service.js';

describe('ProjectsController owner resolution', () => {
  it('uses the verified user on the request and ignores caller-supplied owner fields', async () => {
    const list = vi.fn().mockResolvedValue([]);
    const projects = { list } as unknown as ProjectsService;
    const identity = { resolve: vi.fn() } as unknown as ConversationIdentityService;
    const controller = new ProjectsController(projects, identity);

    await controller.list({ user: { userId: 42 }, body: { userId: 7 } } as never, {} as never);

    expect(list).toHaveBeenCalledWith({ userId: 42 });
    expect(identity.resolve).not.toHaveBeenCalled();
  });

  it('uses the signed guest identity rather than a guestId from the request body', async () => {
    const list = vi.fn().mockResolvedValue([]);
    const projects = { list } as unknown as ProjectsService;
    const identity = { resolve: vi.fn().mockReturnValue({ type: 'guest', guestId: 'signed-guest-session' }) } as unknown as ConversationIdentityService;
    const controller = new ProjectsController(projects, identity);

    await controller.list({ body: { guestId: 'attacker-selected-id' } } as never, {} as never);

    expect(list).toHaveBeenCalledWith({ guestId: 'signed-guest-session' });
  });
});
