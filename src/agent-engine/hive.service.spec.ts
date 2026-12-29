import { afterEach, describe, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ConflictException } from '@nestjs/common';
import { HiveService } from './hive.service.js';

describe('HiveService', () => {
  const roots: string[] = [];
  afterEach(async () => { await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });
  async function service() {
    const root = await mkdtemp(join(tmpdir(), 'ugronith-hive-'));
    roots.push(root);
    process.env.UGRONITH_HIVE_STATE_DIR = root;
    return new HiveService();
  }

  it('starts disabled and scopes state by authenticated user', async () => {
    const hive = await service();
    expect((await hive.getState(1)).config.enabled).toBe(false);
    await hive.updateConfig(1, { max_worker_agents: 2 });
    await hive.setEnabled(1, true);
    expect((await hive.getState(1)).config.enabled).toBe(true);
    expect((await hive.getState(2)).config.enabled).toBe(false);
  });

  it('serializes concurrent account updates without losing either setting', async () => {
    const hive = await service();
    await Promise.all([
      hive.updateConfig(44, { max_execution_time: 300 }),
      hive.updateConfig(44, { max_token_budget: 24000 }),
    ]);
    const { config } = await hive.getState(44);
    expect(config.max_execution_time).toBe(300);
    expect(config.max_token_budget).toBe(24000);
  });

  it('rejects unsafe resource configuration and agent counts', async () => {
    const hive = await service();
    await expect(hive.updateConfig(1, { max_agents: 2 })).rejects.toBeInstanceOf(ConflictException);
    await hive.updateConfig(1, { max_worker_agents: 2 });
    await hive.setEnabled(1, true);
    for (let index = 0; index < 2; index += 1) await hive.createAgent(1, { name: `worker-${index}`, role: 'WORKER', description: 'test worker' });
    await expect(hive.createAgent(1, { name: 'worker-extra', role: 'WORKER', description: 'extra worker' })).rejects.toBeInstanceOf(ConflictException);
  });

  it('validates lifecycle transitions and persists hierarchy', async () => {
    const hive = await service();
    await hive.setEnabled(3, true);
    const parent = await hive.createAgent(3, { name: 'Supervisor', role: 'SUPERVISOR', description: 'review work' });
    const worker = await hive.createAgent(3, { name: 'Worker', role: 'WORKER', description: 'do work', parentId: parent.id });
    await expect(hive.transition(3, worker.id, 'PROMOTED')).rejects.toBeInstanceOf(ConflictException);
    await hive.transition(3, worker.id, 'INITIALIZING');
    await hive.transition(3, worker.id, 'ACTIVE');
    expect((await hive.hierarchy(3)).parents[0]?.workers[0]?.status).toBe('ACTIVE');
  });

  it('uses the specified weighted score and rejects non-normalized metrics', async () => {
    const hive = await service();
    expect(hive.evaluate({ quality: 100, completion: 80, accuracy: 60, efficiency: 40, resourceEfficiency: 20 })).toBe(71);
    expect(() => hive.evaluate({ quality: 101, completion: 80, accuracy: 60, efficiency: 40, resourceEfficiency: 20 })).toThrow(ConflictException);
  });
});

