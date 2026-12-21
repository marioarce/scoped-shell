import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { compilePattern, type CompiledPattern } from './matcher.js';
import type { InheritEnv } from './env.js';
import type { PowerShellHost } from './windows.js';

export const CONFIG_VERSION = 1;

/** Commands that are never allowed, whatever a folder's allow list or a grant says. */
export const BUILTIN_DENY: readonly string[] = [
  'sudo *',
  'su *',
  'doas *',
  'runas *',
  'scoped-shell-mcp *',
  // PowerShell cmdlets that run arbitrary code or programs.
  'Invoke-Expression *',
  'Invoke-Command *',
  'Invoke-Item *',
  'Start-Process *',
  'Set-ExecutionPolicy *',
];

const settingsSchema = z
  .object({
    timeoutSeconds: z
      .number()
      .int()
      .positive()
      .max(86_400)
      .optional()
      .describe('Stop a command after this many seconds (default 120)'),
    maxOutputBytes: z
      .number()
      .int()
      .positive()
      .max(64 * 1024 * 1024)
      .optional()
      .describe('Maximum bytes of stdout and of stderr returned per command (default 1 MiB)'),
    restrictPathArguments: z
      .boolean()
      .optional()
      .describe('Refuse arguments that refer to paths outside the folder (default true)'),
    allowPermissionRequests: z
      .boolean()
      .optional()
      .describe('Let the client ask the user to allow commands that are not listed (default true)'),
    env: z.record(z.string(), z.string()).optional().describe('Extra environment variables for commands'),
    inheritEnv: z
      .enum(['safe', 'all'])
      .optional()
      .describe(
        'Environment passed to commands: "safe" (default) passes common non-secret variables only, "all" passes everything',
      ),
    passEnv: z
      .array(z.string().min(1))
      .optional()
      .describe('Names of extra variables to pass to commands from the server environment'),
    powershell: z
      .enum(['powershell', 'pwsh'])
      .optional()
      .describe(
        'Windows only: run PowerShell cmdlets with Windows PowerShell or PowerShell 7 (default powershell)',
      ),
  })
  .strict();

const folderSchema = settingsSchema
  .extend({
    name: z
      .string()
      .min(1)
      .regex(/^[A-Za-z0-9._-]+$/, 'Use letters, digits, dots, dashes and underscores only')
      .describe('Short name used to refer to the folder'),
    path: z
      .string()
      .min(1)
      .describe('Folder path; ~ is your home directory and relative paths start at the configuration file'),
    description: z.string().optional().describe('Explains to the client what the folder is for'),
    allow: z.array(z.string().min(1)).default([]).describe('Command patterns allowed in this folder'),
    deny: z
      .array(z.string().min(1))
      .default([])
      .describe('Command patterns refused in this folder, even when allowed or granted'),
  })
  .strict();

export const configSchema = z
  .object({
    $schema: z.string().optional(),
    version: z.literal(CONFIG_VERSION).default(CONFIG_VERSION),
    defaults: settingsSchema.default({}).describe('Settings used by every folder unless it overrides them'),
    deny: z.array(z.string().min(1)).default([]).describe('Command patterns refused in every folder'),
    auditLog: z
      .union([z.string().min(1), z.literal(false)])
      .optional()
      .describe('Audit log file (default ~/.scoped-shell/audit.log), or false to turn it off'),
    folders: z
      .array(folderSchema)
      .min(1, 'Add at least one folder')
      .describe('Folders where commands may run'),
  })
  .strict();

export type RawConfig = z.input<typeof configSchema>;

export interface FolderPolicy {
  name: string;
  description?: string;
  /** Path as written in the configuration. */
  configuredPath: string;
  /** Absolute, symlink-resolved path. */
  root: string;
  allow: CompiledPattern[];
  deny: CompiledPattern[];
  timeoutMs: number;
  maxOutputBytes: number;
  restrictPathArguments: boolean;
  allowPermissionRequests: boolean;
  env: Record<string, string>;
  inheritEnv: InheritEnv;
  passEnv: string[];
  powershell: PowerShellHost;
}

export interface LoadedConfig {
  sourcePath: string;
  folders: FolderPolicy[];
  globalDeny: CompiledPattern[];
  auditLog: string | null;
  warnings: string[];
}

export const DEFAULTS = {
  timeoutSeconds: 120,
  maxOutputBytes: 1024 * 1024,
  restrictPathArguments: true,
  allowPermissionRequests: true,
  inheritEnv: 'safe',
  powershell: 'powershell',
} as const;

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

/** Directory holding configuration, grants, pending requests and the audit log. */
export function stateDir(): string {
  const fromEnv = process.env.SCOPED_SHELL_HOME;
  return fromEnv ? path.resolve(expandHome(fromEnv)) : path.join(homedir(), '.scoped-shell');
}

export function defaultConfigPath(): string {
  const fromEnv = process.env.SCOPED_SHELL_CONFIG;
  return fromEnv ? path.resolve(expandHome(fromEnv)) : path.join(stateDir(), 'config.json');
}

export function expandHome(value: string): string {
  if (value === '~') return homedir();
  if (value.startsWith('~/') || value.startsWith('~\\')) {
    return path.join(homedir(), value.slice(2));
  }
  return value;
}

export function loadConfig(configPath = defaultConfigPath()): LoadedConfig {
  if (!existsSync(configPath)) {
    throw new ConfigError(
      `Configuration file not found: ${configPath}\nCreate one with: scoped-shell-mcp init`,
    );
  }
  let json: unknown;
  try {
    json = JSON.parse(readFileSync(configPath, 'utf8'));
  } catch (error) {
    throw new ConfigError(`Could not parse ${configPath}: ${(error as Error).message}`);
  }
  return parseConfig(json, configPath);
}

