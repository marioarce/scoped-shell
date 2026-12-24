import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { ElicitRequestSchema, type CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createServer } from '../src/server.js';
import { ScopedShell } from '../src/shell.js';
import { makeConfig, NODE, tempDir } from './helpers.js';

type Decision = 'once' | 'session' | 'always' | 'deny' | 'decline';

async function connect(options: { decision?: Decision } = {}) {
  const root = tempDir();
  writeFileSync(path.join(root, 'hello.txt'), 'hello');
  const config = makeConfig({
    folders: [
      {
        name: 'project',
        path: root,
        description: 'Test project',
        allow: [`${NODE} -e *`],
        deny: [`${NODE} --inspect *`],
      },
    ],
  });
  const shell = new ScopedShell({ config, stateDir: tempDir() });
  const server = createServer(shell);
  const prompts: string[] = [];
  const client = new Client(
    { name: 'test-client', version: '1.0.0' },
    { capabilities: options.decision ? { elicitation: {} } : {} },
  );
  if (options.decision) {
    const decision = options.decision;
    client.setRequestHandler(ElicitRequestSchema, async (request) => {
      prompts.push(request.params.message);
      return decision === 'decline' ? { action: 'decline' } : { action: 'accept', content: { decision } };
    });
  }
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  const call = async (name: string, args: Record<string, unknown> = {}) =>
    (await client.callTool({ name, arguments: args })) as CallToolResult;
  return { root, shell, call, prompts, client };
}

const textOf = (result: CallToolResult): string =>
  result.content.map((c) => (c.type === 'text' ? c.text : '')).join('\n');

describe('MCP server', () => {
  it('lists folders and allowed commands', async () => {
    const { call, root } = await connect();
    expect(textOf(await call('list_folders'))).toContain(`project: ${root}`);
    const allowed = textOf(await call('list_allowed_commands', { folder: 'project' }));
    expect(allowed).toContain(`${NODE} -e *`);
    expect(allowed).toContain('sudo *');
  });

  it('runs allowed commands in the folder', async () => {
    const { call } = await connect();
    const result = await call('run_command', {
      folder: 'project',
      command: `${NODE} -e "console.log(require('fs').readFileSync('hello.txt', 'utf8'))"`,
    });
    expect(result.isError).toBeFalsy();
    expect(textOf(result)).toContain('Exit code: 0');
    expect(textOf(result)).toContain('hello');
  });

  it('returns structured output for run_command', async () => {
    const { call } = await connect();
    const ok = await call('run_command', {
      folder: 'project',
      command: `${NODE} -e "console.log('structured')"`,
    });
    expect(ok.structuredContent).toMatchObject({
      folder: 'project',
      exitCode: 0,
      signal: null,
      timedOut: false,
      cancelled: false,
      truncated: false,
    });
    expect(String(ok.structuredContent?.stdout)).toContain('structured');

    const failed = await call('run_command', { folder: 'project', command: `${NODE} -e "process.exit(3)"` });
    expect(failed.isError).toBe(true);
    expect(failed.structuredContent).toMatchObject({ exitCode: 3 });
  });

  it('reports failing commands as errors', async () => {
    const { call } = await connect();
    const result = await call('run_command', { folder: 'project', command: `${NODE} -e "process.exit(2)"` });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain('Exit code: 2');
  });

  it('refuses denied commands, shell operators and unknown folders', async () => {
    const { call } = await connect();
    expect(textOf(await call('run_command', { folder: 'project', command: `${NODE} --inspect x` }))).toMatch(
      /^Denied/,
    );
    expect(textOf(await call('run_command', { folder: 'project', command: 'ls && whoami' }))).toMatch(
      /not supported/,
    );
    expect(textOf(await call('run_command', { folder: 'nope', command: 'ls' }))).toMatch(/Unknown folder/);
    expect(textOf(await call('run_command', { folder: 'project', command: 'ls', cwd: '..' }))).toMatch(
      /outside folder/,
    );
  });

  it('asks the user through the client when a command is not allowed', async () => {
    const { call, prompts } = await connect({ decision: 'session' });
    const command = `${NODE} --version`;
    const first = await call('run_command', { folder: 'project', command });
    expect(first.isError).toBeFalsy();
    expect(textOf(first)).toContain(process.version);
    expect(prompts).toHaveLength(1);
    // Allowed for the rest of the session without asking again.
    await call('run_command', { folder: 'project', command });
    expect(prompts).toHaveLength(1);
  });

  it('respects a denial from the user', async () => {
    const { call } = await connect({ decision: 'deny' });
    const result = await call('run_command', { folder: 'project', command: `${NODE} --version` });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toMatch(/denied permission/);
  });

  it('treats a declined prompt as a denial', async () => {
    const { call } = await connect({ decision: 'decline' });
    const result = await call('request_permission', {
      folder: 'project',
      command: `${NODE} --version`,
      reason: 'check the version',
    });
    expect(result.isError).toBe(true);
  });

  it('consumes one-time permissions', async () => {
    const { call, prompts } = await connect({ decision: 'once' });
    const command = `${NODE} --version`;
    await call('run_command', { folder: 'project', command });
    await call('run_command', { folder: 'project', command });
    expect(prompts).toHaveLength(2);
  });

  it('stores permanent permissions for a proposed pattern', async () => {
    const { call, shell } = await connect({ decision: 'always' });
    const result = await call('request_permission', {
      folder: 'project',
      command: `${NODE} --version`,
      pattern: `${NODE} --*`,
      reason: 'check versions',
    });
    expect(textOf(result)).toContain('Approved (always)');
    expect(shell.store.listGrants().map((g) => g.pattern)).toEqual([`${NODE} --*`]);
  });

  it('rejects proposed patterns that do not match the command', async () => {
    const { call } = await connect({ decision: 'always' });
    const result = await call('request_permission', {
      folder: 'project',
      command: `${NODE} --version`,
      pattern: 'rm *',
      reason: 'x',
    });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toMatch(/does not match/);
  });

  it('queues requests when the client cannot prompt, and applies decisions from the command line', async () => {
    const { call, shell } = await connect();
    const command = `${NODE} --version`;
    const blocked = await call('run_command', { folder: 'project', command });
    expect(textOf(blocked)).toMatch(/request_permission/);

    const queued = textOf(
      await call('request_permission', { folder: 'project', command, reason: 'version' }),
    );
    const id = /request ([a-f0-9]{8})/.exec(queued)?.[1] as string;
    expect(id).toBeDefined();
    expect(queued).toContain(` approve ${id}`);
    expect(textOf(await call('get_permission_request', { id }))).toMatch(/still waiting/);

    // Simulate "scoped-shell-mcp approve <id> --scope session" in another process.
    const request = shell.store.getRequest(id)!;
    shell.store.updateRequest({ ...request, status: 'approved', scope: 'session' });

    expect(textOf(await call('get_permission_request', { id }))).toMatch(/approved \(session\)/);
    const result = await call('run_command', { folder: 'project', command });
    expect(result.isError).toBeFalsy();
  });

  it('cannot unlock deny rules through a permission request', async () => {
    const { call } = await connect({ decision: 'always' });
    const result = await call('request_permission', { folder: 'project', command: 'sudo ls', reason: 'x' });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toMatch(/cannot be overridden/);
  });
});

