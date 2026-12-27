import { BadRequestException, Injectable, NotFoundException, OnModuleInit } from '@nestjs/common';
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, readdir, realpath, rename, rm, stat, unlink, writeFile } from 'node:fs/promises';
import { basename, dirname, extname, isAbsolute, relative, resolve, sep } from 'node:path';

export type DeveloperApprovalEvent = {
  type: 'approval_required';
  requestId: string;
  operation: string;
  summary: string;
  diff?: string;
  path?: string;
};
export type DeveloperChangeEvent = { type: 'change_applied'; changeId: string; operation: string; path: string };
export type DeveloperWorkspaceActivityEvent = { type: 'workspace_activity'; label: string; path?: string };
export type DeveloperStreamEvent = DeveloperApprovalEvent | DeveloperChangeEvent | DeveloperWorkspaceActivityEvent;

export type DeveloperToolResult = { ok: boolean; result?: unknown; error?: string };

type ChangeRecord = {
  id: string;
  sessionId: string;
  workspaceRoot: string;
  operation: 'create_file' | 'edit_file' | 'delete_file' | 'rename_file';
  path: string;
  targetPath?: string;
  before: string | null;
  after: string | null;
  expectedCurrentHash: string | null;
  createdAt: string;
};

const SKIP_DIRECTORIES = new Set(['.git', '.next', '.turbo', 'node_modules', 'dist', 'build', 'coverage', 'vendor', '.gradle', '.expo']);
const TEXT_EXTENSIONS = new Set(['.c', '.cc', '.cpp', '.cs', '.css', '.go', '.h', '.html', '.java', '.js', '.json', '.jsx', '.md', '.mjs', '.php', '.prisma', '.py', '.rb', '.rs', '.sql', '.svelte', '.toml', '.ts', '.tsx', '.vue', '.xml', '.yaml', '.yml']);
const MAX_FILE_BYTES = 100_000;

@Injectable()
export class RepositoryToolsService implements OnModuleInit {
  private readonly changes: ChangeRecord[] = [];
  private readonly workspaceRoots = new Map<string, { root: string; lastUsed: number; userId?: number }>();
  private readonly connectionRequests = new Map<string, { sessionId: string; userId?: number; createdAt: number }>();
  private readonly workspaceContext = new AsyncLocalStorage<string>();
  private readonly changeHistoryFile = resolve(process.env.UGRONITH_CHANGE_HISTORY_FILE?.trim() || resolve(process.cwd(), '.ugronith', 'file-changes.json'));
  private changePersistence: Promise<void> = Promise.resolve();

  async onModuleInit() {
    try {
      const saved = JSON.parse(await readFile(this.changeHistoryFile, 'utf8')) as unknown;
      if (Array.isArray(saved)) this.changes.push(...saved.filter((item): item is ChangeRecord => this.isChangeRecord(item)).slice(-100));
    } catch { /* No history exists on first run or the saved file was incomplete. */ }
  }

  async context(sessionId?: string) {
    return this.withWorkspace(sessionId, async () => {
      const root = await this.getRoot();
      return { available: true, projectName: basename(root), connectionType: this.workspaceContext.getStore() || this.workspaceRoots.has('default') ? 'vscode' : 'backend', root: '.', tools: ['list_files', 'read_file', 'search_files', 'get_project_structure', 'create_file', 'edit_file', 'delete_file', 'rename_file', 'undo_change'] };
    });
  }

  async selectWorkspaceRoot(path: string, sessionId = 'default', connectionRequestId?: string, userId?: number) {
    let root: string;
    try { root = await realpath(resolve(path)); }
    catch { throw new BadRequestException('The selected VS Code workspace directory could not be opened.'); }
    if (!(await stat(root)).isDirectory()) throw new BadRequestException('The selected VS Code workspace path is not a directory.');
    this.workspaceRoots.set(sessionId, { root, lastUsed: Date.now(), userId });
    if (connectionRequestId) {
      const now = Date.now();
      for (const [id, request] of this.connectionRequests) if (now - request.createdAt > 120_000) this.connectionRequests.delete(id);
      this.connectionRequests.set(connectionRequestId, { sessionId, userId, createdAt: now });
    }
    if (this.workspaceRoots.size > 32) {
      const oldest = [...this.workspaceRoots.entries()].filter(([id]) => id !== 'default').sort((a, b) => a[1].lastUsed - b[1].lastUsed)[0];
      if (oldest) this.workspaceRoots.delete(oldest[0]);
    }
    return { available: true, projectName: basename(root), root: '.' };
  }

