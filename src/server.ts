import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import type { RunResult } from './runner.js';
import {
  ScopedShell,
  UserError,
  type PermissionPrompt,
  type PreparedCommand,
  type PromptAnswer,
  type Prompter,
} from './shell.js';
import { formatCommand } from './tokenize.js';
import { VERSION } from './version.js';

const INSTRUCTIONS = `scoped-shell runs terminal commands inside folders the user has configured.
Each folder has its own allow list of command patterns; anything else needs the user's permission.

How to use it:
- Call list_folders first, then list_allowed_commands for the folder you need.
- Call run_command with the folder name and a single command. Commands run without a shell: pipes, redirection, &&, ; and variable expansion are not available, so run one command at a time.
- On Windows, cmd.exe built-ins (dir, type, copy, ...) and PowerShell cmdlets (Verb-Noun names such as Get-ChildItem) can be run directly when they are allowed.
- If a command is not allowed, call request_permission with a short reason. The user approves or denies it. If the request is queued, tell the user the approval command it returns and call get_permission_request later.
- Never try to work around a denied command.`;

/** Annotations shared by the tools that only read state and never change anything. */
const READ_ONLY = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
} as const;

/** Creates the MCP server and registers its tools. */
export function createServer(shell: ScopedShell): McpServer {
  const server = new McpServer(
    { name: 'scoped-shell', version: VERSION },
    { instructions: INSTRUCTIONS, capabilities: { tools: {} } },
  );

  server.server.oninitialized = () => {
    const client = server.server.getClientVersion();
    if (client) shell.setClient(`${client.name}/${client.version}`);
  };

  const canPrompt = (): boolean => Boolean(server.server.getClientCapabilities()?.elicitation);
  const prompter: Prompter = async (prompt) => (canPrompt() ? askUser(server, prompt) : null);

  server.registerTool(
    'list_folders',
    {
      title: 'List folders',
      description:
        "Lists the folders where commands can run, with each folder's path, description and number of allowed patterns. " +
        'Call this first: the folder names it returns are the values the other tools take as "folder". ' +
        'Takes no arguments and changes nothing.',
      inputSchema: {},
      annotations: READ_ONLY,
    },
    () =>
      guard(() => {
        const { folders } = shell.getConfig();
        const lines = folders.map(
          (f) =>
            `- ${f.name}: ${f.root}${f.description ? ` (${f.description})` : ''} — ${f.allow.length} allowed pattern(s)`,
        );
        return text(`Configured folders:\n${lines.join('\n')}`);
      }),
  );

  server.registerTool(
    'list_allowed_commands',
    {
      title: 'List allowed commands',
      description:
        "Shows the full rule set of one folder: the command patterns allowed by configuration and by the user's permissions " +
        '(permanent, this session, once), the patterns denied in the folder and everywhere, the timeout and output limit, ' +
        'and whether paths outside the folder and permission requests are allowed. A trailing * matches any remaining arguments. ' +
        'Use it to see what you can run in a folder; to test one specific command, use check_command instead. Changes nothing.',
      inputSchema: { folder: z.string().describe('Folder name, exactly as returned by list_folders') },
      annotations: READ_ONLY,
    },
    ({ folder }) =>
      guard(() => {
        const policy = shell.getFolder(folder);
        const grants = shell.listGrants(policy);
        const config = shell.getConfig();
        return text(
          [
            `Folder: ${policy.name} (${policy.root})`,
            section(
              'Allowed by configuration',
              policy.allow.map((p) => p.source),
            ),
            section('Allowed by user permission (permanent)', grants.permanent),
            section('Allowed for this session', grants.session),
            section('Allowed once', grants.once),
            section(
              'Denied in this folder',
              policy.deny.map((p) => p.source),
            ),
            section(
              'Denied everywhere',
              config.globalDeny.map((p) => p.source),
            ),
            `Timeout: ${policy.timeoutMs / 1000}s. Output limit: ${policy.maxOutputBytes} bytes per stream.`,
            `Paths outside the folder: ${policy.restrictPathArguments ? 'refused' : 'allowed'}.`,
            `Permission requests: ${policy.allowPermissionRequests ? 'enabled' : 'disabled'}.`,
          ].join('\n\n'),
        );
      }),
  );

  server.registerTool(
    'check_command',
    {
      title: 'Check a command',
      description:
        'Dry run for one specific command: reports whether it would be allowed (and by which pattern), denied (and why), ' +
        "or would need the user's permission, without running it or asking the user anything. " +
        'Use it before run_command when unsure; for the full list of rules in a folder, use list_allowed_commands. ' +
        'Refuses commands with shell operators or unknown folders with an error. Changes nothing.',
      inputSchema: commandInput(),
      annotations: READ_ONLY,
    },
    ({ folder, command, cwd }) =>
      guard(() => {
        const prepared = shell.prepare(folder, command, cwd);
        const { decision } = prepared;
        switch (decision.kind) {
          case 'allow':
            return text(
              `Allowed: "${prepared.command}" matches "${decision.pattern}" (${describeSource(decision.source)}).`,
            );
          case 'deny':
            return text(`Denied: ${decision.reason}`);
          case 'ask':
            return text(`Needs permission: ${decision.reason} Use request_permission to ask the user.`);
        }
      }),
  );

  server.registerTool(
    'run_command',
    {
      title: 'Run a command',
      description:
        'Runs one command in a configured folder and returns its exit code, stdout and stderr, as text and as structured content. ' +
        'The command runs directly, without a shell: no pipes, redirection, chaining or variable expansion, so run one command at a time. ' +
        "It runs with the user's permissions and can change files, so call check_command first when unsure. " +
        'The result is marked as an error when the command exits non-zero, times out, is cancelled or cannot start, and long output is shortened ' +
        'in the middle. If the command is not allowed and the client supports prompts, the user is asked for permission and the command runs ' +
        'once approved; otherwise the call fails and tells you to call request_permission. Denied commands are never run. Every call is recorded in the audit log.',
      inputSchema: {
        ...commandInput(),
        timeout_seconds: z
          .number()
          .int()
          .positive()
          .optional()
          .describe('Stop the command after this many seconds (cannot exceed the folder limit)'),
      },
      outputSchema: runOutputShape,
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    ({ folder, command, cwd, timeout_seconds }, extra) =>
      guardAsync(async () => {
        let prepared = shell.prepare(folder, command, cwd);
        if (prepared.decision.kind === 'deny') {
          shell.recordDenied(prepared, prepared.decision.reason);
          return error(`Denied: ${prepared.decision.reason}`);
        }
        if (prepared.decision.kind === 'ask') {
          if (!canPrompt()) {
            return error(
              `Needs permission: ${prepared.decision.reason} Call request_permission with this command and a short reason so the user can approve it.`,
            );
          }
          const outcome = await shell.requestPermission(prepared, { prompter });
          if (outcome.status !== 'approved') {
            const verb = outcome.status === 'denied' ? 'denied' : 'did not grant';
            return error(`The user ${verb} permission to run "${prepared.command}". Do not retry it.`);
          }
          prepared = shell.prepare(folder, command, cwd);
          if (prepared.decision.kind !== 'allow') {
            return error(`Could not run "${prepared.command}" after permission was granted.`);
          }
        }
        const result = await shell.run(prepared, { timeoutSeconds: timeout_seconds, signal: extra.signal });
        return formatRun(prepared, result);
      }),
  );

  server.registerTool(
    'request_permission',
    {
      title: 'Request permission',
      description:
        'Asks the user to allow a command that is not on the allow list, with a short reason. ' +
        'Use it after check_command or run_command says the command needs permission; it does not run the command. ' +
        'Optionally propose a broader pattern (for example "npm install *") that the user can allow for the session or permanently. ' +
        'If the client can prompt, the user answers right away and the result says what was approved or denied. ' +
        'Otherwise the request is queued: the result gives a request id and the command the user must run in their own terminal, ' +
        'and you check the decision later with get_permission_request. Deny rules and paths outside the folder cannot be unlocked this way. ' +
        'After approval, call run_command. Never retry a denied command.',
      inputSchema: {
        ...commandInput(),
        reason: z.string().min(1).max(500).describe('Why the command is needed, shown to the user'),
        pattern: z
          .string()
          .optional()
          .describe(
            'Optional broader pattern to allow, which must match the command (for example "npm install *")',
          ),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    ({ folder, command, cwd, reason, pattern }) =>
      guardAsync(async () => {
        const prepared = shell.prepare(folder, command, cwd);
        const outcome = await shell.requestPermission(prepared, { pattern, reason, prompter });
        switch (outcome.status) {
          case 'approved':
            return text(
              `Approved (${outcome.scope}): "${outcome.pattern}" can now run in folder "${prepared.folder.name}". Call run_command to run it.`,
            );
          case 'denied':
            return error(`The user denied permission to run "${prepared.command}". Do not retry it.`);
          case 'cancelled':
            return error(`The user dismissed the permission request for "${prepared.command}".`);
          case 'pending':
            return text(
              [
                `Permission request ${outcome.request.id} is waiting for the user.`,
                `Ask the user to run this in their own terminal:`,
                ``,
                `  ${cliCommand()} approve ${outcome.request.id}`,
                ``,
                `(or "${cliCommand()} deny ${outcome.request.id}"). Then call get_permission_request with id "${outcome.request.id}" to check the decision.`,
              ].join('\n'),
            );
        }
      }),
  );

  server.registerTool(
    'get_permission_request',
    {
      title: 'Get permission request',
      description:
        'Returns the status of a queued permission request (pending, approved with its scope, or denied). ' +
        'Only needed when request_permission queued the request instead of answering; if it is still pending, ' +
        'wait for the user rather than polling. Fails when the id was not created in this session. Approval does not run the command: call run_command. Changes nothing.',
      inputSchema: {
        id: z.string().describe('The request id returned by request_permission, for example "1a2b3c4d"'),
      },
      annotations: READ_ONLY,
    },
    ({ id }) =>
      guard(() => {
        const request = shell.getRequest(id);
        if (!request || request.serverId !== shell.serverId) {
          return error(`No permission request "${id}" was made in this session.`);
        }
        if (request.status === 'pending') {
          return text(`Request ${id} for "${request.command}" is still waiting for the user.`);
        }
        if (request.status === 'denied') {
          return text(`Request ${id} for "${request.command}" was denied. Do not retry it.`);
        }
        const what = request.scope === 'once' ? request.command : request.pattern;
        return text(
          `Request ${id} was approved (${request.scope}): "${what}" can now run in folder "${request.folder}".`,
        );
      }),
  );

  return server;
}

/**
 * The command the user should type to reach this installation's command line:
 * `npx scoped-shell-mcp` when started through npx, otherwise the script that is running.
 */
export function cliCommand(argv: readonly string[] = process.argv, execPath = process.execPath): string {
  const script = argv[1];
  if (!script || /[\\/]_npx[\\/]/.test(script)) return 'npx scoped-shell-mcp';
  if (/[\\/]bin[\\/]scoped-shell-mcp(\.cmd)?$/.test(script)) return 'scoped-shell-mcp';
  return formatCommand([execPath, script]);
}

async function askUser(server: McpServer, prompt: PermissionPrompt): Promise<PromptAnswer> {
  const lines = [
    `Allow this command in folder "${prompt.folder.name}"?`,
    ``,
    `  ${prompt.command}`,
    ``,
    `Working directory: ${prompt.cwd}`,
  ];
  if (prompt.reason) lines.push(`Reason given: ${prompt.reason}`);
  if (prompt.pattern !== prompt.command)
    lines.push(`Pattern to allow for the session or permanently: ${prompt.pattern}`);

  const result = await server.server.elicitInput({
    mode: 'form',
    message: lines.join('\n'),
    requestedSchema: {
      type: 'object',
      properties: {
        decision: {
          type: 'string',
          title: 'Decision',
          oneOf: [
            { const: 'once', title: 'Allow once' },
            { const: 'session', title: 'Allow for this session' },
            { const: 'always', title: 'Always allow in this folder' },
            { const: 'deny', title: 'Deny' },
          ],
          default: 'deny',
        },
      },
      required: ['decision'],
    },
  });
  if (result.action !== 'accept') {
    return result.action === 'decline' ? 'deny' : 'cancel';
  }
  const decision = result.content?.decision;
  return decision === 'once' || decision === 'session' || decision === 'always' ? decision : 'deny';
}

function commandInput() {
  return {
    folder: z.string().describe('Folder name, exactly as returned by list_folders'),
    command: z
      .string()
      .min(1)
      .describe(
        'One command line, for example "dotnet build -c Release". No pipes, redirection, && or ;. Quote arguments that contain spaces',
      ),
    cwd: z
      .string()
      .optional()
      .describe(
        'Optional subdirectory of the folder to run in, relative to the folder (default: the folder itself). Cannot point outside the folder',
      ),
  };
}

/** Machine-readable result of run_command, returned as structuredContent next to the text. */
const runOutputShape = {
  command: z.string().describe('The command that ran'),
  folder: z.string().describe('Folder the command ran in'),
  cwd: z.string().describe('Working directory the command ran in'),
  exitCode: z.number().int().nullable().describe('Exit code, or null when stopped by a signal or a timeout'),
  signal: z.string().nullable().describe('Signal that stopped the command, if any'),
  timedOut: z.boolean().describe('True when the command was stopped after the time limit'),
  cancelled: z.boolean().describe('True when the request was cancelled and the command was stopped'),
  durationMs: z.number().int().describe('How long the command ran'),
  stdout: z.string().describe('Standard output (the middle is omitted when truncated)'),
  stderr: z.string().describe('Standard error (the middle is omitted when truncated)'),
  truncated: z.boolean().describe('True when output was shortened to the folder limit'),
};

function formatRun(prepared: PreparedCommand, result: RunResult): CallToolResult {
  if (result.spawnError) {
    return error(`Could not start "${prepared.command}": ${result.spawnError}`);
  }
  const status = result.timedOut
    ? `Timed out after ${Math.round(result.durationMs / 1000)}s and was stopped.`
    : result.cancelled
      ? 'Cancelled.'
      : result.signal
        ? `Stopped by signal ${result.signal}.`
        : `Exit code: ${result.exitCode}`;
  const parts = [
    `$ ${prepared.command}`,
    `Folder: ${prepared.folder.name} (${prepared.cwd})`,
    `${status} Duration: ${result.durationMs} ms.`,
  ];
  if (result.truncated) parts.push('Output was truncated; the middle part was omitted.');
  parts.push(`--- stdout ---\n${result.stdout || '(empty)'}`);
  if (result.stderr) parts.push(`--- stderr ---\n${result.stderr}`);
  const failed = result.timedOut || result.cancelled || result.exitCode !== 0;
  return {
    content: [{ type: 'text', text: parts.join('\n') }],
    structuredContent: {
      command: prepared.command,
      folder: prepared.folder.name,
      cwd: prepared.cwd,
      exitCode: result.exitCode,
      signal: result.signal,
      timedOut: result.timedOut,
      cancelled: result.cancelled,
      durationMs: result.durationMs,
      stdout: result.stdout,
      stderr: result.stderr,
      truncated: result.truncated,
    },
    isError: failed,
  };
}

function describeSource(source: string): string {
  switch (source) {
    case 'config':
      return 'configuration';
    case 'grant':
      return 'permanent permission';
    case 'session':
      return 'permission for this session';
    default:
      return 'one-time permission';
  }
}

function section(title: string, items: readonly string[]): string {
  return `${title}:\n${items.length ? items.map((i) => `  - ${i}`).join('\n') : '  (none)'}`;
}

function text(value: string): CallToolResult {
  return { content: [{ type: 'text', text: value }] };
}

function error(value: string): CallToolResult {
  return { content: [{ type: 'text', text: value }], isError: true };
}

function guard(fn: () => CallToolResult): CallToolResult {
  try {
    return fn();
  } catch (e) {
    return handle(e);
  }
}

async function guardAsync(fn: () => Promise<CallToolResult>): Promise<CallToolResult> {
  try {
    return await fn();
  } catch (e) {
    return handle(e);
  }
}

function handle(e: unknown): CallToolResult {
  if (e instanceof UserError) return error(e.message);
  return error(`Unexpected error: ${(e as Error).message}`);
}
