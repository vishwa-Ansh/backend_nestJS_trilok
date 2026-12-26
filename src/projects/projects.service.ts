import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';

export type ProjectOwner = { userId: number } | { guestId: string };
export type ProjectDocument = { id: string; name: string; content?: string; createdAt: string; updatedAt: string };
export type ProjectRecord = {
  id: string;
  name: string;
  description: string;
  instructions: string;
  createdAt: string;
  updatedAt: string;
  documents: ProjectDocument[];
};

const projectColumns = {
  id: { codecId: 'pg/int4@1', nullable: false },
  name: { codecId: 'pg/text@1', nullable: false },
  description: { codecId: 'pg/text@1', nullable: false },
  instructions: { codecId: 'pg/text@1', nullable: false },
  createdAt: { codecId: 'pg/timestamptz-string@1', nullable: false },
  updatedAt: { codecId: 'pg/timestamptz-string@1', nullable: false },
} as const;

const documentColumns = {
  id: { codecId: 'pg/int4@1', nullable: false },
  projectId: { codecId: 'pg/int4@1', nullable: false },
  name: { codecId: 'pg/text@1', nullable: false },
  content: { codecId: 'pg/text@1', nullable: false },
  createdAt: { codecId: 'pg/timestamptz-string@1', nullable: false },
  updatedAt: { codecId: 'pg/timestamptz-string@1', nullable: false },
} as const;
const documentMetadataColumns = {
  id: { codecId: 'pg/int4@1', nullable: false },
  projectId: { codecId: 'pg/int4@1', nullable: false },
  name: { codecId: 'pg/text@1', nullable: false },
  createdAt: { codecId: 'pg/timestamptz-string@1', nullable: false },
  updatedAt: { codecId: 'pg/timestamptz-string@1', nullable: false },
} as const;

@Injectable()
export class ProjectsService {
  constructor(private readonly prisma: PrismaService) {}

  private get db() { return this.prisma.client; }

  async list(owner: ProjectOwner): Promise<ProjectRecord[]> {
    const rows = 'userId' in owner
      ? await this.db.query(this.db.raw.sql`SELECT "id", "name", "description", "instructions", "createdAt", "updatedAt" FROM "Project" WHERE "userId" = ${owner.userId} ORDER BY "updatedAt" DESC, "id" DESC LIMIT 100`.returnsRow(projectColumns).build())
      : await this.db.query(this.db.raw.sql`SELECT "id", "name", "description", "instructions", "createdAt", "updatedAt" FROM "Project" WHERE "guestId" = ${owner.guestId}::uuid ORDER BY "updatedAt" DESC, "id" DESC LIMIT 100`.returnsRow(projectColumns).build());
    return Promise.all(rows.map((row) => this.withDocuments(row, false)));
  }

  async get(owner: ProjectOwner, projectId: string): Promise<ProjectRecord> {
    const id = this.parseId(projectId);
    const row = await this.findOwned(owner, id);
    if (!row) throw new NotFoundException('Project not found.');
    return this.withDocuments(row, true);
  }

  async listConversations(owner: ProjectOwner, projectId: string) {
    const project = await this.get(owner, projectId);
    if (!('userId' in owner)) return [];
    const rows = await this.db.query(this.db.raw.sql`SELECT c."id", c."title", c."model", c."createdAt", c."updatedAt", pc."projectId" FROM "ProjectConversation" pc INNER JOIN "Conversation" c ON c."id" = pc."conversationId" AND c."userId" = pc."userId" WHERE pc."projectId" = ${Number(project.id)} AND pc."userId" = ${owner.userId} ORDER BY c."updatedAt" DESC, c."id" DESC LIMIT 200`.returnsRow({
      id: { codecId: 'pg/int4@1', nullable: false },
      title: { codecId: 'pg/text@1', nullable: true },
      model: { codecId: 'pg/text@1', nullable: true },
      createdAt: { codecId: 'pg/timestamptz-string@1', nullable: false },
      updatedAt: { codecId: 'pg/timestamptz-string@1', nullable: false },
      projectId: { codecId: 'pg/int4@1', nullable: false },
    }).build());
    return rows.map((row) => ({ ...row, id: String(row.id), title: row.title || 'New conversation', projectId: String(row.projectId) }));
  }

  async create(owner: ProjectOwner, input: { name: string; description?: string; instructions?: string }) {
    const name = input.name.trim().slice(0, 80);
    if (!name) throw new BadRequestException('Project name is required.');
    const description = (input.description ?? '').trim().slice(0, 240);
    const instructions = (input.instructions ?? '').trim().slice(0, 5000);
    const query = 'userId' in owner
      ? this.db.raw.sql`INSERT INTO "Project" ("userId", "name", "description", "instructions") VALUES (${owner.userId}, ${name}, ${description}, ${instructions}) RETURNING "id", "name", "description", "instructions", "createdAt", "updatedAt"`.returnsRow(projectColumns).build()
      : this.db.raw.sql`INSERT INTO "Project" ("guestId", "name", "description", "instructions") VALUES (${owner.guestId}::uuid, ${name}, ${description}, ${instructions}) RETURNING "id", "name", "description", "instructions", "createdAt", "updatedAt"`.returnsRow(projectColumns).build();
    const [row] = await this.db.query(query);
    if (!row) throw new Error('Project insert returned no row.');
    return { ...row, id: String(row.id), documents: [] } as ProjectRecord;
  }

