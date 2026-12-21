# Contributing to scoped-shell

Thanks for your interest in improving scoped-shell. Bug reports, ideas, documentation fixes and code are all welcome.

By participating you agree to follow the [Code of Conduct](CODE_OF_CONDUCT.md).

## Reporting bugs and suggesting features

- Search [existing issues](https://github.com/marioarce/scoped-shell/issues) first.
- Use the issue templates. For bugs, include your OS, Node.js version, MCP client, the relevant part of your configuration and the output of `scoped-shell-mcp validate`.
- **Security issues must not be reported in public issues.** See [SECURITY.md](SECURITY.md).

## Development setup

Requirements: Node.js 22.13 or newer and npm.

```bash
git clone https://github.com/marioarce/scoped-shell.git
cd scoped-shell
git switch develop
npm install
npm run build
npm test
```

Useful scripts:

| Script              | Description                                                                 |
| ------------------- | --------------------------------------------------------------------------- |
| `npm run build`     | Compile TypeScript to `dist/`.                                              |
| `npm run dev`       | Compile in watch mode.                                                      |
| `npm test`          | Run the test suite (build first: the end-to-end test starts `dist/cli.js`). |
| `npm run typecheck` | Type-check sources and tests.                                               |
| `npm run lint`      | Lint with ESLint.                                                           |
| `npm run format`    | Format with Prettier.                                                       |
| `npm run schema`    | Regenerate `schema/config.schema.json`.                                     |

To try your build with an MCP client, point the client at `node /absolute/path/to/scoped-shell/dist/cli.js` instead of `npx scoped-shell-mcp`. The [MCP Inspector](https://github.com/modelcontextprotocol/inspector) is handy for calling tools by hand:

```bash
npx @modelcontextprotocol/inspector node dist/cli.js --config ./my-test-config.json
```

## Project layout

```text
src/
  cli.ts        Command line entry point
  server.ts     MCP tools
  shell.ts      Policy engine: folders, grants, permission flow
  policy.ts     Allow/deny/ask decision for one command
  matcher.ts    Command pattern matching
  tokenize.ts   Command line parsing without a shell
  paths.ts      Folder containment and symbolic link resolution
  runner.ts     Process execution, timeouts and output limits
  store.ts      Permanent grants and queued requests
  config.ts     Configuration schema and loading
  audit.ts      Audit log
test/           Vitest test suites
schema/         Generated JSON schema for the configuration file
```

## Pull requests

The branching model is described in [docs/branching-strategy.md](docs/branching-strategy.md). In short:

1. Fork the repository (or, for maintainers, clone it) and create a branch from `develop`: `feature/short-description`, `fix/short-description`, `docs/...` or `chore/...`.
2. Make your change with tests. Security-relevant code (`tokenize`, `matcher`, `paths`, `policy`) needs tests for both allowed and refused cases.
3. Run `npm run lint && npm run typecheck && npm test` and `npm run format:check`.
4. Update `README.md` and the `Unreleased` section of `CHANGELOG.md` when behavior changes.
5. Open the pull request **into `develop`** and fill in the template. Keep each pull request focused on one change.

### Commit messages

This project follows [Conventional Commits](https://www.conventionalcommits.org/):

```text
feat: add argument-level rules
fix(paths): resolve junctions on Windows
docs: explain the permission queue
```

Common types: `feat`, `fix`, `docs`, `test`, `refactor`, `perf`, `build`, `ci`, `style`, `chore`.

## Releases

Versions follow [Semantic Versioning](https://semver.org). Releases are merged from `develop` into `main` and tagged as `vX.Y.Z`; the release workflow publishes to npm. See [docs/branching-strategy.md](docs/branching-strategy.md#releasing).

## Credit

Add yourself to [CONTRIBUTORS.md](CONTRIBUTORS.md) in your first pull request.
