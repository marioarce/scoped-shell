import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { existsSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { NODE, tempDir } from './helpers.js';

const cli = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../dist/cli.js');

/** Starts the built server as a separate process, the way an MCP client does. */
async function start() {
  const root = tempDir();
  const home = tempDir();
  const configPath = path.join(home, 'config.json');
  writeFileSync(
    configPath,
    JSON.stringify({
      auditLog: false,
      folders: [{ name: 'project', path: root, allow: [`${NODE} -e *`] }],
    }),
  );
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [cli, '--config', configPath],
    env: { SCOPED_SHELL_HOME: home },
    stderr: 'pipe',
  });
  const client = new Client({ name: 'e2e-test', version: '1.0.0' });
  await client.connect(transport);
  return { client, root };
}

// Needs "npm run build" first; CI builds before running the tests.
describe.skipIf(!existsSync(cli))('built server over stdio', () => {
  it('initializes and lists every tool', async () => {
    const { client } = await start();
    try {
      expect(client.getServerVersion()?.name).toBe('scoped-shell');
      const { tools } = await client.listTools();
      expect(tools.map((t) => t.name).sort()).toEqual([
        'check_command',
        'get_permission_request',
        'list_allowed_commands',
        'list_folders',
        'request_permission',
        'run_command',
      ]);
      for (const tool of tools) {
        expect(tool.inputSchema.type).toBe('object');
      }
    } finally {
      await client.close();
    }
  });

  it('runs an allowed command and refuses one that is not allowed', async () => {
    const { client } = await start();
    try {
      const ok = (await client.callTool({
        name: 'run_command',
        arguments: { folder: 'project', command: `${NODE} -e "console.log('e2e')"` },
      })) as CallToolResult;
      expect(ok.isError).toBeFalsy();
      expect(JSON.stringify(ok.content)).toContain('e2e');

      const refused = (await client.callTool({
        name: 'run_command',
        arguments: { folder: 'project', command: 'definitely-not-allowed' },
      })) as CallToolResult;
      expect(refused.isError).toBe(true);
      expect(JSON.stringify(refused.content)).toMatch(/permission/i);
    } finally {
      await client.close();
    }
  });
});
