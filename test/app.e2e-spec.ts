import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import cookieParser from 'cookie-parser';
import { App } from 'supertest/types.js';
import jwt from 'jsonwebtoken';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { AppModule } from './../src/app.module.js';
import { DeveloperTaskHistoryService } from '../src/agent-engine/developer-task-history.service.js';

describe('AppController (e2e)', () => {
  let app: INestApplication<App>;
  let taskDirectory = '';
  let previousTaskDirectory: string | undefined;
  let previousJwtSecret: string | undefined;

  beforeEach(async () => {
    previousTaskDirectory = process.env.UGRONITH_TASK_HISTORY_DIR;
    previousJwtSecret = process.env.JWT_SECRET;
    taskDirectory = await mkdtemp(join(tmpdir(), 'Ugronith-task-e2e-'));
    process.env.UGRONITH_TASK_HISTORY_DIR = taskDirectory;
    process.env.JWT_SECRET = 'task-history-e2e-secret';
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    app.use(cookieParser());
    await app.init();
  });

  it('/ (GET)', () => {
    return request(app.getHttpServer())
      .get('/')
      .expect(200)
      .expect('hello Ugronith');
  });

  it('restores saved task links only for the owning account', async () => {
    const taskId = randomUUID();
    const history = app.get(DeveloperTaskHistoryService);
    await history.begin(taskId, taskId, undefined, { conversationId: '42', messageId: '91', userId: 7 });
    await history.record(taskId, 'task.started');
    await history.record(taskId, 'task.completed');
    const ownerToken = jwt.sign({ userId: 7 }, 'task-history-e2e-secret', { algorithm: 'HS256' });
    const otherToken = jwt.sign({ userId: 8 }, 'task-history-e2e-secret', { algorithm: 'HS256' });

    const ownerTasks = await request(app.getHttpServer()).get('/developer/conversations/42/tasks').set('Cookie', `token=${ownerToken}`).expect(200);
    expect(ownerTasks.body.tasks).toMatchObject([{ taskId, sessionId: taskId, messageId: '91', status: 'completed' }]);
    const otherTasks = await request(app.getHttpServer()).get('/developer/conversations/42/tasks').set('Cookie', `token=${otherToken}`).expect(200);
    expect(otherTasks.body.tasks).toEqual([]);
    await request(app.getHttpServer()).get(`/developer/tasks/${taskId}/events?sessionId=${taskId}`).set('Cookie', `token=${otherToken}`).expect(404);
  });

  it('requires authentication to restore saved conversation task links', async () => {
    await request(app.getHttpServer()).get('/developer/conversations/42/tasks').expect(401);
  });

  afterEach(async () => {
    await app.close();
    if (taskDirectory) await rm(taskDirectory, { recursive: true, force: true });
    if (previousTaskDirectory === undefined) delete process.env.UGRONITH_TASK_HISTORY_DIR;
    else process.env.UGRONITH_TASK_HISTORY_DIR = previousTaskDirectory;
    if (previousJwtSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = previousJwtSecret;
  });
});