describe('cliCommand', () => {
  it('matches how the server was started', async () => {
    const { cliCommand } = await import('../src/server.js');
    expect(cliCommand(['node', '/home/u/.npm/_npx/abc/node_modules/scoped-shell-mcp/dist/cli.js'])).toBe(
      'npx scoped-shell-mcp',
    );
    expect(cliCommand(['node', '/usr/local/bin/scoped-shell-mcp'])).toBe('scoped-shell-mcp');
    expect(cliCommand(['node', '/src/scoped-shell/dist/cli.js'], '/opt/homebrew/bin/node')).toBe(
      '/opt/homebrew/bin/node /src/scoped-shell/dist/cli.js',
    );
  });
});

describe('tool definitions', () => {
  const hints = ['readOnlyHint', 'destructiveHint', 'idempotentHint', 'openWorldHint'] as const;
  const expected: Record<string, [boolean, boolean, boolean, boolean]> = {
    list_folders: [true, false, true, false],
    list_allowed_commands: [true, false, true, false],
    check_command: [true, false, true, false],
    run_command: [false, true, false, true],
    request_permission: [false, false, false, false],
    get_permission_request: [true, false, true, false],
  };

  it('sets all four annotation hints to explicit booleans on every tool', async () => {
    const { client } = await connect();
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(Object.keys(expected).sort());
    for (const tool of tools) {
      for (const [i, hint] of hints.entries()) {
        expect(tool.annotations?.[hint], `${tool.name}.${hint}`).toBe(expected[tool.name]![i]);
      }
    }
  });

  it('describes every tool and every parameter', async () => {
    const { client } = await connect();
    const { tools } = await client.listTools();
    for (const tool of tools) {
      expect(tool.description?.length ?? 0, `${tool.name} description`).toBeGreaterThanOrEqual(60);
      const properties = (tool.inputSchema.properties ?? {}) as Record<string, { description?: string }>;
      for (const [name, schema] of Object.entries(properties)) {
        expect(schema.description, `${tool.name}.${name}`).toBeTruthy();
      }
    }
  });

  it('points to the neighbouring tool where two tools overlap', async () => {
    const { client } = await connect();
    const { tools } = await client.listTools();
    const description = (name: string) => tools.find((t) => t.name === name)?.description ?? '';
    expect(description('list_allowed_commands')).toContain('check_command');
    expect(description('check_command')).toContain('list_allowed_commands');
    expect(description('run_command')).toContain('request_permission');
    expect(description('request_permission')).toContain('get_permission_request');
    expect(description('get_permission_request')).toContain('request_permission');
  });

  it('declares an object input schema on every tool', async () => {
    const { client } = await connect();
    const { tools } = await client.listTools();
    for (const tool of tools) {
      expect(tool.inputSchema.type, tool.name).toBe('object');
    }
    const listFolders = tools.find((t) => t.name === 'list_folders');
    expect(listFolders?.inputSchema.properties ?? {}).toEqual({});
  });
});
