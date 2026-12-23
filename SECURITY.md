# Security Policy

scoped-shell exists to limit what an MCP client can run on your computer, so security reports are taken seriously.

## Supported versions

| Version    | Supported |
| ---------- | --------- |
| 1.0.x      | Yes       |
| 1.0.0-beta | No        |

## Reporting a vulnerability

Please **do not open a public issue** for security problems.

Report it privately through [GitHub private vulnerability reporting](https://github.com/marioarce/scoped-shell/security/advisories/new) (Security tab, then "Report a vulnerability"). Include:

- the version, operating system and Node.js version;
- the configuration (folders and patterns) needed to reproduce it;
- the exact tool call or command, and what happened compared with what you expected.

You can expect an acknowledgement within 7 days. Once the issue is confirmed, a fix is prepared and released, and you are credited in the advisory unless you prefer otherwise.

Examples of what is in scope:

- running a command that the configuration does not allow, or that a deny rule blocks;
- running a command outside its folder, or passing a path outside the folder when `restrictPathArguments` is on;
- approving a permission request without the user;
- reading or changing the files in `~/.scoped-shell` through the server.

## Security model

Know what scoped-shell protects against, and what it does not.

**It does:**

- run only commands that match a folder's allow list, a permission you granted, or that you approve when asked;
- apply deny rules first, and never let a permission override them;
- run commands without a shell, so pipes, chaining, redirection and substitution are not available;
- keep the working directory inside the folder, and refuse path arguments that resolve outside it (following symbolic links);
- require an interactive terminal to approve queued requests, so a command started by the server cannot approve itself;
- pass commands a filtered environment, so credentials such as access tokens and the SSH agent are not inherited unless you opt in with `passEnv`;
- stop running commands, with their child processes, when the server shuts down;
- keep its own state directory out of reach of the commands it runs;
- record every decision in an audit log.

**It does not:**

- sandbox the programs it runs. An allowed program runs with your user account's permissions. A build tool, package manager, test runner or script can read and write anywhere your user can. `npm install` runs package scripts, `dotnet build` runs MSBuild targets, `git` runs hooks, and `python *` allows any Python code.
- stop a PowerShell cmdlet you allowed from doing what it is designed to do. Cmdlet arguments are passed as literal strings and provider paths are refused, but a broad pattern such as `Set-Content *` or `Remove-Item *` still writes or deletes inside the folder.
- inspect paths that a program reads from its own configuration files, or that are hidden in arguments the program interprets itself (for example a path inside a larger string such as `--define=key=/etc/x`). Values attached to short options (`-o/path`), `NAME=/path` arguments and `file://` URLs are checked.
- limit network access.
- rate-limit requests. The server runs locally for one MCP client over stdio, so the client controls how often it calls. Commands are limited by a per-command timeout and an output size cap.
- protect against a compromised MCP client. Elicitation prompts are shown by the client, so you are trusting it to show you the real request.

Recommendations:

- Prefer narrow, specific allow patterns (`git status`, `dotnet test *`) over broad ones (`git *`, `node *`).
- Do not expose your home folder or a drive root.
- Do not allow interpreters (`bash`, `sh`, `zsh`, `powershell`, `pwsh`, `cmd`, `python`, `node`) with `*` unless you understand that this allows arbitrary code.
- Review `scoped-shell-mcp grants` and the audit log from time to time.
