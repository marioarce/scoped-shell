#!/usr/bin/env node
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { parseArgs } from 'node:util';
import { AuditLog } from './audit.js';
import { ConfigError, defaultConfigPath, loadConfig, sampleConfig, stateDir } from './config.js';
import { terminateAll } from './runner.js';
import { createServer } from './server.js';
import { ScopedShell, UserError } from './shell.js';
import { Store, type GrantScope, type PermissionRequest } from './store.js';
import { VERSION } from './version.js';

const HELP = `scoped-shell-mcp ${VERSION}
An MCP server that runs terminal commands only inside folders you allow.

Usage:
  scoped-shell-mcp [serve]              Start the MCP server on stdio (default)
  scoped-shell-mcp init [--force]       Create a starter configuration file
  scoped-shell-mcp validate             Check the configuration and list folders
  scoped-shell-mcp check <folder> <command...>
                                        Show whether a command would be allowed
  scoped-shell-mcp pending              List permission requests waiting for you
  scoped-shell-mcp approve <id> [--scope once|session|always]
                                        Approve a request (asks for confirmation)
  scoped-shell-mcp deny <id>            Deny a request
  scoped-shell-mcp grants               List permanent permissions
  scoped-shell-mcp revoke <folder> <pattern>
                                        Remove a permanent permission

Options:
  -c, --config <path>   Configuration file (default: ${displayPath(defaultConfigPath())})
  -h, --help            Show this help
  -v, --version         Show the version

Environment:
  SCOPED_SHELL_CONFIG   Configuration file path
  SCOPED_SHELL_HOME     State directory for grants, requests and the audit log
`;

async function main(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      config: { type: 'string', short: 'c' },
      force: { type: 'boolean' },
      scope: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
      version: { type: 'boolean', short: 'v' },
    },
  });
  if (values.help) {
    process.stdout.write(HELP);
    return 0;
  }
  if (values.version) {
    process.stdout.write(`${VERSION}\n`);
    return 0;
  }
  const configPath = values.config ? path.resolve(values.config) : defaultConfigPath();
  const [command = 'serve', ...rest] = positionals;
  const store = new Store(stateDir());

  switch (command) {
    case 'serve':
      return serve(configPath);
    case 'init':
      return init(configPath, values.force ?? false);
    case 'validate':
      return validate(configPath);
    case 'check':
      return check(configPath, rest);
    case 'pending':
      return pending(store);
    case 'approve':
      return decide(store, rest[0], 'approved', values.scope, configPath);
    case 'deny':
      return decide(store, rest[0], 'denied', undefined, configPath);
    case 'grants':
      return grants(store);
    case 'revoke':
      return revoke(store, rest);
    default:
      throw new UserError(`Unknown command "${command}". Run "scoped-shell-mcp --help" for usage.`);
  }
}

async function serve(configPath: string): Promise<number> {
  const shell = new ScopedShell({ configPath });
  for (const warning of shell.getConfig().warnings) {
    process.stderr.write(`scoped-shell: warning: ${warning}\n`);
  }
  const server = createServer(shell);
  await server.connect(new StdioServerTransport());
  process.stderr.write(
    `scoped-shell ${VERSION} ready with ${shell.getConfig().folders.length} folder(s) from ${configPath}\n`,
  );
  // Stop running commands and exit when the client goes away or the process is asked to stop.
  let stopping = false;
  const shutdown = (reason: string, code: number): void => {
    if (stopping) return;
    stopping = true;
    process.stderr.write(`scoped-shell: shutting down (${reason})\n`);
    void terminateAll().finally(() => process.exit(code));
  };
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
    process.on(signal, () => shutdown(signal, 0));
  }
  process.stdin.on('end', () => shutdown('client closed stdin', 0));
  process.stdin.on('close', () => shutdown('client closed stdin', 0));
  process.on('uncaughtException', (error) => {
    process.stderr.write(`scoped-shell: unexpected error: ${error.stack ?? error.message}\n`);
    shutdown('unexpected error', 1);
  });
  process.on('unhandledRejection', (reason) => {
    process.stderr.write(`scoped-shell: unhandled rejection: ${String(reason)}\n`);
    shutdown('unhandled rejection', 1);
  });
  return 0;
}