  listConnectedWorkspaces(userId?: number) {
    const activeAfter = Date.now() - 120_000;
    return [...this.workspaceRoots.entries()]
      .filter(([sessionId, workspace]) => sessionId !== 'default' && workspace.userId === userId && /^[0-9a-f-]{36}$/i.test(sessionId) && workspace.lastUsed >= activeAfter)
      .map(([sessionId, workspace]) => ({ sessionId, projectName: basename(workspace.root), lastConnectedAt: new Date(workspace.lastUsed).toISOString() }))
      .sort((a, b) => b.lastConnectedAt.localeCompare(a.lastConnectedAt));
  }

  workspaceForConnectionRequest(connectionRequestId: string, userId?: number) {
    const request = this.connectionRequests.get(connectionRequestId);
    if (!request || request.userId !== userId || Date.now() - request.createdAt > 120_000) return undefined;
    const workspace = this.workspaceRoots.get(request.sessionId);
    if (!workspace || workspace.userId !== userId || Date.now() - workspace.lastUsed > 120_000) return undefined;
    return { sessionId: request.sessionId, projectName: basename(workspace.root), lastConnectedAt: new Date(workspace.lastUsed).toISOString() };
  }

  async importGeneratedProject(sessionId: string, input: { folderName: string; files: Array<{ path: string; content: string }> }, userId?: number) {
    if (!/^[0-9a-f-]{36}$/i.test(sessionId) || !this.workspaceRoots.has(sessionId)) throw new BadRequestException('Choose a currently connected VS Code workspace and try again.');
    return this.withWorkspace(sessionId, async () => {
      const requestedName = input.folderName.trim().normalize('NFKC');
      if (!/^[a-z0-9][a-z0-9 _.-]{0,79}$/i.test(requestedName) || /[. ]$/.test(requestedName) || this.isSensitive(requestedName) || /^(?:con|prn|aux|nul|com\d|lpt\d)$/i.test(requestedName)) {
        throw new BadRequestException('The generated project folder name is not valid for this workspace.');
      }
      if (!input.files.length || input.files.length > 100) throw new BadRequestException('The generated project must contain between 1 and 100 files.');
      const seen = new Set<string>();
      let totalBytes = 0;
      const files = input.files.map((file) => {
        if (typeof file.content !== 'string') throw new BadRequestException('Every project file must contain text.');
        this.validateContent(file.content);
        const rawPath = file.path.replaceAll('\\', '/');
        if (!rawPath || rawPath.startsWith('/') || isAbsolute(file.path) || rawPath.includes('\u0000')) throw new BadRequestException('Project files must use relative workspace paths.');
        const parts = rawPath.split('/');
        if (parts.some((part) => !part || part === '.' || part === '..' || this.isSensitive(part))) throw new BadRequestException('A generated file path is unsafe for workspace import.');
        const path = parts.join('/');
        const key = path.toLowerCase();
        if (seen.has(key)) throw new BadRequestException(`The project contains a duplicate file path: ${path}`);
        seen.add(key);
        totalBytes += Buffer.byteLength(file.content, 'utf8');
        return { path, content: file.content };
      });
      if (totalBytes > 10 * 1024 * 1024) throw new BadRequestException('The generated project is larger than the 10 MB import limit.');

      let folderName = requestedName;
      for (let suffix = 2; suffix <= 100; suffix += 1) {
        try {
          await lstat(await this.safePath(folderName, false));
          folderName = `${requestedName}-${suffix}`;
        } catch (error) {
          if (error instanceof Error && 'code' in error && error.code === 'ENOENT') break;
          throw error;
        }
      }
      const root = await this.getRoot();
      const stagingName = `.ugronith-import-${randomUUID()}`;
      const stagingRoot = await this.safePath(stagingName, false);
      await mkdir(stagingRoot, { recursive: false });
      try {
        for (const file of files) {
          const stagingFile = await this.safePath(`${stagingName}/${file.path}`, false);
          await mkdir(dirname(stagingFile), { recursive: true });
          await writeFile(stagingFile, file.content, { encoding: 'utf8', flag: 'wx' });
        }
        const targetRoot = await this.safePath(folderName, false);
        await rename(stagingRoot, targetRoot);
      } catch (error) {
        await rm(stagingRoot, { recursive: true, force: true }).catch(() => undefined);
        throw error;
      }

      for (const file of files) {
        await this.record({ operation: 'create_file', path: `${folderName}/${file.path}`, before: null, after: file.content, expectedCurrentHash: this.hash(file.content) }, sessionId);
      }
      const entryFile = files.find((file) => /^readme\.md$/i.test(file.path.split('/').at(-1) ?? ''))
        ?? files.find((file) => /^index\.(?:html|tsx?|jsx?|py)$/i.test(file.path.split('/').at(-1) ?? ''))
        ?? files[0]!;
      return { folderName, entryPath: `${folderName}/${entryFile.path}`, projectName: basename(root), fileCount: files.length };
    }, userId);
  }

