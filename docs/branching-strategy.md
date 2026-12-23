# Branching strategy

scoped-shell uses a lightweight Git Flow: a protected `main` branch for releases, an integration branch named `develop`, and short-lived branches for each change.

```text
main      ●───────────────●──────────────────●   (releases: v1.0.0-beta, v1.0.0, ...)
           \             /                  /
develop     ●──●──●──●──●──────●──●──●──●──●      (integration, tested locally)
               \  /  \    /       \     /
feature/*       ●●    ●●●●         ●●●●           (one change each)
```

## Branches

| Branch      | Purpose                                                       | Created from | Merges into          | Lifetime  |
| ----------- | ------------------------------------------------------------- | ------------ | -------------------- | --------- |
| `main`      | Released code. Every commit on `main` is a release candidate. | —            | —                    | Permanent |
| `develop`   | Integration of finished work, tested before a release.        | `main`       | `main`               | Permanent |
| `feature/*` | New features (`feature/argument-rules`).                      | `develop`    | `develop`            | Short     |
| `fix/*`     | Bug fixes that can wait for the next release.                 | `develop`    | `develop`            | Short     |
| `docs/*`    | Documentation only.                                           | `develop`    | `develop`            | Short     |
| `chore/*`   | Tooling, dependencies, CI (`chore/update-eslint`).            | `develop`    | `develop`            | Short     |
| `hotfix/*`  | Urgent fixes to a released version.                           | `main`       | `main` and `develop` | Short     |

Branch names are lowercase, use hyphens, and describe the change: `feature/windows-builtins`, `fix/symlink-escape`.

## Everyday workflow

```bash
git switch develop
git pull
git switch -c feature/my-change

# work, with small Conventional Commits
git commit -m "feat(matcher): support argument ranges"

git push -u origin feature/my-change
```

Then open a pull request into `develop`. CI must pass before it is merged. It covers Linux and Windows; macOS runs only on pull requests into `main`, because hosted macOS runners are often slow to start. To test a branch on macOS earlier, run the CI (macOS) workflow manually from the Actions tab.

## Releasing

1. Make sure `develop` is green and tested locally.
2. On `develop`, update the version in `package.json` and move the `Unreleased` entries in `CHANGELOG.md` under the new version.
3. Open a pull request from `develop` into `main` titled `chore(release): vX.Y.Z`.
4. Wait for CI, which also runs on macOS here. If the macOS job is cancelled because no runner was available, re-run that job. Then merge with a merge commit.
5. Tag the merge commit on `main` and push the tag. The release workflow publishes to npm with [trusted publishing](https://docs.npmjs.com/trusted-publishers) (no token is stored in the repository) and creates the GitHub release:

   ```bash
   git switch main && git pull
   git tag -a vX.Y.Z -m "vX.Y.Z"
   git push origin vX.Y.Z
   ```

## Hotfixes

1. Branch `hotfix/short-description` from `main`.
2. Fix, bump the patch version, update the changelog.
3. Open a pull request into `main`, merge, and tag it as above.
4. Merge `main` back into `develop` so the fix is not lost.

## Merge methods

| Pull request          | Method                | Why                                                  |
| --------------------- | --------------------- | ---------------------------------------------------- |
| `feature/*` → develop | Rebase and merge      | Keeps each Conventional Commit and a linear history. |
| `develop` → main      | Create a merge commit | Marks each release point clearly on `main`.          |
| `hotfix/*` → main     | Create a merge commit | Same as a release.                                   |

Squash merging is fine for pull requests whose commits are not meaningful on their own (for example "fix typo" follow-ups); in that case, the squashed commit message must follow Conventional Commits.

## Protection rules

- `main`: changes only through pull requests from `develop` or `hotfix/*`; CI must pass; no force pushes or deletion.
- `develop`: changes only through pull requests; CI must pass; no force pushes or deletion.
- `develop` is the default branch on GitHub, so new pull requests target it automatically.

## Commit messages

Commits follow [Conventional Commits](https://www.conventionalcommits.org/):

```text
<type>(<optional scope>): <description>
```

| Type       | Use for                                              |
| ---------- | ---------------------------------------------------- |
| `feat`     | A new feature                                        |
| `fix`      | A bug fix                                            |
| `docs`     | Documentation only                                   |
| `test`     | Adding or fixing tests                               |
| `refactor` | Code changes that neither fix a bug nor add features |
| `perf`     | Performance improvements                             |
| `build`    | Build system, package manifest, dependencies         |
| `ci`       | CI configuration                                     |
| `style`    | Formatting and code style tooling                    |
| `chore`    | Other maintenance                                    |

A breaking change adds `!` after the type (`feat!: rename config keys`) and a `BREAKING CHANGE:` footer explaining the migration. Keep each commit focused on one logical change.