function init(configPath: string, force: boolean): number {
  if (existsSync(configPath) && !force) {
    throw new UserError(`${configPath} already exists. Use --force to overwrite it.`);
  }
  mkdirSync(path.dirname(configPath), { recursive: true, mode: 0o700 });
  writeFileSync(configPath, `${JSON.stringify(sampleConfig(), null, 2)}\n`, { mode: 0o600 });
  process.stdout.write(
    [
      `Created ${configPath}`,
      '',
      'Next steps:',
      '  1. Edit the file: set each folder path and the commands allowed in it.',
      '  2. Check it with: scoped-shell-mcp validate',
      '  3. Add the server to your MCP client (see the README for examples).',
      '',
    ].join('\n'),
  );
  return 0;
}

function validate(configPath: string): number {
  const config = loadConfig(configPath);
  const out: string[] = [`Configuration OK: ${config.sourcePath}`, ''];
  for (const folder of config.folders) {
    out.push(`${folder.name}  ${folder.root}`);
    out.push(`  allow: ${folder.allow.map((p) => p.source).join(', ') || '(none)'}`);
    if (folder.deny.length) out.push(`  deny:  ${folder.deny.map((p) => p.source).join(', ')}`);
  }
  out.push('', `Denied everywhere: ${config.globalDeny.map((p) => p.source).join(', ')}`);
  out.push(`Audit log: ${config.auditLog ?? 'disabled'}`);
  for (const warning of config.warnings) out.push(`Warning: ${warning}`);
  process.stdout.write(`${out.join('\n')}\n`);
  return 0;
}

function check(configPath: string, args: string[]): number {
  const [folder, ...commandParts] = args;
  if (!folder || commandParts.length === 0) {
    throw new UserError('Usage: scoped-shell-mcp check <folder> <command...>');
  }
  const shell = new ScopedShell({ configPath });
  const prepared = shell.prepare(folder, commandParts.join(' '));
  const { decision } = prepared;
  const message =
    decision.kind === 'allow'
      ? `ALLOW  "${prepared.command}" matches "${decision.pattern}" (${decision.source})`
      : decision.kind === 'deny'
        ? `DENY   ${decision.reason}`
        : `ASK    ${decision.reason}`;
  process.stdout.write(`${message}\n`);
  return decision.kind === 'allow' ? 0 : 2;
}

function pending(store: Store): number {
  const requests = store.listRequests('pending');
  if (requests.length === 0) {
    process.stdout.write('No pending permission requests.\n');
    return 0;
  }
  for (const request of requests) {
    process.stdout.write(`${describeRequest(request)}\n\n`);
  }
  return 0;
}