  async withWorkspace<T>(sessionId: string | undefined, operation: () => Promise<T>, userId?: number): Promise<T> {
    if (!sessionId) return operation();
    const workspace = this.workspaceRoots.get(sessionId);
    if (!workspace) throw new BadRequestException('This VS Code window is not connected to a workspace. Connect the current workspace and retry.');
    if (workspace.userId !== userId) throw new BadRequestException('This workspace belongs to another account. Connect it with the signed-in account.');
    workspace.lastUsed = Date.now();
    return this.workspaceContext.run(workspace.root, operation);
  }

  async resolveDirectory(input: string) {
    const absolutePath = await this.safePath(input, true);
    if (!(await stat(absolutePath)).isDirectory()) throw new BadRequestException('The selected terminal working directory is not a directory.');
    return { absolutePath, relativePath: relative(await this.getRoot(), absolutePath).split(sep).join('/') || '.' };
  }

  recentChanges(sessionId = 'default') {
    const root = this.rootPath();
    return this.changes.filter((change) => change.sessionId === sessionId && change.workspaceRoot === root).slice(-20).map((change) => ({
      id: change.id,
      operation: change.operation,
      path: change.path,
      targetPath: change.targetPath,
      createdAt: change.createdAt,
      ...this.countLineChanges(change.before, change.after),
    }));
  }

  changeDetails(changeId: string, sessionId: string) {
    const root = this.rootPath();
    const change = this.changes.find((item) => item.id === changeId && item.sessionId === sessionId && item.workspaceRoot === root);
    if (!change) throw new NotFoundException('This file change is no longer available in the Developer session.');
    return { id: change.id, operation: change.operation, path: change.path, targetPath: change.targetPath, before: change.before ?? '', after: change.after ?? '' };
  }

  async listFiles(input: { path?: string; limit?: number; recursive?: boolean }) {
    const directory = await this.safePath(input.path ?? '.', true);
    const limit = Math.max(1, Math.min(input.limit ?? 300, 1000));
    const files: Array<{ path: string; type: 'file' | 'directory' }> = [];
    const walk = async (absolute: string, depth: number) => {
      if (files.length >= limit || depth > 5) return;
      const entries = await readdir(absolute, { withFileTypes: true });
      for (const entry of entries) {
        if (files.length >= limit || this.isSensitive(entry.name)) continue;
        if (entry.isDirectory() && SKIP_DIRECTORIES.has(entry.name)) continue;
        const child = resolve(absolute, entry.name);
        const rel = relative(await this.getRoot(), child).split(sep).join('/');
        if (entry.isDirectory()) {
          files.push({ path: rel, type: 'directory' });
          if (input.recursive) await walk(child, depth + 1);
        } else if (entry.isFile()) files.push({ path: rel, type: 'file' });
      }
    };
    await walk(directory, 0);
    return { root: '.', files, truncated: files.length >= limit };
  }

  async getProjectStructure() {
    const listing = await this.listFiles({ limit: 500, recursive: true });
    const manifests = listing.files.filter(({ path, type }) => type === 'file' && ['package.json', 'pyproject.toml', 'Cargo.toml', 'go.mod', 'pom.xml', 'build.gradle', 'requirements.txt'].includes(basename(path)));
    const summaries = await Promise.all(manifests.slice(0, 12).map(async ({ path }) => {
      try {
        const content = await this.readFile({ path });
        return { path, content: content.content.slice(0, 5000) };
      } catch { return { path, content: '' }; }
    }));
    return { projectName: basename(await this.getRoot()), files: listing.files, manifests: summaries, truncated: listing.truncated };
  }

