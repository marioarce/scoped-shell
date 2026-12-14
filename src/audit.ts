import { appendFileSync, mkdirSync } from 'node:fs';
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

/** Appends one JSON object per line. Command output is never logged. */
export class AuditLog {
  constructor(private readonly file: string | null) {}

  write(event: AuditEvent): void {
    if (!this.file) return;
    try {
      mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
      appendFileSync(this.file, `${JSON.stringify({ time: new Date().toISOString(), ...event })}\n`, {
        mode: 0o600,
      });
    } catch (error) {
      process.stderr.write(`scoped-shell: could not write audit log: ${(error as Error).message}\n`);
    }
  }
}
