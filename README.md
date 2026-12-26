<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/scoped-shell-logo-horizontal-dark.svg">
    <img src="assets/scoped-shell-logo-horizontal.svg" alt="scoped-shell" width="420">
  </picture>
</h1>

[![CI](https://github.com/marioarce/scoped-shell/actions/workflows/ci.yml/badge.svg)](https://github.com/marioarce/scoped-shell/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/scoped-shell-mcp.svg)](https://www.npmjs.com/package/scoped-shell-mcp)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![M8ven Score](https://m8ven.ai/badge/mcp/marioarce-scoped-shell-d2jqjs?v=aae17d1b2b15c81c39715018191f5f66)](https://m8ven.ai/mcp/marioarce-scoped-shell-d2jqjs?s=readme)
[![scoped-shell MCP server – quality and maintenance score on Glama](https://glama.ai/mcp/servers/marioarce/scoped-shell/badges/score.svg)](https://glama.ai/mcp/servers/marioarce/scoped-shell)

**A terminal for MCP clients that only works inside the folders you choose.**

`scoped-shell` is a [Model Context Protocol](https://modelcontextprotocol.io) server that lets any MCP client run commands on your machine, with guardrails. You list 1..N folders, and for each folder the commands allowed in it. Everything else is refused, or needs your permission first.

```text
~/Downloads/folder-01          ~/Downloads/folder-02
  rm *                           dotnet build *
  dotnet build *                 dotnet test *
  dotnet test *
```

> **Status:** `1.0.0`. Works on macOS, Windows and Linux. See the [release notes](https://github.com/marioarce/scoped-shell/releases/latest).

## Why

Chat-based MCP clients are great for planning work, but often can't run `dotnet test`, `git status` or `ffmpeg` for you. Giving a client a full terminal is risky. `scoped-shell` sits in between:

- **Per-folder allow lists.** Each folder has its own command patterns.
- **No shell.** Commands are run directly, so `dotnet build; rm -rf ~` or `ls | sh` can't slip through a pattern.
- **Locked to the folder.** The working directory, and every path argument, must stay inside the folder. Symbolic links are resolved, so a link can't be used to escape.
- **Ask before anything new.** A command that isn't allowed can be approved by you: once, for the session, or permanently.
- **No inherited credentials.** Commands get a filtered environment, so tokens and the SSH agent in your environment are not handed to them unless you name them in `passEnv`.
- **Deny rules win.** Built-in and custom deny rules (`sudo *`, `rm -rf *`) can't be overridden by any permission.
- **Audit log.** Every command, decision and permission is recorded as JSON lines.

## Quick start

Requires [Node.js](https://nodejs.org) 22.13 or newer.

```bash
# 1. Create a starter configuration at ~/.scoped-shell/config.json
npx -y scoped-shell-mcp init

# 2. Edit it: set your folders and the commands allowed in each one
open ~/.scoped-shell/config.json                   # macOS
notepad %USERPROFILE%\.scoped-shell\config.json   # Windows

# 3. Check it
npx -y scoped-shell-mcp validate
```

Then add the server to your MCP client.

### Desktop MCP clients

Most desktop clients read a JSON file with an `mcpServers` section. Add:

```json
{
  "mcpServers": {
    "scoped-shell": {
      "command": "npx",
      "args": ["-y", "scoped-shell-mcp"]
    }
  }
}
```

### VS Code

Add to `.vscode/mcp.json` (or your user settings):

```json
{
  "servers": {
    "scoped-shell": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "scoped-shell-mcp"]
    }
  }
}
```

### Any other MCP client

Run `npx -y scoped-shell-mcp` as a stdio server. To use a different configuration file, add `"--config", "/path/to/config.json"` to the arguments or set `SCOPED_SHELL_CONFIG`.

> **Tip:** MCP clients started from the Dock or Start menu may not see the `PATH` of your terminal. If a command is reported as "not found", set `PATH` in the folder's `env`, or use the full path of the executable in both the pattern and the command.

## Configuration

```json
{
  "$schema": "https://raw.githubusercontent.com/marioarce/scoped-shell/main/schema/config.schema.json",
  "version": 1,
  "defaults": {
    "timeoutSeconds": 120,
    "maxOutputBytes": 1048576,
    "restrictPathArguments": true,
    "allowPermissionRequests": true
  },
  "deny": ["shutdown *", "reboot *"],
  "folders": [
    {
      "name": "folder-01",
      "path": "~/Downloads/folder-01",
      "description": "Web API solution",
      "allow": ["rm *", "dotnet build *", "dotnet test *", "git status", "git diff *"],
      "deny": ["rm -rf *", "rm -fr *"]
    },
    {
      "name": "photos",
      "path": "~/Pictures/to-convert",
      "allow": ["ls *", "ffmpeg -i *", "sips *"],
      "timeoutSeconds": 900
    }
  ]
}
```

| Key                       | Description                                                                                          | Default                     |
| ------------------------- | ---------------------------------------------------------------------------------------------------- | --------------------------- |
| `folders[].name`          | Short name the client uses to pick the folder.                                                       | required                    |
| `folders[].path`          | Folder path. `~` is your home folder; relative paths start at the config file.                       | required                    |
| `folders[].description`   | Shown to the client.                                                                                 | none                        |
| `folders[].allow`         | Command patterns allowed in the folder.                                                              | `[]`                        |
| `folders[].deny`          | Command patterns always refused in the folder.                                                       | `[]`                        |
| `deny`                    | Command patterns refused in every folder (added to the built-in list).                               | `[]`                        |
| `timeoutSeconds`          | Stop a command after this long. Per folder or in `defaults`.                                         | `120`                       |
| `maxOutputBytes`          | Output returned per stream; the middle of longer output is omitted.                                  | `1048576`                   |
| `restrictPathArguments`   | Refuse arguments that point outside the folder.                                                      | `true`                      |
| `allowPermissionRequests` | Allow asking you for commands that aren't listed. If `false`, they're just refused.                  | `true`                      |
| `env`                     | Extra environment variables for commands. Per folder or in `defaults`.                               | `{}`                        |
| `inheritEnv`              | `safe` passes only common non-secret variables (such as `PATH` and `HOME`); `all` passes everything. | `safe`                      |
| `passEnv`                 | Names of extra variables to pass from the server's environment when `inheritEnv` is `safe`.          | `[]`                        |
| `powershell`              | Windows only: `powershell` (Windows PowerShell 5.1) or `pwsh` (PowerShell 7) for cmdlets.            | `powershell`                |
| `auditLog`                | Audit log path, or `false` to turn it off.                                                           | `~/.scoped-shell/audit.log` |

> **Tip:** Credentials are not inherited. Commands that need your SSH agent (for example `git push` over SSH) need `"passEnv": ["SSH_AUTH_SOCK"]` for that folder, which lets the commands you allow use your agent. Pass other variables the same way, one name at a time.

The configuration is reloaded automatically when the file changes. A full [JSON schema](schema/config.schema.json) is available for editor completion.

### Command patterns

Patterns are written like command lines and compared argument by argument.

| Pattern          | Matches                                     | Doesn't match        |
| ---------------- | ------------------------------------------- | -------------------- |
| `git status`     | `git status`                                | `git status --short` |
| `dotnet build *` | `dotnet build`, `dotnet build -c Release`   | `dotnet test`        |
| `npm run test:*` | `npm run test:unit`                         | `npm run build`      |
| `git * --help`   | `git log --help` (`*` alone = one argument) | `git --help`         |
| `ls *.md`        | `ls README.md`                              | `ls a.md b.md`       |
| `echo "*"`       | `echo *` (quoted = literal)                 | `echo hello`         |

- A trailing `*` matches any number of remaining arguments, including none.
- The executable must match exactly: `dotnet *` doesn't allow `./dotnet` or `/tmp/dotnet`.
- Deny patterns are literal too: `rm -rf *` doesn't block `rm -r -f x`. Prefer narrow allow lists over broad allow lists with deny exceptions.
- Built-in deny rules, which can't be removed: `sudo *`, `su *`, `doas *`, `runas *`, `scoped-shell-mcp *`, and the PowerShell cmdlets `Invoke-Expression *`, `Invoke-Command *`, `Invoke-Item *`, `Start-Process *` and `Set-ExecutionPolicy *`.

### Commands run without a shell

Commands are split into arguments and started directly. There are no pipes, redirections, `&&`, `;`, globbing or `$VARIABLES`. Unquoted shell operators are rejected with a clear message, and the client is told to run one command at a time. Quote characters you need literally: `grep "a|b" file.txt`.

### Windows

On Windows, patterns and commands work the same way, with a few differences:

- Executable names are case-insensitive and the extension is optional: the pattern `dotnet build *` matches `DotNet.exe build`. Arguments are still compared exactly.
- Backslashes are path separators, not escape characters: `type docs\notes.txt` works as written. Use quotes for paths with spaces.
- `.cmd` and `.bat` tools such as `npm`, `npx` and `yarn` work like any other executable.
- **cmd.exe built-ins** (`dir`, `type`, `copy`, `move`, `del`, `erase`, `ren`, `rename`, `md`, `mkdir`, `rd`, `rmdir`, `mklink`, `echo`, `ver`, `vol`) run through `cmd.exe` with arguments quoted where needed, so `&`, `|`, `<`, `>` and `^` inside arguments stay literal. Arguments containing `%` or `"` are refused, because cmd.exe would expand them.
- **PowerShell cmdlets** are recognised by their `Verb-Noun` name (`Get-ChildItem`, `Get-Content`, `Test-Path`, ...). Parameters (`-Name`, `-Recurse`) are passed as parameters and every other argument as a literal string, so nothing is ever evaluated as code. Provider paths such as `HKLM:\` or `Env:` and paths starting with `~` are refused. Set `powershell` to `pwsh` to use PowerShell 7.
- Allowing `powershell *`, `pwsh *` or `cmd *` allows any code to run. Prefer patterns for specific cmdlets and built-ins.

```json
{
  "name": "webapi",
  "path": "~\\source\\repos\\WebApi",
  "allow": [
    "dir",
    "dir *",
    "Get-ChildItem *",
    "Get-Content *",
    "git status",
    "dotnet build *",
    "dotnet test *",
    "npm test"
  ],
  "env": { "Path": "C:\\Program Files\\dotnet;C:\\Program Files\\Git\\cmd;C:\\Windows\\System32" }
}
```

## Tools

| Tool                     | What it does                                                                                                                      |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------- |
| `list_folders`           | Lists the configured folders.                                                                                                     |
| `list_allowed_commands`  | Shows allow and deny rules, and permissions you've granted, for a folder.                                                         |
| `check_command`          | Reports whether a command would be allowed, denied or need permission.                                                            |
| `run_command`            | Runs one command in a folder (optionally in a subfolder) and returns its output and exit code, as text and as structured content. |
| `request_permission`     | Asks you to allow a command, optionally with a broader pattern such as `npm install *`.                                           |
| `get_permission_request` | Checks the status of a queued permission request.                                                                                 |

## Permissions

When the client wants to run a command that isn't allowed:

1. **If your client supports [elicitation](https://modelcontextprotocol.io/specification/2025-06-18/client/elicitation)**, you are asked right away, in the client, to **allow once**, **allow for this session**, **always allow in this folder**, or **deny**.
2. **Otherwise**, the request is queued and the client tells you its id. Approve it in your own terminal:

   ```bash
   npx scoped-shell-mcp pending          # see what's waiting
   npx scoped-shell-mcp approve 1a2b3c4d  # asks for the scope and a confirmation
   npx scoped-shell-mcp deny 1a2b3c4d
   ```

   `approve` only works in an interactive terminal, so it can't be triggered by a command the server runs.

Permanent permissions are stored in `~/.scoped-shell/grants.json`. Review and remove them with:

```bash
npx scoped-shell-mcp grants
npx scoped-shell-mcp revoke folder-01 "npm install *"
```

Deny rules and paths outside the folder can never be unlocked by a permission.

## Command line

```text
scoped-shell-mcp [serve]                 Start the MCP server on stdio (default)
scoped-shell-mcp init [--force]          Create a starter configuration file
scoped-shell-mcp validate                Check the configuration and list folders
scoped-shell-mcp check <folder> <cmd>    Show whether a command would be allowed
scoped-shell-mcp pending                 List permission requests waiting for you
scoped-shell-mcp approve <id> [--scope once|session|always]
scoped-shell-mcp deny <id>
scoped-shell-mcp grants                  List permanent permissions
scoped-shell-mcp revoke <folder> <pattern>

Options: -c, --config <path>   -h, --help   -v, --version
Environment: SCOPED_SHELL_CONFIG, SCOPED_SHELL_HOME
```

## Files

Everything lives in `~/.scoped-shell/` (or `SCOPED_SHELL_HOME`):

| File          | Contents                                                                                                                                                                                                            |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `config.json` | Your configuration.                                                                                                                                                                                                 |
| `grants.json` | Permissions you granted permanently.                                                                                                                                                                                |
| `requests/`   | Queued permission requests.                                                                                                                                                                                         |
| `audit.log`   | One JSON object per line for every command and decision, with the MCP client name and version. Command output isn't logged. The file rotates at 5 MiB and keeps three older files (`audit.log.1` to `audit.log.3`). |

Commands run through the server can't read or change this folder.

## Security model

`scoped-shell` reduces what an MCP client can do; it isn't a sandbox. An allowed program runs with your user's permissions and can do anything that program can do: `npm install` runs package scripts, `dotnet build` runs MSBuild targets, and `git` can run hooks. Allow only commands you trust in that folder. See [SECURITY.md](SECURITY.md) for details and for reporting vulnerabilities.

## Privacy

`scoped-shell` runs entirely on your machine. It sends no data anywhere and has no telemetry; its files stay in `~/.scoped-shell/`. See [PRIVACY.md](PRIVACY.md).

## Roadmap

- Argument-level rules (regular expressions, allowed flags).
- Profiles (reusable rule sets such as `dotnet`, `node`, `media`).
- Read-only folders and dry-run mode.
- Rate limits and per-folder concurrency limits.
- A local web page for approvals and audit history.
- Homebrew and winget packages.

Ideas and feedback are welcome in [issues](https://github.com/marioarce/scoped-shell/issues).

## Development

```bash
git clone https://github.com/marioarce/scoped-shell.git
cd scoped-shell
npm install
npm run build
npm test
```

See [CONTRIBUTING.md](CONTRIBUTING.md) for the full workflow and [docs/branching-strategy.md](docs/branching-strategy.md) for branches and releases.

## License

[MIT](LICENSE) © Mario Alberto Arce