  async readFile(input: { path: string }) {
    const path = await this.safePath(input.path, true);
    const info = await stat(path);
    if (!info.isFile()) throw new BadRequestException('The selected path is not a file.');
    if (info.size > MAX_FILE_BYTES) throw new BadRequestException(`Files larger than ${MAX_FILE_BYTES} bytes are not read by Developer Mode.`);
    const content = await readFile(path, 'utf8');
    if (content.includes('\u0000')) throw new BadRequestException('Binary files cannot be read as source text.');
    return { path: relative(await this.getRoot(), path).split(sep).join('/'), content, bytes: info.size };
  }

  async searchFiles(input: { query: string; path?: string; limit?: number }) {
    const query = input.query.trim();
    if (!query || query.length > 200) throw new BadRequestException('Search text must contain 1 to 200 characters.');
    const root = await this.safePath(input.path ?? '.', true);
    const listing = await this.listFiles({ path: relative(await this.getRoot(), root).split(sep).join('/') || '.', limit: 500, recursive: true });
    const limit = Math.max(1, Math.min(input.limit ?? 40, 100));
    const matches: Array<{ path: string; line: number; text: string }> = [];
    for (const item of listing.files) {
      if (item.type !== 'file' || !TEXT_EXTENSIONS.has(extname(item.path).toLowerCase())) continue;
      try {
        const file = await this.readFile({ path: item.path });
        file.content.split(/\r?\n/).forEach((line, index) => {
          if (matches.length < limit && line.toLowerCase().includes(query.toLowerCase())) matches.push({ path: item.path, line: index + 1, text: line.slice(0, 300) });
        });
      } catch { /* Ignore files that are too large or unreadable. */ }
      if (matches.length >= limit) break;
    }
    return { query, matches, truncated: matches.length >= limit };
  }

