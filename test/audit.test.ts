import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { AuditLog } from '../src/audit.js';
import { tempDir } from './helpers.js';

const event = { type: 'deny', folder: 'a', command: 'x', reason: 'no' } as const;

describe('AuditLog', () => {
  it('writes one JSON object per line and includes the client', () => {
    const file = path.join(tempDir(), 'audit.log');
    const state: { client?: string } = {};
    const log = new AuditLog(file, { client: () => state.client });
    log.write(event);
    state.client = 'test-client/1.2.3';
    log.write(event);
    const [first, second] = readFileSync(file, 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l));
    expect(first.client).toBeUndefined();
    expect(second).toMatchObject({ type: 'deny', client: 'test-client/1.2.3' });
  });

  it('rotates when the file is too large and keeps a limited number of files', () => {
    const dir = tempDir();
    const file = path.join(dir, 'audit.log');
    const log = new AuditLog(file, { maxBytes: 50, keep: 2 });
    for (let i = 0; i < 6; i += 1) log.write({ ...event, command: `cmd${i}` });
    expect(existsSync(file)).toBe(true);
    expect(existsSync(`${file}.1`)).toBe(true);
    expect(existsSync(`${file}.2`)).toBe(true);
    expect(existsSync(`${file}.3`)).toBe(false);
    expect(readFileSync(file, 'utf8')).toContain('cmd5');
    expect(readFileSync(`${file}.1`, 'utf8')).toContain('cmd4');
  });

  it('does nothing when the log is turned off', () => {
    expect(() => new AuditLog(null).write(event)).not.toThrow();
  });

  it('keeps appending to an existing small file', () => {
    const file = path.join(tempDir(), 'audit.log');
    writeFileSync(file, '{"old":true}\n');
    new AuditLog(file).write(event);
    expect(readFileSync(file, 'utf8').trim().split('\n')).toHaveLength(2);
    expect(existsSync(`${file}.1`)).toBe(false);
  });
});
