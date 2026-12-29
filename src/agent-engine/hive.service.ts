import { ConflictException, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { DEFAULT_HIVE_CONFIG, type HiveAgent, type HiveAgentStatus, type HiveConfig } from './hive.types.js';
import type { UpdateHiveConfigDto } from './hive.dto.js';

type HiveState = { config: HiveConfig; agents: HiveAgent[]; events: Array<Record<string, unknown>> };
const allowedTransitions: Record<HiveAgentStatus, HiveAgentStatus[]> = {
  CREATED: ['INITIALIZING', 'FAILED', 'ARCHIVED'], INITIALIZING: ['ACTIVE', 'FAILED', 'SUSPENDED'], ACTIVE: ['BUSY', 'IDLE', 'EVALUATING', 'SUSPENDED', 'FAILED', 'ARCHIVED'],
  BUSY: ['ACTIVE', 'IDLE', 'EVALUATING', 'SUSPENDED', 'FAILED'], IDLE: ['ACTIVE', 'BUSY', 'EVALUATING', 'SUSPENDED', 'ARCHIVED'],
  EVALUATING: ['ACTIVE', 'PROMOTED', 'DEMOTED', 'FAILED'], PROMOTED: ['ACTIVE', 'SUSPENDED', 'ARCHIVED'], DEMOTED: ['ACTIVE', 'SUSPENDED', 'ARCHIVED'],
  FAILED: ['INITIALIZING', 'ARCHIVED'], SUSPENDED: ['ACTIVE', 'ARCHIVED'], ARCHIVED: [],
};

@Injectable()
export class HiveService {
  private readonly root = resolve(process.env.UGRONITH_HIVE_STATE_DIR?.trim() || join(process.cwd(), '.ugronith', 'hive'));
  private readonly userLocks = new Map<number, Promise<void>>();

  async getState(userId: number): Promise<HiveState> {
    try {
      const data = JSON.parse(await readFile(this.file(userId), 'utf8')) as Partial<HiveState>;
      return { config: { ...DEFAULT_HIVE_CONFIG, ...data.config, enabled: data.config?.enabled === true }, agents: Array.isArray(data.agents) ? data.agents : [], events: Array.isArray(data.events) ? data.events : [] };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new ServiceUnavailableException('Hive state could not be loaded safely.');
      return { config: { ...DEFAULT_HIVE_CONFIG }, agents: [], events: [] };
    }
  }

  async updateConfig(userId: number, update: UpdateHiveConfigDto) {
    return this.withUserLock(userId, async () => {
      const state = await this.getState(userId);
      const config = { ...state.config, ...update, developer_mode_required: true as const };
      if (config.max_parent_agents + config.max_worker_agents > config.max_agents) throw new ConflictException('Parent and worker limits cannot exceed the total agent limit.');
      if (config.max_concurrent_agents > config.max_agents) throw new ConflictException('Concurrent agents cannot exceed the total agent limit.');
      await this.save(userId, { ...state, config });
      return config;
    });
  }

  async setEnabled(userId: number, enabled: boolean) {
    return this.updateConfig(userId, { enabled });
  }

  async createAgent(userId: number, input: { name: string; role: 'SUPERVISOR' | 'WORKER'; description: string; capabilities?: string[]; parentId?: string }) {
    return this.withUserLock(userId, async () => {
      const state = await this.getState(userId);
      if (!state.config.enabled) throw new ConflictException('Enable Hive before creating agents.');
      const active = state.agents.filter((agent) => agent.status !== 'ARCHIVED');
      if (active.length >= state.config.max_agents) throw new ConflictException('Hive agent limit reached.');
      if (input.role === 'SUPERVISOR' && active.filter((agent) => agent.role === 'SUPERVISOR').length >= state.config.max_parent_agents) throw new ConflictException('Hive supervisor limit reached.');
      if (input.role === 'WORKER' && active.filter((agent) => agent.role === 'WORKER').length >= state.config.max_worker_agents) throw new ConflictException('Hive worker limit reached.');
      const parent = input.parentId ? active.find((agent) => agent.id === input.parentId && agent.role === 'SUPERVISOR') : undefined;
      if (input.parentId && !parent) throw new ConflictException('The selected parent supervisor is unavailable.');
      if (input.role === 'SUPERVISOR' && input.parentId) throw new ConflictException('Supervisors cannot be nested beyond the configured hierarchy.');
      const now = new Date().toISOString();
      const agent: HiveAgent = { id: randomUUID(), name: input.name, role: input.role, description: input.description, capabilities: input.capabilities ?? [], parentId: parent?.id ?? null, status: 'CREATED', assignedTasks: [], createdAt: now, lastActivityAt: now, performanceHistory: [] };
      state.agents.push(agent);
      this.event(state, 'agent.created', { agentId: agent.id, role: agent.role });
      await this.save(userId, state);
      return agent;
    });
  }

  async transition(userId: number, agentId: string, status: HiveAgentStatus) {
    return this.withUserLock(userId, async () => {
      const state = await this.getState(userId);
      const agent = state.agents.find((entry) => entry.id === agentId);
      if (!agent) throw new NotFoundException('Hive agent not found.');
      if (!allowedTransitions[agent.status].includes(status)) throw new ConflictException(`Invalid Hive agent transition: ${agent.status} to ${status}.`);
      agent.status = status;
      agent.lastActivityAt = new Date().toISOString();
      this.event(state, `agent.${status.toLowerCase()}`, { agentId });
      await this.save(userId, state);
      return agent;
    });
  }

  async hierarchy(userId: number) {
    const state = await this.getState(userId);
    const supervisors = state.agents.filter((agent) => agent.role === 'SUPERVISOR' && agent.status !== 'ARCHIVED');
    return { master: { id: 'master', name: 'Hive Master', role: 'MASTER', status: 'IDLE' }, parents: supervisors.map((parent) => ({ ...parent, workers: state.agents.filter((worker) => worker.parentId === parent.id && worker.status !== 'ARCHIVED') })), unassignedWorkers: state.agents.filter((agent) => agent.role === 'WORKER' && !agent.parentId && agent.status !== 'ARCHIVED') };
  }

  evaluate(metrics: { quality: number; completion: number; accuracy: number; efficiency: number; resourceEfficiency: number }) {
    const values = Object.values(metrics);
    if (values.some((value) => !Number.isFinite(value) || value < 0 || value > 100)) throw new ConflictException('Performance metrics must be normalized from 0 to 100.');
    return Number((0.35 * metrics.quality + 0.20 * metrics.completion + 0.20 * metrics.accuracy + 0.15 * metrics.efficiency + 0.10 * metrics.resourceEfficiency).toFixed(2));
  }

  private event(state: HiveState, type: string, values: Record<string, unknown>) {
    state.events.push({ type, timestamp: new Date().toISOString(), ...values });
    if (state.events.length > 1000) state.events.splice(0, state.events.length - 1000);
  }
  private file(userId: number) { return join(this.root, `${userId}.json`); }
  private async withUserLock<T>(userId: number, operation: () => Promise<T>): Promise<T> {
    const previous = this.userLocks.get(userId) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolveLock) => { release = resolveLock; });
    this.userLocks.set(userId, current);
    await previous;
    try { return await operation(); }
    finally {
      release();
      if (this.userLocks.get(userId) === current) this.userLocks.delete(userId);
    }
  }
  private async save(userId: number, state: HiveState) {
    const destination = this.file(userId);
    await mkdir(dirname(destination), { recursive: true });
    const temporary = `${destination}.${randomUUID()}.tmp`;
    await writeFile(temporary, JSON.stringify(state), { encoding: 'utf8', mode: 0o600 });
    try {
      await rename(temporary, destination);
    } catch (error) {
      if (!['EPERM', 'EEXIST'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
      const backup = `${destination}.${randomUUID()}.bak`;
      await rename(destination, backup);
      try {
        await rename(temporary, destination);
        await unlink(backup).catch(() => undefined);
      } catch (replacementError) {
        await rename(backup, destination).catch(() => undefined);
        throw replacementError;
      }
    }
  }
}