  async createFile(input: { path: string; content: string }, approve: (event: DeveloperApprovalEvent) => Promise<boolean>, sessionId = 'default') {
    const path = await this.safePath(input.path, false);
    try { await lstat(path); throw new BadRequestException('The file already exists. Use edit_file instead.'); } catch (error) { if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error; }
    this.validateContent(input.content);
    const rel = this.relativePath(path);
    const diff = this.makeDiff(rel, '', input.content);
    if (!await approve({ type: 'approval_required', requestId: randomUUID(), operation: 'create_file', summary: `Create ${rel}`, diff, path: rel })) return { ok: false, error: 'The user denied this file creation.' };
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, input.content, { encoding: 'utf8', flag: 'wx' });
    const change = await this.record({ operation: 'create_file', path: rel, before: null, after: input.content, expectedCurrentHash: this.hash(input.content) }, sessionId);
    return { ok: true, result: { path: rel, created: true, changeId: change.id, ...this.countLineChanges(null, input.content) } };
  }

  async editFile(input: { path: string; oldText: string; newText: string; replaceAll?: boolean }, approve: (event: DeveloperApprovalEvent) => Promise<boolean>, sessionId = 'default') {
    if (!input.oldText) throw new BadRequestException('oldText must not be empty.');
    const path = await this.safePath(input.path, true);
    const oldContent = (await this.readFile({ path: input.path })).content;
    const occurrences = oldContent.split(input.oldText).length - 1;
    if (!occurrences) throw new NotFoundException('oldText was not found in the selected file.');
    if (occurrences > 1 && !input.replaceAll) throw new BadRequestException(`oldText matches ${occurrences} locations. Set replaceAll true or make the selection unique.`);
    const newContent = input.replaceAll ? oldContent.split(input.oldText).join(input.newText) : oldContent.replace(input.oldText, input.newText);
    this.validateContent(newContent);
    const rel = this.relativePath(path);
    const diff = this.makeDiff(rel, oldContent, newContent);
    if (!await approve({ type: 'approval_required', requestId: randomUUID(), operation: 'edit_file', summary: `Edit ${rel}`, diff, path: rel })) return { ok: false, error: 'The user denied this file edit.' };
    await writeFile(path, newContent, 'utf8');
    const change = await this.record({ operation: 'edit_file', path: rel, before: oldContent, after: newContent, expectedCurrentHash: this.hash(newContent) }, sessionId);
    return { ok: true, result: { path: rel, modified: true, changeId: change.id, ...this.countLineChanges(oldContent, newContent) } };
  }

  async deleteFile(input: { path: string }, approve: (event: DeveloperApprovalEvent) => Promise<boolean>, sessionId = 'default') {
    const path = await this.safePath(input.path, true);
    const oldContent = (await this.readFile({ path: input.path })).content;
    const rel = this.relativePath(path);
    if (!await approve({ type: 'approval_required', requestId: randomUUID(), operation: 'delete_file', summary: `Delete ${rel}`, diff: this.makeDiff(rel, oldContent, ''), path: rel })) return { ok: false, error: 'The user denied this file deletion.' };
    await unlink(path);
    const change = await this.record({ operation: 'delete_file', path: rel, before: oldContent, after: null, expectedCurrentHash: null }, sessionId);
    return { ok: true, result: { path: rel, deleted: true, changeId: change.id, ...this.countLineChanges(oldContent, null) } };
  }

  async renameFile(input: { path: string; newPath: string }, approve: (event: DeveloperApprovalEvent) => Promise<boolean>, sessionId = 'default') {
    const from = await this.safePath(input.path, true);
    const to = await this.safePath(input.newPath, false);
    const content = (await this.readFile({ path: input.path })).content;
    try { await lstat(to); throw new BadRequestException('The target file already exists.'); } catch (error) { if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error; }
    const oldRel = this.relativePath(from); const newRel = this.relativePath(to);
    if (!await approve({ type: 'approval_required', requestId: randomUUID(), operation: 'rename_file', summary: `Rename ${oldRel} to ${newRel}`, diff: this.makeDiff(oldRel, content, `Renamed to ${newRel}`), path: oldRel })) return { ok: false, error: 'The user denied this file rename.' };
    await mkdir(dirname(to), { recursive: true });
    await rename(from, to);
    const change = await this.record({ operation: 'rename_file', path: oldRel, targetPath: newRel, before: content, after: content, expectedCurrentHash: this.hash(content) }, sessionId);
    return { ok: true, result: { path: oldRel, newPath: newRel, renamed: true, changeId: change.id, addedLines: this.countLineChanges(null, content).addedLines, removedLines: this.countLineChanges(content, null).removedLines } };
  }

  async undoChange(input: { changeId?: string }, approve: (event: DeveloperApprovalEvent) => Promise<boolean>, sessionId = 'default') {
    const sessionChanges = this.changes.filter((item) => item.sessionId === sessionId);
    const change = input.changeId ? sessionChanges.find((item) => item.id === input.changeId) : sessionChanges.at(-1);
    if (!change) return { ok: false, error: 'No reversible file change is available in this backend session.' };
    const path = await this.safePath(change.path, false);
    const target = change.targetPath ? await this.safePath(change.targetPath, false) : undefined;
    const description = `Undo ${change.operation} for ${change.path}`;
    if (!await approve({ type: 'approval_required', requestId: randomUUID(), operation: 'undo_change', summary: description, path: change.path })) return { ok: false, error: 'The user denied this undo operation.' };
    if (change.operation === 'create_file') {
      const current = await readFile(path, 'utf8');
      if (this.hash(current) !== change.expectedCurrentHash) throw new BadRequestException('The created file changed after this operation. Undo was stopped to protect newer edits.');
      await unlink(path);
    } else if (change.operation === 'edit_file') {
      const current = await readFile(path, 'utf8');
      if (this.hash(current) !== change.expectedCurrentHash) throw new BadRequestException('The file changed after this operation. Undo was stopped to protect newer edits.');
      await writeFile(path, change.before ?? '', 'utf8');
    } else if (change.operation === 'delete_file') {
      try { await lstat(path); throw new BadRequestException('The original path now exists. Undo was stopped to protect it.'); } catch (error) { if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error; }
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, change.before ?? '', { encoding: 'utf8', flag: 'wx' });
    } else if (target) {
      const current = await readFile(target, 'utf8');
      if (this.hash(current) !== change.expectedCurrentHash) throw new BadRequestException('The renamed file changed after this operation. Undo was stopped to protect newer edits.');
      try { await lstat(path); throw new BadRequestException('The original path now exists. Undo was stopped to protect it.'); } catch (error) { if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error; }
      await mkdir(dirname(path), { recursive: true });
      await rename(target, path);
    }
    this.changes.splice(this.changes.indexOf(change), 1);
    await this.persistChanges();
    return { ok: true, result: { undone: change.id, changeId: change.id, operation: change.operation, path: change.path } };
  }

  async undoTask(changeIds: string[], approve: (event: DeveloperApprovalEvent) => Promise<boolean>, sessionId: string) {
    if (!changeIds.length || changeIds.length > 100 || new Set(changeIds).size !== changeIds.length) throw new BadRequestException('Select between 1 and 100 unique changes to undo.');
    const selected = changeIds.map((id) => this.changes.find((change) => change.id === id && change.sessionId === sessionId && change.workspaceRoot === this.rootPath()));
    if (selected.some((change) => !change)) throw new NotFoundException('One or more task changes are no longer available in this workspace.');
    const changes = selected as ChangeRecord[];
    const virtualFiles = new Map<string, string | null>();
    const currentContent = async (path: string) => {
      if (virtualFiles.has(path)) return virtualFiles.get(path) ?? null;
      try { const value = await readFile(path, 'utf8'); virtualFiles.set(path, value); return value; }
      catch (error) { if (error instanceof Error && 'code' in error && error.code === 'ENOENT') { virtualFiles.set(path, null); return null; } throw error; }
    };
    for (const change of [...changes].reverse()) {
      const path = await this.safePath(change.path, false);
      const current = await currentContent(path);
      if (change.operation === 'create_file' || change.operation === 'edit_file') {
        if (current === null || this.hash(current) !== change.expectedCurrentHash) throw new BadRequestException(`Task undo stopped because ${change.path} has newer or missing content.`);
        virtualFiles.set(path, change.before);
      } else if (change.operation === 'delete_file') {
        if (current !== null) throw new BadRequestException(`Task undo stopped because ${change.path} now exists.`);
        virtualFiles.set(path, change.before);
      } else if (change.targetPath) {
        const target = await this.safePath(change.targetPath, false);
        const targetContent = await currentContent(target);
        if (targetContent === null || this.hash(targetContent) !== change.expectedCurrentHash || current !== null) throw new BadRequestException(`Task undo stopped because ${change.path} or ${change.targetPath} changed.`);
        virtualFiles.set(target, null);
        virtualFiles.set(path, change.before);
      }
    }
    const results = [];
    for (const change of [...changes].reverse()) {
      const result = await this.undoChange({ changeId: change.id }, approve, sessionId);
      if (!result.ok) throw new BadRequestException(result.error ?? 'A task change could not be undone.');
      results.push(result.result);
    }
    return { ok: true, result: { undone: results } };
  }

  private async safePath(input: string, mustExist: boolean) {
    if (!input || input.includes('\u0000') || isAbsolute(input)) throw new BadRequestException('Use a relative path inside the Developer workspace.');
    const parts = input.replaceAll('\\', '/').split('/').filter((part) => part && part !== '.');
    if (parts.some((part) => part === '..' || this.isSensitive(part))) throw new BadRequestException('This path is outside the permitted Developer workspace or contains protected data.');
    const root = await this.getRoot();
    const candidate = resolve(root, ...parts);
    this.assertInside(root, candidate);
    let cursor = root;
    for (const part of parts) {
      cursor = resolve(cursor, part);
      try {
        const info = await lstat(cursor);
        if (info.isSymbolicLink()) {
          const actual = await realpath(cursor);
          this.assertInside(root, actual);
          cursor = actual;
        }
      } catch (error) {
        if (error instanceof Error && 'code' in error && error.code === 'ENOENT') break;
        throw error;
      }
    }
    if (mustExist) {
      try { const actual = await realpath(candidate); this.assertInside(root, actual); return actual; }
      catch (error) { if (error instanceof Error && 'code' in error && error.code === 'ENOENT') throw new NotFoundException('The requested workspace path does not exist.'); throw error; }
    }
    return candidate;
  }

  private async getRoot() {
    const configured = this.rootPath();
    return realpath(resolve(configured));
  }

  private assertInside(root: string, target: string) {
    const rel = relative(root, target);
    if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) throw new BadRequestException('The requested path escapes the Developer workspace.');
  }

  private isSensitive(name: string) {
    return /^(?:\.env(?:\..*)?|\.aws|\.ssh|\.git|credentials?|secrets?)$/i.test(name) || /(?:\.pem|\.p12|\.key|id_rsa|token|secret)/i.test(name);
  }

  private relativePath(path: string) { return relative(this.rootPath(), path).split(sep).join('/'); }
  private rootPath() { return resolve(this.workspaceContext.getStore() ?? this.workspaceRoots.get('default')?.root ?? (process.env.DEVELOPER_WORKSPACE_ROOT?.trim() || process.cwd())); }
  private validateContent(content: string) { if (content.length > MAX_FILE_BYTES) throw new BadRequestException(`Generated files are limited to ${MAX_FILE_BYTES} bytes.`); }
  private hash(content: string) { return createHash('sha256').update(content).digest('hex'); }
  private countLineChanges(before: string | null, after: string | null) {
    const lines = (content: string | null) => {
      if (content === null || content.length === 0) return [];
      const result = content.split(/\r?\n/);
      if (result.at(-1) === '') result.pop();
      return result;
    };
    const oldLines = lines(before);
    const newLines = lines(after);
    if (before === null) return { addedLines: newLines.length, removedLines: 0 };
    if (after === null) return { addedLines: 0, removedLines: oldLines.length };
    const oldCount = oldLines.length;
    const newCount = newLines.length;
    const width = newCount + 1;
    if (oldCount * newCount > 250_000) {
      let prefix = 0;
      while (prefix < oldCount && prefix < newCount && oldLines[prefix] === newLines[prefix]) prefix += 1;
      let suffix = 0;
      while (suffix < oldCount - prefix && suffix < newCount - prefix && oldLines[oldCount - suffix - 1] === newLines[newCount - suffix - 1]) suffix += 1;
      return { addedLines: newCount - prefix - suffix, removedLines: oldCount - prefix - suffix };
    }
    let previous = new Uint32Array(width);
    for (let i = 1; i <= oldCount; i += 1) {
      const current = new Uint32Array(width);
      for (let j = 1; j <= newCount; j += 1) {
        current[j] = oldLines[i - 1] === newLines[j - 1] ? previous[j - 1] + 1 : Math.max(previous[j], current[j - 1]);
      }
      previous = current;
    }
    const unchanged = previous[newCount] ?? 0;
    return { addedLines: newCount - unchanged, removedLines: oldCount - unchanged };
  }
  private async record(value: Omit<ChangeRecord, 'id' | 'createdAt' | 'sessionId' | 'workspaceRoot'>, sessionId: string) {
    const change = { ...value, sessionId, workspaceRoot: this.rootPath(), id: randomUUID(), createdAt: new Date().toISOString() };
    this.changes.push(change);
    if (this.changes.length > 100) this.changes.shift();
    await this.persistChanges();
    return change;
  }

  private async persistChanges() {
    this.changePersistence = this.changePersistence.catch(() => undefined).then(async () => {
      await mkdir(dirname(this.changeHistoryFile), { recursive: true });
      const temporary = `${this.changeHistoryFile}.${process.pid}.${randomUUID()}.tmp`;
      await writeFile(temporary, JSON.stringify(this.changes), { encoding: 'utf8', mode: 0o600 });
      await rename(temporary, this.changeHistoryFile);
    });
    await this.changePersistence;
  }

  private isChangeRecord(value: unknown): value is ChangeRecord {
    if (!value || typeof value !== 'object') return false;
    const item = value as Partial<ChangeRecord>;
    return typeof item.id === 'string' && typeof item.sessionId === 'string' && typeof item.workspaceRoot === 'string' && typeof item.path === 'string' && typeof item.operation === 'string' && ['create_file', 'edit_file', 'delete_file', 'rename_file'].includes(item.operation) && (item.before === null || typeof item.before === 'string') && (item.after === null || typeof item.after === 'string') && (item.expectedCurrentHash === null || typeof item.expectedCurrentHash === 'string') && typeof item.createdAt === 'string';
  }

  private makeDiff(path: string, before: string, after: string) {
    const oldLines = before.split('\n'); const newLines = after.split('\n');
    const output = [`--- a/${path}`, `+++ b/${path}`, `@@ -1,${oldLines.length} +1,${newLines.length} @@`];
    for (const line of oldLines.slice(0, 80)) output.push(`-${line}`);
    for (const line of newLines.slice(0, 80)) output.push(`+${line}`);
    if (oldLines.length > 80 || newLines.length > 80) output.push('… diff preview truncated');
    return output.join('\n').slice(0, 12000);
  }
}
