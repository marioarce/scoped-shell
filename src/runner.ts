import { spawn as crossSpawn } from 'cross-spawn';
import { spawn as nodeSpawn, type ChildProcess } from 'node:child_process';
import {
  cmdInvocation,
  isCmdBuiltin,
  isPowerShellCmdlet,
  powerShellInvocation,
  type PowerShellHost,
} from './windows.js';

export interface RunOptions {
  argv: readonly string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  timeoutMs: number;
  maxOutputBytes: number;
  signal?: AbortSignal;
  /** Windows only: which PowerShell runs cmdlets. */
  powershell?: PowerShellHost;
}

export interface RunResult {
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  timedOut: boolean;
  cancelled: boolean;
  durationMs: number;
  stdout: string;
  stderr: string;
  truncated: boolean;
  /** Set when the process could not be started (for example, command not found). */
  spawnError?: string;
}

/** Commands that are currently running, so they can be stopped when the server shuts down. */
const active = new Set<ChildProcess>();

/**
 * Stops every running command (and its child processes) and waits for them to
 * exit, giving up after `graceMs`. Used when the server shuts down so that no
 * orphaned processes are left behind.
 */
export async function terminateAll(graceMs = 3000): Promise<void> {
  const running = [...active];
  if (running.length === 0) return;
  const exited = Promise.all(
    running.map(
      (child) =>
        new Promise<void>((resolve) => {
          if (child.exitCode !== null || child.signalCode !== null) return resolve();
          child.once('close', () => resolve());
        }),
    ),
  );
  for (const child of running) killTree(child);
  await Promise.race([exited, new Promise<void>((resolve) => setTimeout(resolve, graceMs).unref())]);
}

/**
 * Runs a command directly (never through a shell), capturing its output.
 * Output beyond `maxOutputBytes` per stream is dropped from the middle, keeping
 * the beginning and the end, which is where build and test summaries usually are.
 */
export function runCommand(options: RunOptions): Promise<RunResult> {
  const [file, ...args] = options.argv;
  if (!file) {
    return Promise.reject(new Error('Cannot run an empty command.'));
  }
  const started = Date.now();
  const isWindows = process.platform === 'win32';

  return new Promise((resolve) => {
    let child: ChildProcess;
    try {
      const common = {
        cwd: options.cwd,
        env: options.env,
        shell: false,
        stdio: ['ignore', 'pipe', 'pipe'] as ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        // A separate process group lets the whole tree be stopped on timeout.
        detached: !isWindows,
      };
      if (isWindows && isCmdBuiltin(file)) {
        const invocation = cmdInvocation(options.argv, process.env.ComSpec || 'cmd.exe');
        child = nodeSpawn(invocation.file, invocation.args, {
          ...common,
          windowsVerbatimArguments: invocation.windowsVerbatimArguments,
        });
      } else if (isWindows && isPowerShellCmdlet(file)) {
        const invocation = powerShellInvocation(options.argv, options.powershell);
        child = nodeSpawn(invocation.file, invocation.args, common);
      } else if (isWindows) {
        // cross-spawn resolves .cmd/.bat shims (npm, npx, ...) with safe escaping.
        child = crossSpawn(file, args, common);
      } else {
        child = nodeSpawn(file, args, common);
      }
    } catch (error) {
      resolve(failed(started, (error as Error).message));
      return;
    }

    active.add(child);
    const stdout = new CappedBuffer(options.maxOutputBytes);
    const stderr = new CappedBuffer(options.maxOutputBytes);
    let timedOut = false;
    let cancelled = false;
    let spawnError: string | undefined;
    let settled = false;

    child.stdout?.on('data', (chunk: Buffer) => stdout.push(chunk));
    child.stderr?.on('data', (chunk: Buffer) => stderr.push(chunk));

    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child);
    }, options.timeoutMs);
    const onAbort = (): void => {
      cancelled = true;
      killTree(child);
    };
    options.signal?.addEventListener('abort', onAbort, { once: true });

    const finish = (exitCode: number | null, signal: NodeJS.Signals | null): void => {
      if (settled) return;
      settled = true;
      active.delete(child);
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
      resolve({
        exitCode,
        signal,
        timedOut,
        cancelled,
        durationMs: Date.now() - started,
        stdout: stdout.toString(),
        stderr: stderr.toString(),
        truncated: stdout.truncated || stderr.truncated,
        spawnError,
      });
    };

    child.on('error', (error: NodeJS.ErrnoException) => {
      spawnError =
        error.code === 'ENOENT'
          ? `Command not found: ${file}. Check that it is installed and on the PATH of the MCP server.`
          : error.message;
      finish(null, null);
    });
    child.on('close', (code, signal) => finish(code, signal));
  });
}

function failed(started: number, message: string): RunResult {
  return {
    exitCode: null,
    signal: null,
    timedOut: false,
    cancelled: false,
    durationMs: Date.now() - started,
    stdout: '',
    stderr: '',
    truncated: false,
    spawnError: message,
  };
}

function killTree(child: ChildProcess): void {
  if (child.pid === undefined || child.exitCode !== null) return;
  if (process.platform === 'win32') {
    nodeSpawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    return;
  }
  try {
    process.kill(-child.pid, 'SIGTERM');
  } catch {
    child.kill('SIGTERM');
  }
  setTimeout(() => {
    try {
      process.kill(-(child.pid as number), 'SIGKILL');
    } catch {
      // Already gone.
    }
  }, 2000).unref();
}

class CappedBuffer {
  private head: Buffer[] = [];
  private headBytes = 0;
  private tail: Buffer[] = [];
  private tailBytes = 0;
  private dropped = 0;

  constructor(private readonly limit: number) {}

  get truncated(): boolean {
    return this.dropped > 0;
  }

  push(chunk: Buffer): void {
    const headLimit = Math.ceil(this.limit / 2);
    if (this.headBytes < headLimit) {
      const take = chunk.subarray(0, headLimit - this.headBytes);
      this.head.push(take);
      this.headBytes += take.length;
      chunk = chunk.subarray(take.length);
    }
    if (chunk.length === 0) return;
    this.tail.push(chunk);
    this.tailBytes += chunk.length;
    const tailLimit = this.limit - headLimit;
    while (this.tailBytes > tailLimit && this.tail.length > 0) {
      const first = this.tail[0] as Buffer;
      const excess = this.tailBytes - tailLimit;
      if (first.length <= excess) {
        this.tail.shift();
        this.tailBytes -= first.length;
        this.dropped += first.length;
      } else {
        this.tail[0] = first.subarray(excess);
        this.tailBytes -= excess;
        this.dropped += excess;
      }
    }
  }

  toString(): string {
    const head = Buffer.concat(this.head).toString('utf8');
    const tail = Buffer.concat(this.tail).toString('utf8');
    if (this.dropped === 0) return head + tail;
    return `${head}\n\n[... ${this.dropped} bytes of output omitted ...]\n\n${tail}`;
  }
}