  async update(owner: ProjectOwner, projectId: string, input: { name: string; description?: string; instructions?: string }) {
    const id = this.parseId(projectId);
    const name = input.name.trim().slice(0, 80);
    if (!name) throw new BadRequestException('Project name is required.');
    const description = (input.description ?? '').trim().slice(0, 240);
    const instructions = (input.instructions ?? '').trim().slice(0, 5000);
    const query = 'userId' in owner
      ? this.db.raw.sql`UPDATE "Project" SET "name" = ${name}, "description" = ${description}, "instructions" = ${instructions}, "updatedAt" = now() WHERE "id" = ${id} AND "userId" = ${owner.userId} RETURNING "id", "name", "description", "instructions", "createdAt", "updatedAt"`.returnsRow(projectColumns).build()
      : this.db.raw.sql`UPDATE "Project" SET "name" = ${name}, "description" = ${description}, "instructions" = ${instructions}, "updatedAt" = now() WHERE "id" = ${id} AND "guestId" = ${owner.guestId}::uuid RETURNING "id", "name", "description", "instructions", "createdAt", "updatedAt"`.returnsRow(projectColumns).build();
    const [row] = await this.db.query(query);
    if (!row) throw new NotFoundException('Project not found.');
    return this.withDocuments(row, true);
  }

  async remove(owner: ProjectOwner, projectId: string) {
    const id = this.parseId(projectId);
    const query = 'userId' in owner
      ? this.db.raw.sql`DELETE FROM "Project" WHERE "id" = ${id} AND "userId" = ${owner.userId} RETURNING "id"`.returnsRow({ id: { codecId: 'pg/int4@1', nullable: false } }).build()
      : this.db.raw.sql`DELETE FROM "Project" WHERE "id" = ${id} AND "guestId" = ${owner.guestId}::uuid RETURNING "id"`.returnsRow({ id: { codecId: 'pg/int4@1', nullable: false } }).build();
    const [row] = await this.db.query(query);
    if (!row) throw new NotFoundException('Project not found.');
    return { deleted: true };
  }

  async addDocument(owner: ProjectOwner, projectId: string, input: { name: string; content: string }) {
    const project = await this.get(owner, projectId);
    const name = input.name.trim().slice(0, 160);
    const content = input.content.trim().slice(0, 40_000);
    if (!name || !content) throw new BadRequestException('A document name and content are required.');
    const [row] = await this.db.query(this.db.raw.sql`INSERT INTO "ProjectDocument" ("projectId", "name", "content") VALUES (${Number(project.id)}, ${name}, ${content}) RETURNING "id", "projectId", "name", "content", "createdAt", "updatedAt"`.returnsRow(documentColumns).build());
    if (!row) throw new Error('Project document insert returned no row.');
    await this.touch(Number(project.id));
    return { ...row, id: String(row.id), projectId: String(row.projectId) };
  }

  async removeDocument(owner: ProjectOwner, projectId: string, documentId: string) {
    const project = await this.get(owner, projectId);
    const id = this.parseId(documentId);
    const [row] = await this.db.query(this.db.raw.sql`DELETE FROM "ProjectDocument" WHERE "id" = ${id} AND "projectId" = ${Number(project.id)} RETURNING "id"`.returnsRow({ id: { codecId: 'pg/int4@1', nullable: false } }).build());
    if (!row) throw new NotFoundException('Project document not found.');
    await this.touch(Number(project.id));
    return { deleted: true };
  }

  async assertOwned(owner: ProjectOwner, projectId: string) {
    const project = await this.findOwned(owner, this.parseId(projectId));
    if (!project) throw new NotFoundException('Project not found.');
    return project;
  }

  private async findOwned(owner: ProjectOwner, id: number) {
    const query = 'userId' in owner
      ? this.db.raw.sql`SELECT "id", "name", "description", "instructions", "createdAt", "updatedAt" FROM "Project" WHERE "id" = ${id} AND "userId" = ${owner.userId} LIMIT 1`.returnsRow(projectColumns).build()
      : this.db.raw.sql`SELECT "id", "name", "description", "instructions", "createdAt", "updatedAt" FROM "Project" WHERE "id" = ${id} AND "guestId" = ${owner.guestId}::uuid LIMIT 1`.returnsRow(projectColumns).build();
    const [row] = await this.db.query(query);
    return row;
  }

  private async withDocuments(row: { id: number; name: string; description: string; instructions: string; createdAt: string; updatedAt: string }, includeContent: boolean): Promise<ProjectRecord> {
    const documents = includeContent
      ? await this.db.query(this.db.raw.sql`SELECT "id", "projectId", "name", "content", "createdAt", "updatedAt" FROM "ProjectDocument" WHERE "projectId" = ${row.id} ORDER BY "createdAt" ASC, "id" ASC LIMIT 10`.returnsRow(documentColumns).build())
      : await this.db.query(this.db.raw.sql`SELECT "id", "projectId", "name", "createdAt", "updatedAt" FROM "ProjectDocument" WHERE "projectId" = ${row.id} ORDER BY "createdAt" ASC, "id" ASC LIMIT 10`.returnsRow(documentMetadataColumns).build());
    return {
      ...row,
      id: String(row.id),
      documents: documents.map((document) => ({ ...document, id: String(document.id) , projectId: String(document.projectId) })),
    };
  }

  private async touch(id: number) {
    await this.db.execute(this.db.raw.sql`UPDATE "Project" SET "updatedAt" = now() WHERE "id" = ${id}`.affectedCount().build());
  }

  private parseId(value: string) {
    if (!/^[1-9]\d{0,9}$/.test(value)) throw new NotFoundException('Project not found.');
    const id = Number(value);
    if (!Number.isSafeInteger(id)) throw new NotFoundException('Project not found.');
    return id;
  }
}
