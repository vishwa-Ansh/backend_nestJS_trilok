import { BadRequestException, Injectable } from '@nestjs/common';
import { spawn } from 'node:child_process';
import { RepositoryToolsService, type DeveloperApprovalEvent } from './repository-tools.service.js';

@Injectable()
export class DeveloperExecutionService {
  constructor(private readonly repository: RepositoryToolsService) {}

  async runTerminal(input: { command: string; args?: string[]; cwd?: string; timeoutMs?: number }, approve: (event: Omit<DeveloperApprovalEvent, 'type' | 'requestId'>) => Promise<boolean>, signal?: AbortSignal) {
    const command = input.command.trim();
    const args = input.args ?? [];
    if (!/^[a-zA-Z0-9_.-]+$/.test(command) || args.length > 40 || args.some((arg) => typeof arg !== 'string' || arg.length > 2000 || /[\r\n\u0000]/.test(arg))) {
      throw new BadRequestException('Use one executable name and a list of plain arguments. Shell expressions are not accepted.');
    }
    if (process.platform === 'win32' && /\.(?:cmd|bat)$/i.test(command) && args.some((arg) => /[%&|<>^()!]/.test(arg))) {
      throw new BadRequestException('Shell metacharacters are not accepted in Windows command arguments.');
    }
    const cwd = await this.repository.resolveDirectory(input.cwd ?? '.');
    const timeoutMs = Math.max(1000, Math.min(input.timeoutMs ?? 60_000, 180_000));
    const argsText = args.map((arg) => JSON.stringify(arg)).join(' ');
    const summary = `Run ${command}${argsText ? ` ${argsText}` : ''} in ${cwd.relativePath}`;
    if (!await approve({ operation: 'run_terminal', summary, path: cwd.relativePath })) return { ok: false, error: 'The user denied terminal execution.' };
    if (signal?.aborted) return { ok: false, error: 'Terminal operation cancelled.' };

    const env = Object.fromEntries(Object.entries(process.env).filter(([key, value]) => value !== undefined && !/(?:SECRET|TOKEN|API[_-]?KEY|PASSWORD|PASSWD|AUTH|DATABASE|CONNECTION|TAVILY|BRAVE|CHAT_PROVIDER)/i.test(key)));
    return new Promise<{ ok: boolean; result?: unknown; error?: string }>((resolve) => {
      let stdout = ''; let stderr = ''; let timedOut = false; let cancelled = false; let settled = false;
      const child = spawn(command, args, { cwd: cwd.absolutePath, env, shell: process.platform === 'win32' && /\.(?:cmd|bat)$/i.test(command), windowsHide: true });
      const finish = (value: { ok: boolean; result?: unknown; error?: string }) => { if (settled) return; settled = true; clearTimeout(timer); signal?.removeEventListener('abort', onAbort); resolve(value); };
      const append = (target: 'stdout' | 'stderr', chunk: Buffer) => {
        if (target === 'stdout') stdout = (stdout + chunk.toString('utf8')).slice(-20_000);
        else stderr = (stderr + chunk.toString('utf8')).slice(-20_000);
      };
      const timer = setTimeout(() => { timedOut = true; child.kill(); }, timeoutMs);
      const onAbort = () => { cancelled = true; child.kill(); };
      signal?.addEventListener('abort', onAbort, { once: true });
      child.stdout.on('data', (chunk: Buffer) => append('stdout', chunk));
      child.stderr.on('data', (chunk: Buffer) => append('stderr', chunk));
      child.on('error', (error) => finish({ ok: false, error: `Could not start the command: ${error.message}` }));
      child.on('close', (code, closeSignal) => finish({ ok: code === 0 && !timedOut && !cancelled, result: { command, args, cwd: cwd.relativePath, exitCode: code, signal: closeSignal, timedOut, cancelled, stdout, stderr } }));
    });
  }
}