async function decide(
  store: Store,
  id: string | undefined,
  status: 'approved' | 'denied',
  scopeOption: string | undefined,
  configPath: string,
): Promise<number> {
  if (!id) throw new UserError(`Usage: scoped-shell-mcp ${status === 'approved' ? 'approve' : 'deny'} <id>`);
  const request = store.getRequest(id);
  if (!request) throw new UserError(`No permission request with id "${id}".`);
  if (request.status !== 'pending') throw new UserError(`Request ${id} was already ${request.status}.`);

  if (status === 'denied') {
    store.updateRequest({ ...request, status, decidedAt: new Date().toISOString() });
    audit(configPath, request, 'denied');
    process.stdout.write(`Denied request ${id}.\n`);
    return 0;
  }

  // Approvals must come from a person at a terminal, never from a spawned process.
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new UserError('Approving requires an interactive terminal.');
  }
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    process.stdout.write(`${describeRequest(request)}\n\n`);
    let scope = parseScope(scopeOption);
    if (!scope) {
      const answer = await rl.question(
        `Allow [o]nce, for this [s]ession, or [a]lways ("${request.pattern}")? [o/s/a] `,
      );
      scope = parseScope(answer.trim());
      if (!scope) throw new UserError('No scope chosen; nothing was approved.');
    }
    const what = scope === 'once' ? request.command : request.pattern;
    const confirm = await rl.question(`Approve "${what}" (${scope}) in folder "${request.folder}"? [y/N] `);
    if (!/^y(es)?$/i.test(confirm.trim())) {
      process.stdout.write('Nothing was approved.\n');
      return 1;
    }
    if (scope === 'always') {
      store.addGrant({
        folder: request.folder,
        root: request.root,
        pattern: request.pattern,
        reason: request.reason,
      });
    }
    store.updateRequest({ ...request, status, scope, decidedAt: new Date().toISOString() });
    audit(configPath, request, 'approved', scope);
    process.stdout.write(`Approved request ${id} (${scope}).\n`);
    return 0;
  } finally {
    rl.close();
  }
}

function grants(store: Store): number {
  const list = store.listGrants();
  if (list.length === 0) {
    process.stdout.write('No permanent permissions.\n');
    return 0;
  }
  for (const grant of list) {
    process.stdout.write(`${grant.folder}  ${grant.pattern}  (granted ${grant.grantedAt})\n`);
  }
  return 0;
}

function revoke(store: Store, args: string[]): number {
  const [folder, ...patternParts] = args;
  if (!folder || patternParts.length === 0) {
    throw new UserError('Usage: scoped-shell-mcp revoke <folder> <pattern>');
  }
  const pattern = patternParts.join(' ');
  if (!store.removeGrant(folder, pattern)) {
    throw new UserError(`No permanent permission "${pattern}" for folder "${folder}".`);
  }
  process.stdout.write(`Revoked "${pattern}" for folder "${folder}".\n`);
  return 0;
}

function parseScope(value: string | undefined): GrantScope | undefined {
  switch (value?.toLowerCase()) {
    case 'o':
    case 'once':
      return 'once';
    case 's':
    case 'session':
      return 'session';
    case 'a':
    case 'always':
      return 'always';
    case undefined:
    case '':
      return undefined;
    default:
      throw new UserError(`Unknown scope "${value}". Use once, session or always.`);
  }
}

function describeRequest(request: PermissionRequest): string {
  return [
    `Request ${request.id}  (${request.createdAt})`,
    `  folder:  ${request.folder} (${request.cwd})`,
    `  command: ${request.command}`,
    `  pattern: ${request.pattern}`,
    request.reason ? `  reason:  ${request.reason}` : undefined,
  ]
    .filter(Boolean)
    .join('\n');
}

function audit(
  configPath: string,
  request: PermissionRequest,
  outcome: 'approved' | 'denied',
  scope?: GrantScope,
): void {
  let file: string | null = path.join(stateDir(), 'audit.log');
  try {
    file = loadConfig(configPath).auditLog;
  } catch {
    // Fall back to the default location.
  }
  new AuditLog(file).write({
    type: 'permission',
    folder: request.folder,
    command: request.command,
    pattern: scope === 'once' ? request.command : request.pattern,
    outcome,
    scope,
    via: 'cli',
    requestId: request.id,
  });
}

function displayPath(value: string): string {
  const home = process.env.HOME ?? process.env.USERPROFILE;
  return home && value.startsWith(home) ? `~${value.slice(home.length)}` : value;
}

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    if (error instanceof UserError || error instanceof ConfigError) {
      process.stderr.write(`${error.message}\n`);
    } else {
      process.stderr.write(`scoped-shell: ${(error as Error).stack ?? String(error)}\n`);
    }
    process.exitCode = 1;
  },
);