export function parseConfig(json: unknown, sourcePath: string): LoadedConfig {
  const parsed = configSchema.safeParse(json);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `  - ${issue.path.join('.') || '(root)'}: ${issue.message}${hintFor(issue)}`)
      .join('\n');
    throw new ConfigError(`Invalid configuration in ${sourcePath}:\n${details}`);
  }
  const raw = parsed.data;
  const warnings: string[] = [];
  const baseDir = path.dirname(sourcePath);
  const names = new Set<string>();
  const roots = new Map<string, string>();

  const folders = raw.folders.map((folder): FolderPolicy => {
    if (names.has(folder.name)) {
      throw new ConfigError(`Duplicate folder name "${folder.name}" in ${sourcePath}`);
    }
    names.add(folder.name);

    const absolute = path.resolve(baseDir, expandHome(folder.path));
    if (!existsSync(absolute) || !statSync(absolute).isDirectory()) {
      throw new ConfigError(`Folder "${folder.name}" does not exist or is not a directory: ${absolute}`);
    }
    const root = realpathSync.native(absolute);
    const other = roots.get(root);
    if (other) {
      warnings.push(`Folders "${other}" and "${folder.name}" point to the same directory (${root}).`);
    }
    roots.set(root, folder.name);
    if (root === path.parse(root).root) {
      warnings.push(`Folder "${folder.name}" is a filesystem root (${root}); this gives very broad access.`);
    } else if (root === safeRealpath(homedir())) {
      warnings.push(`Folder "${folder.name}" is your home directory; consider a narrower folder.`);
    }

    const pick = <K extends keyof typeof DEFAULTS>(key: K): (typeof DEFAULTS)[K] =>
      (folder[key] ?? raw.defaults[key] ?? DEFAULTS[key]) as (typeof DEFAULTS)[K];

    return {
      name: folder.name,
      description: folder.description,
      configuredPath: folder.path,
      root,
      allow: compileAll(folder.allow, `folders.${folder.name}.allow`),
      deny: compileAll(folder.deny, `folders.${folder.name}.deny`),
      timeoutMs: pick('timeoutSeconds') * 1000,
      maxOutputBytes: pick('maxOutputBytes'),
      restrictPathArguments: pick('restrictPathArguments'),
      allowPermissionRequests: pick('allowPermissionRequests'),
      env: { ...(raw.defaults.env ?? {}), ...(folder.env ?? {}) },
      inheritEnv: pick('inheritEnv'),
      passEnv: [...new Set([...(raw.defaults.passEnv ?? []), ...(folder.passEnv ?? [])])],
      powershell: folder.powershell ?? raw.defaults.powershell ?? DEFAULTS.powershell,
    };
  });

  let auditLog: string | null;
  if (raw.auditLog === false) {
    auditLog = null;
  } else if (typeof raw.auditLog === 'string') {
    auditLog = path.resolve(baseDir, expandHome(raw.auditLog));
  } else {
    auditLog = path.join(stateDir(), 'audit.log');
  }

  return {
    sourcePath,
    folders,
    globalDeny: compileAll([...BUILTIN_DENY, ...raw.deny], 'deny'),
    auditLog,
    warnings,
  };
}

const FOLDER_SETTINGS = new Set(Object.keys(settingsSchema.shape));

function hintFor(issue: z.core.$ZodIssue): string {
  if (issue.code !== 'unrecognized_keys' || issue.path.length !== 0) return '';
  const misplaced = issue.keys.filter((key) => FOLDER_SETTINGS.has(key));
  return misplaced.length
    ? ` (${misplaced.map((k) => `"${k}"`).join(', ')} must go inside "defaults" or a folder)`
    : '';
}

function compileAll(patterns: readonly string[], where: string): CompiledPattern[] {
  return patterns.map((pattern) => {
    try {
      return compilePattern(pattern);
    } catch (error) {
      throw new ConfigError(`Invalid command pattern in ${where}: ${(error as Error).message}`);
    }
  });
}

function safeRealpath(value: string): string {
  try {
    return realpathSync.native(value);
  } catch {
    return value;
  }
}

export function sampleConfig(): RawConfig {
  const isWindows = process.platform === 'win32';
  return {
    $schema: 'https://raw.githubusercontent.com/marioarce/scoped-shell/main/schema/config.schema.json',
    version: CONFIG_VERSION,
    defaults: {
      timeoutSeconds: DEFAULTS.timeoutSeconds,
      maxOutputBytes: DEFAULTS.maxOutputBytes,
      restrictPathArguments: true,
      allowPermissionRequests: true,
    },
    deny: isWindows
      ? ['format *', 'diskpart *', 'shutdown *', 'Stop-Computer *', 'Restart-Computer *']
      : ['shutdown *', 'reboot *', 'mkfs *'],
    folders: [
      {
        name: 'example',
        path: isWindows ? '~\\Downloads\\example' : '~/Downloads/example',
        description: 'Replace with a folder you want to expose.',
        allow: isWindows
          ? [
              'dir',
              'dir *',
              'Get-ChildItem *',
              'git status',
              'git log *',
              'git diff *',
              'dotnet build *',
              'dotnet test *',
            ]
          : ['ls', 'ls *', 'cat *', 'git status', 'git diff *', 'dotnet build *', 'dotnet test *'],
        deny: ['git push *'],
      },
    ],
  };
}
