import { appendFileSync, existsSync, mkdirSync, renameSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';

export type AuditEvent =
  | {
      type: 'run';
      folder: string;
      cwd: string;
      argv: readonly string[];
      decision: string;
      pattern?: string;
      exitCode: number | null;
      signal: string | null;
      timedOut: boolean;
      durationMs: number;
      error?: string;
    }
  | { type: 'deny'; folder: string; cwd?: string; command: string; reason: string }
  | {
      type: 'permission';
      folder: string;
      command: string;
      pattern: string;
      outcome: 'approved' | 'denied' | 'pending' | 'cancelled';
      scope?: string;
      via: 'prompt' | 'queue' | 'cli';
      requestId?: string;
    };

export interface AuditOptions {
  /** Start a new file when the current one reaches this size (default 5 MiB). */
  maxBytes?: number;
  /** Number of rotated files to keep, as audit.log.1 (newest) to audit.log.N (default 3). */
  keep?: number;
  /** Name and version of the MCP client, once it is known. */
  client?: () => string | undefined;
}

export const DEFAULT_AUDIT_MAX_BYTES = 5 * 1024 * 1024;
export const DEFAULT_AUDIT_KEEP = 3;

/** Appends one JSON object per line. Command output is never logged. */
export class AuditLog {
  private readonly maxBytes: number;
  private readonly keep: number;

  constructor(
    private readonly file: string | null,
    private readonly options: AuditOptions = {},
  ) {
    this.maxBytes = options.maxBytes ?? DEFAULT_AUDIT_MAX_BYTES;
    this.keep = options.keep ?? DEFAULT_AUDIT_KEEP;
  }

  write(event: AuditEvent): void {
    if (!this.file) return;
    try {
      mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
      this.rotateIfNeeded(this.file);
      const client = this.options.client?.();
      const entry = { time: new Date().toISOString(), ...(client ? { client } : {}), ...event };
      appendFileSync(this.file, `${JSON.stringify(entry)}\n`, {
        mode: 0o600,
      });
    } catch (error) {
      process.stderr.write(`scoped-shell: could not write audit log: ${(error as Error).message}\n`);
    }
  }

  /** Moves audit.log to audit.log.1 (and older files up by one) when it has grown too large. */
  private rotateIfNeeded(file: string): void {
    if (!existsSync(file) || statSync(file).size < this.maxBytes) return;
    if (this.keep < 1) {
      rmSync(file, { force: true });
      return;
    }
    rmSync(`${file}.${this.keep}`, { force: true });
    for (let i = this.keep - 1; i >= 1; i -= 1) {
      if (existsSync(`${file}.${i}`)) renameSync(`${file}.${i}`, `${file}.${i + 1}`);
    }
    renameSync(file, `${file}.1`);
  }
}
