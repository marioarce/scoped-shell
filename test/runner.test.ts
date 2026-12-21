import { describe, expect, it } from 'vitest';
import { runCommand, terminateAll } from '../src/runner.js';
import { tempDir } from './helpers.js';

const node = process.execPath;
const base = { env: process.env, timeoutMs: 10_000, maxOutputBytes: 1024 * 1024 };

describe('runCommand', () => {
  it('captures output and the exit code', async () => {
    const cwd = tempDir();
    const result = await runCommand({
      ...base,
      cwd,
      argv: [node, '-e', 'console.log(process.cwd()); console.error("warn"); process.exit(3)'],
    });
    expect(result.exitCode).toBe(3);
    expect(result.stdout.trim()).toBe(cwd);
    expect(result.stderr.trim()).toBe('warn');
    expect(result.timedOut).toBe(false);
  });

  it('passes arguments without a shell', async () => {
    const result = await runCommand({
      ...base,
      cwd: tempDir(),
      argv: [node, '-e', 'console.log(JSON.stringify(process.argv.slice(1)))', '$(whoami)', 'a;b', '*'],
    });
    expect(JSON.parse(result.stdout)).toEqual(['$(whoami)', 'a;b', '*']);
  });

  it('stops commands that run too long', async () => {
    const result = await runCommand({
      ...base,
      timeoutMs: 300,
      cwd: tempDir(),
      argv: [node, '-e', 'setTimeout(() => {}, 60000)'],
    });
    expect(result.timedOut).toBe(true);
    expect(result.durationMs).toBeLessThan(10_000);
  });

  it('truncates large output, keeping the beginning and the end', async () => {
    const result = await runCommand({
      ...base,
      maxOutputBytes: 100,
      cwd: tempDir(),
      argv: [node, '-e', 'process.stdout.write("START" + "x".repeat(10000) + "END")'],
    });
    expect(result.truncated).toBe(true);
    expect(result.stdout.startsWith('START')).toBe(true);
    expect(result.stdout.endsWith('END')).toBe(true);
    expect(result.stdout).toMatch(/bytes of output omitted/);
  });

  it('reports commands that are not installed', async () => {
    const result = await runCommand({ ...base, cwd: tempDir(), argv: ['definitely-not-a-real-command-xyz'] });
    expect(result.spawnError).toMatch(/Command not found/);
  });

  it('stops running commands when asked to terminate everything', async () => {
    const running = runCommand({
      ...base,
      timeoutMs: 60_000,
      cwd: tempDir(),
      argv: [node, '-e', 'setTimeout(() => {}, 60000)'],
    });
    await new Promise((resolve) => setTimeout(resolve, 300));
    await terminateAll();
    const result = await running;
    expect(result.timedOut).toBe(false);
    expect(result.exitCode === null || result.exitCode !== 0).toBe(true);
    expect(result.durationMs).toBeLessThan(10_000);
  });

  it('returns at once when nothing is running', async () => {
    await expect(terminateAll()).resolves.toBeUndefined();
  });
});
