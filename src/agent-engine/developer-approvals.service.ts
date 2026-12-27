import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { DeveloperApprovalEvent } from './repository-tools.service.js';

type PendingApproval = { resolve: (approved: boolean) => void; timer: ReturnType<typeof setTimeout>; userId?: number; signal?: AbortSignal; onAbort?: () => void };

@Injectable()
export class DeveloperApprovalsService {
  private readonly pending = new Map<string, PendingApproval>();

  request(event: Omit<DeveloperApprovalEvent, 'type' | 'requestId'>, signal?: AbortSignal, emit?: (event: DeveloperApprovalEvent) => void, userId?: number): Promise<boolean> {
    if (signal?.aborted) return Promise.resolve(false);
    const requestId = randomUUID();
    const approvalEvent: DeveloperApprovalEvent = { ...event, type: 'approval_required', requestId };
    return new Promise((resolve) => {
      const finish = (approved: boolean) => {
        const pending = this.pending.get(requestId);
        if (!pending) return;
        clearTimeout(pending.timer);
        if (pending.signal && pending.onAbort) pending.signal.removeEventListener('abort', pending.onAbort);
        this.pending.delete(requestId);
        resolve(approved);
      };
      const timer = setTimeout(() => finish(false), 120_000);
      const onAbort = () => finish(false);
      this.pending.set(requestId, { resolve: finish, timer, signal, onAbort, userId });
      signal?.addEventListener('abort', onAbort, { once: true });
      emit?.(approvalEvent);
    });
  }

  resolve(requestId: string, approved: boolean, userId?: number) {
    const pending = this.pending.get(requestId);
    if (!pending || pending.userId !== userId) return false;
    pending.resolve(approved);
    return true;
  }
}
