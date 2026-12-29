import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const entrypoint = fileURLToPath(new URL('../dist/main.js', import.meta.url));
const maxRestartDelayMs = 30_000;
const stableRunMs = 60_000;
const shutdownGraceMs = 10_000;

let activeChild;
let restartTimer;
let shutdownTimer;
let restartAttempt = 0;
let shuttingDown = false;

function startApi() {
  if (shuttingDown) return;

  const startedAt = Date.now();
  const child = spawn(process.execPath, [entrypoint], {
    env: process.env,
    stdio: 'inherit',
    windowsHide: true,
  });
  activeChild = child;
  let handledExit = false;

  const scheduleRestart = (reason) => {
    if (handledExit) return;
    handledExit = true;
    if (activeChild === child) activeChild = undefined;

    if (shuttingDown) {
      clearTimeout(shutdownTimer);
      return;
    }

    if (Date.now() - startedAt >= stableRunMs) restartAttempt = 0;
    const delay = Math.min(maxRestartDelayMs, 1_000 * 2 ** Math.min(restartAttempt, 5));
    restartAttempt += 1;
    console.error(`[backend-supervisor] API exited (${reason}); restarting in ${delay}ms.`);
    restartTimer = setTimeout(startApi, delay);
  };

  child.once('error', (error) => {
    console.error('[backend-supervisor] Could not start API process:', error);
    scheduleRestart('spawn error');
  });
  child.once('exit', (code, signal) => {
    scheduleRestart(signal ? `signal ${signal}` : `code ${code ?? 'unknown'}`);
  });
}

function stopApi(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  clearTimeout(restartTimer);

  const child = activeChild;
  if (!child) return;

  child.kill(signal);
  shutdownTimer = setTimeout(() => {
    if (activeChild === child) child.kill('SIGKILL');
  }, shutdownGraceMs);
}

process.once('SIGINT', () => stopApi('SIGINT'));
process.once('SIGTERM', () => stopApi('SIGTERM'));

startApi();
