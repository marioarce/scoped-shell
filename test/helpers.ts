import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach } from 'vitest';
import { parseConfig, type LoadedConfig, type RawConfig } from '../src/config.js';
import { formatCommand } from '../src/tokenize.js';

const created: string[] = [];

afterEach(() => {
  while (created.length) {
    rmSync(created.pop() as string, { recursive: true, force: true });
  }
});

/** Creates an empty temporary directory that is removed after the test. */
export function tempDir(prefix = 'scoped-shell-'): string {
  const dir = realpathSync.native(mkdtempSync(path.join(tmpdir(), prefix)));
  created.push(dir);
  return dir;
}

export function makeConfig(raw: RawConfig, base = tempDir()): LoadedConfig {
  return parseConfig({ auditLog: false, ...raw }, path.join(base, 'config.json'));
}

/** The running Node.js executable, quoted for use in a command line or pattern. */
export const NODE = formatCommand([process.execPath]);
