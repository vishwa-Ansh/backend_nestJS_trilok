import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, readdir, realpath, rename, stat, unlink, writeFile } from 'node:fs/promises';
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
export class RepositoryToolsService {
  private readonly changes: ChangeRecord[] = [];
  private selectedWorkspaceRoot: string | null = null;

  async context() {
    const root = await this.getRoot();
    return { available: true, projectName: basename(root), connectionType: this.selectedWorkspaceRoot ? 'vscode' : 'backend', root: '.', tools: ['list_files', 'read_file', 'search_files', 'get_project_structure', 'create_file', 'edit_file', 'delete_file', 'rename_file', 'undo_change'] };
  }

  async selectWorkspaceRoot(path: string) {
    let root: string;
    try { root = await realpath(resolve(path)); }
    catch { throw new BadRequestException('The selected VS Code workspace directory could not be opened.'); }
    if (!(await stat(root)).isDirectory()) throw new BadRequestException('The selected VS Code workspace path is not a directory.');
    const previousRoot = await this.getRoot();
    if (previousRoot !== root) this.changes.length = 0;
    this.selectedWorkspaceRoot = root;
    return { available: true, projectName: basename(root), root: '.' };
  }

  async resolveDirectory(input: string) {
    const absolutePath = await this.safePath(input, true);
    if (!(await stat(absolutePath)).isDirectory()) throw new BadRequestException('The selected terminal working directory is not a directory.');
    return { absolutePath, relativePath: relative(await this.getRoot(), absolutePath).split(sep).join('/') || '.' };
  }

  recentChanges(sessionId = 'default') {
    return this.changes.filter((change) => change.sessionId === sessionId).slice(-20).map(({ id, operation, path, targetPath, createdAt }) => ({ id, operation, path, targetPath, createdAt }));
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
    const change = this.record({ operation: 'create_file', path: rel, before: null, after: input.content, expectedCurrentHash: this.hash(input.content) }, sessionId);
    return { ok: true, result: { path: rel, created: true, changeId: change.id } };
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
    const change = this.record({ operation: 'edit_file', path: rel, before: oldContent, after: newContent, expectedCurrentHash: this.hash(newContent) }, sessionId);
    return { ok: true, result: { path: rel, modified: true, changeId: change.id } };
  }

  async deleteFile(input: { path: string }, approve: (event: DeveloperApprovalEvent) => Promise<boolean>, sessionId = 'default') {
    const path = await this.safePath(input.path, true);
    const oldContent = (await this.readFile({ path: input.path })).content;
    const rel = this.relativePath(path);
    if (!await approve({ type: 'approval_required', requestId: randomUUID(), operation: 'delete_file', summary: `Delete ${rel}`, diff: this.makeDiff(rel, oldContent, ''), path: rel })) return { ok: false, error: 'The user denied this file deletion.' };
    await unlink(path);
    const change = this.record({ operation: 'delete_file', path: rel, before: oldContent, after: null, expectedCurrentHash: null }, sessionId);
    return { ok: true, result: { path: rel, deleted: true, changeId: change.id } };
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
    const change = this.record({ operation: 'rename_file', path: oldRel, targetPath: newRel, before: content, after: content, expectedCurrentHash: this.hash(content) }, sessionId);
    return { ok: true, result: { path: oldRel, newPath: newRel, renamed: true, changeId: change.id } };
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
    return { ok: true, result: { undone: change.id, changeId: change.id, operation: change.operation, path: change.path } };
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
    const configured = this.selectedWorkspaceRoot ?? (process.env.DEVELOPER_WORKSPACE_ROOT?.trim() || process.cwd());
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
  private rootPath() { return resolve(this.selectedWorkspaceRoot ?? (process.env.DEVELOPER_WORKSPACE_ROOT?.trim() || process.cwd())); }
  private validateContent(content: string) { if (content.length > MAX_FILE_BYTES) throw new BadRequestException(`Generated files are limited to ${MAX_FILE_BYTES} bytes.`); }
  private hash(content: string) { return createHash('sha256').update(content).digest('hex'); }
  private record(value: Omit<ChangeRecord, 'id' | 'createdAt' | 'sessionId'>, sessionId: string) { const change = { ...value, sessionId, id: randomUUID(), createdAt: new Date().toISOString() }; this.changes.push(change); if (this.changes.length > 100) this.changes.shift(); return change; }

  private makeDiff(path: string, before: string, after: string) {
    const oldLines = before.split('\n'); const newLines = after.split('\n');
    const output = [`--- a/${path}`, `+++ b/${path}`, `@@ -1,${oldLines.length} +1,${newLines.length} @@`];
    for (const line of oldLines.slice(0, 80)) output.push(`-${line}`);
    for (const line of newLines.slice(0, 80)) output.push(`+${line}`);
    if (oldLines.length > 80 || newLines.length > 80) output.push('… diff preview truncated');
    return output.join('\n').slice(0, 12000);
  }
}
