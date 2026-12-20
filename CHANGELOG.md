# Changelog

All notable changes to agent-readiness-kit are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [1.2.3] - 2026-12-20

### Fixed

- `package.json` scripts: the lines of a heredoc body are no longer read as commands (#80). `"types": "cat <<EOF\ntsc --noEmit\nEOF"` only prints text and no longer earns the typecheck points (Workflow, 3 points), and a `tsc` line in a body no longer names a tsconfig to read. After `<<WORD`, `<<-WORD`, `<<'WORD'`, `<<"WORD"`, or `<<\WORD`, the rest of that line is still read as commands, and the lines after it are skipped up to a line that is exactly the delimiter (leading tabs allowed for `<<-`) or, when there is none, to the end of the script. Several heredocs on one line have their bodies one after another, in order. Commands after the closing line still count (`cat <<EOF\nx\nEOF\ntsc --noEmit`), including after a delimiter that closes a command substitution (`x=$(cat <<EOF\nx\nEOF)`), and now also when the body holds an unmatched quote, which before ran to the end of the script. A shell does run `$(…)` and backtick substitutions inside a body whose delimiter is unquoted; those are skipped as well, which can only withhold credit. `<<` inside quotes, after a backslash, in a comment, in `((…))` arithmetic (`$((1<<2))`), or in a `${…}` or `$[…]` expansion is not a heredoc, and the word after a `<<<` here-string is still read as a string. The scan stays linear; hostile scripts of 1 to 2 MiB (heredoc openers, bodies and delimiters) are tested. Only `package.json` typecheck detection reads script bodies, so no other score can change. The accuracy benchmark (13 pinned public repositories) gives the same scores and findings as 1.2.2.

## [1.2.2] - 2026-12-20

### Fixed

Edge cases in layout, config parsing, and typecheck detection (#73). Each was reproduced with a failing test first.

- tsconfig files: a block comment is now read as a space, as TypeScript reads it, so `"noEmit": tr/* x */ue` no longer parses as `true`, and a tsconfig with an unclosed block comment is ignored instead of read up to the comment. Trailing commas and comment markers inside strings are kept (`"a": ",]"` is no longer changed to `"a": "]"`). A tsconfig that starts with a byte order mark, which TypeScript accepts, is now read instead of ignored.
- `package.json` scripts are split into words as a shell would: quotes are removed, so `tsc -p "tsconfig.check.json"` reads `tsconfig.check.json` instead of a file named with quotes, `&&`, `;`, or `|` inside quotes no longer splits a command, and a `#` that starts a word starts a comment, so `echo skipped # (svelte-check)` does not count.
- The scan of `package.json` script words copied the rest of the word list for each environment assignment or option it skipped, so a 1 MiB script took minutes (80,000 words took 12 seconds). It now passes over each word once.

### Scoring changes

Scores change only for repositories that have these files. None of the 13 local repositories audited before and after changed score or findings, and the accuracy benchmark (`bench/run.mjs`, 13 pinned public repositories) gives the same scores and findings as 1.2.1: precision 69.4%, recall 99.0% (100 of 101 known gaps).

- Workflow (typecheck, 3 points): `tsc`, `vue-tsc`, and `svelte-check` must be the command a script step runs, as `mypy` and `pyright` already had to be. `"verify": "echo tsc --noEmit"` and `"echo svelte-check is not installed"` no longer earn the points. Forms that run the checker still count:
  - package manager wrappers: `npx`, `bunx`, `pnpx`, `npm exec` and `npm x` (also with npm options before them, `npm --prefix web exec`, and `-w`/`--workspace`), `pnpm exec`, `pnpm dlx`, `pnpm tsc`, `yarn tsc`, `yarn run tsc`, `yarn exec tsc`, `yarn dlx`, `yarn workspace web tsc`, `yarn workspaces foreach -A run tsc`, `bun tsc`, `bun run tsc`, `bun x tsc`;
  - shell prefixes and keywords: environment assignments, `env`, `cross-env`, `dotenv [-e file] --`, `time`, `nice`, `exec`, `command` (not `command -v`), `!`, `if … then`, `{ … }`, and leading redirections such as `2>/dev/null`;
  - `node node_modules/typescript/bin/tsc`, `uv run`, `poetry run`, `pipenv run`, `pdm run`, `hatch run`, and `python -m`.
- Workflow (typecheck): for npm, pnpm, yarn, and bun, only the script the package manager runs counts, not arguments passed on to it. `npm run build -- typecheck` and `pnpm build typecheck` no longer count; `pnpm --filter web typecheck`, `npm run -w web typecheck`, `yarn workspace web typecheck`, `npm run -- typecheck`, `npm exec -- npm run -w web typecheck`, and `npm run typecheck -- --pretty` do. `npm typecheck`, which npm rejects as an unknown command, no longer counts. Arguments after `--` are also ignored for turbo, nx, and lerna. Can lower the score by 3.
- Workflow (typecheck): a quoted tsconfig path (`tsc -p "tsconfig.check.json"`) now finds a `noEmit` tsconfig. Can raise the score by 3.
- Architecture and documentation (README): when a repository has both `.github/README.md` and a root `README.md`, ark now scores `.github/README.md`, the one GitHub shows on the repository page, as the documentation already said. Before, the root README won. A blank or whitespace-only README is passed over for the next location, so an empty `.github/README.md` does not hide a root README; when every location is blank, the root README still counts as present, as before. The architecture README points are unchanged (either file earns them); the documentation README quality points (1, 2, or 4) can go up or down, and the README finding names `.github/README.md`.
- Architecture (decision records, 7 points): `docs/**` decision logs named only `ADR` or `ADRs` (`docs/ADR.md`) now count, as their name already allowed. Can raise the score by up to 7.
- Documentation (docs pages, 2 points): the three-page threshold now applies to each docs tree. One page in each of `docs/`, `frontend/docs/`, and `backend/docs/` no longer earns the points; three in any one of them still does. Can lower the score by 2.
- The JSON report shape and CLI flags are unchanged, and no finding message was added or reworded.

## [1.2.1] - 2026-12-19

### Security

- Three patterns that could stall an audit on hostile repository files now run in linear time, with the same results.
  - The `id: ruff` check of `.pre-commit-config.yaml` started at every line and let its white space cross lines. A 5 KB file of blank lines took 25 seconds to audit, a 10 KB one 279 seconds, and a file at the 1 MiB read cap would never finish.
  - Two patterns in `noxfile.py` session parsing took about 2 seconds on a 40 KB line: the string-literal removal on an unclosed string of escaped quotes, and the comment removal on `#` characters before a carriage return.
  - Each now audits a 1 MiB file in under 0.2 seconds. A seeded test compares each rewrite with the pattern it replaces on 20,000 random inputs.

## [1.2.0] - 2026-12-19

### Added

- `points` and `maxPoints` in the audit result, JSON output, and SARIF run properties: the uncapped sum of category scores and the sum of category maxima (150). `score` is unchanged and still capped at 100, so `--min-score`, score history, `ark diff`, the badge, and the GitHub Action's baseline comparison behave as before. Terminal, Markdown, and HTML reports show `Points: N / 150`, and when the score is 100 they list the categories still below their maximum, so a repository with real gaps no longer looks identical to one without (#61). Results from older versions have no `points` field.

### Changed

- Architecture, navigability, and documentation recognise common repository layouts instead of only this repository's own (#62). Scores go up for repositories that already had these files. No signal was removed, but empty or blank architecture docs, `docs/` pages, and decision-record files no longer count (an empty `docs/adr` or `docs/decisions` folder still does). README, changelog (including `CHANGES`, `HISTORY`, `NEWS`, and release notes), and CONTRIBUTING names are matched in any case on every platform, so `Readme.md` and `changelog.md` now count on Linux too; before, they counted for the architecture README and the changelog only on case-insensitive filesystems (macOS, Windows), and never for the documentation README.
  - Architecture finds `ARCHITECTURE.md` at the root, `docs/**` files with "architecture" in the name or inside an `architecture/` folder, project layout guides (`docs/project-layout.md`), and decision records in `adr/`, `decisions/`, or `rfcs/` folders under `docs/`, `doc/`, `dev-docs/`, or the root, or `docs/**` decision logs named with the whole word `decisions`, `decision-record`, or `decision-log` (`06-decisions.md`, `design-decisions.md`; not `no-decisions.md`). Architecture docs and decision records count only when they have a non-blank line.
  - The README can be `.github/README.md` or `docs/README.md` (what GitHub shows), the README of a project that lives in a single top-level folder when the root has no manifest (`frontend/README.md`), or `profile/README.md` in an organization `.github` repository with no code.
  - Navigability gives 3 points for a recognised module layout and 1 more for a second one: Next.js App Router route folders, `packages/*`/`apps/*`/`modules/*` workspaces, Go `cmd/` with `internal/` or `pkg/`, Rust workspaces, and Python `src/<pkg>` or packages with subpackages. Before, a Next.js, Go, Rust, or Python project scored 0/10 with "no module layout detected".
  - Documentation gives 2 points for three or more non-empty pages under `docs/` (not counting `docs/prompts/` or ark's own `agent-readiness-report.*`), and counts `CHANGES`, `HISTORY`, `NEWS`, release-note files, `docs/**` release notes, and per-package changelogs as a changelog.
  - Fixture, example, dependency, and build directories are skipped for all of these.

### Fixed

- On Windows, file paths in findings use `/` like on Linux and macOS (`.claude/commands/review.md`, not `.claude\commands\review.md`), so JSON, SARIF, Markdown, and HTML reports are the same on every platform. Navigability also counted `docs/ROUTES.md` or `docs/API.md` twice on Windows, once by name and once through the nested-docs glob, which raised its score there; it now counts them once, as Linux always did.
- Workflow no longer counts type-generating `package.json` scripts such as `types:generate` as a typecheck script, which 1.1.1 did through the shared `types` alias (#66). Relative to 1.1.1, for `package.json` scripts:
  - Kept: names `typecheck` and `type-check` and their prefixed forms (`typecheck:all`), and `tsc`.
  - Added: `check:types`, `check-types`, and `types:check`; and any script not named for another role (dev, build, lint, test, format, clean) whose command:
    - runs `tsc` or `vue-tsc` with `--noEmit`, or without it when the tsconfig it uses (`-p`/`--project`, the `-b`/`--build` target, or `tsconfig.json` beside the `package.json`) sets `compilerOptions.noEmit: true`, as Next.js's default tsconfig does, and never with `--emitDeclarationOnly`. The tsconfig is read as JSON with comments; one that does not parse is ignored and `extends` is not followed;
    - runs `svelte-check`;
    - runs `mypy`, `pyright`, `basedpyright`, or `pyre check` as its command, directly or through `uv run`, `poetry run`, `python -m`, or `npx`;
    - or runs a script or task named `typecheck` or `type-check` through npm, pnpm, yarn, bun, npx, turbo, nx, or lerna (`turbo run typecheck`, `pnpm -r typecheck`, `npm run typecheck`, `yarn typecheck`).

    So `"types": "tsc --noEmit"`, `"types": "tsc"` or `"tsc -b"` with a `noEmit` tsconfig, `"tsc:check": "tsc -p tsconfig.json"` with a `noEmit` tsconfig, `"pyright": "pyright"`, `"typecheck:py": "uv run mypy src"`, and `"types": "turbo run typecheck"` still count.

  - Dropped: counting by name alone for names starting with `types`, `mypy`, `pyright`, or `tsc` (`types:generate`, `types:build`, `mypy-install`, `pyright:watch`, `tsc-alias`, `tsc:build`). These count only when their command type-checks as above, so a `mypy` script that runs `mypy` still counts and `"mypy-install": "pip install mypy"` does not.
  - Makefile, justfile, and other task runner aliases are unchanged.

## [1.1.1] - 2026-12-19

### Fixed

- Workflow accepts the typecheck aliases in `package.json` scripts (`type-check`, `tsc`, and prefixed names such as `typecheck:all`), so a repository with a `type-check` script no longer gets "Missing typecheck script". `tsc` is also a typecheck alias in other task runners. Other `package.json` roles still need the exact script name.
- Containerization no longer lists BuildKit's per-Dockerfile ignore file (`ops/api/Dockerfile.dockerignore`) as a Dockerfile, and a `<Dockerfile>.dockerignore` beside every Dockerfile earns the `.dockerignore` point instead of "Dockerfile present but no .dockerignore".
- Code style reads Python linter and formatter config from every detected Python manifest's directory (`apps/worker/pyproject.toml`, `svc/ruff.toml`), not only the root `pyproject.toml`. Ruff config (`[tool.ruff]`, `ruff.toml`, `.ruff.toml`) counts as formatter config, since `ruff format` reads it; before, only `[tool.ruff.format]` or a ruff `[format]` table did.
- Markdown reports no longer crash with `RangeError: Maximum call stack size exceeded` when a file or script name from the audited repository has hundreds of thousands of backtick runs (for example a `typecheck:` script name); the code-span fence length is computed without spreading every run into `Math.max`.
- A `pyproject.toml` task table (`[tool.poe.tasks]` and similar) with hundreds of thousands of keys no longer crashes the audit with a stack overflow.

## [1.1.0] - 2026-12-19

### Changed

- The npm package name is `@alipajand/agent-readiness-kit`. The unscoped `agent-readiness-kit` on npm belongs to an unrelated project. The `ark` command and the library API are unchanged. `.github/workflows/publish.yml` publishes a GitHub release to npm with provenance, from the tarball it tested.

- Ecosystem-specific signals are scored on each detected ecosystem's own files. The audit detects Node.js, Python, Go, and Rust from their manifests, and a lockfile, version pin, test runner, linter, or formatter counts when the ecosystem's equivalent exists (`go.sum`, `uv.lock`, the `go` directive, `requires-python`, pytest config, the built-in `go test` and `cargo test`, ruff, golangci-lint, gofmt, clippy, rustfmt). Polyglot repositories score `floor(points × satisfied / detected)` per signal, so every stack is checked. Repositories with no detected ecosystem get points only for evidence the audit recognizes. Category maxima and the 100-point total are unchanged. See `docs/SCORING.md#ecosystem-applicability` (#28).
- Workflow reads commands from `Makefile`, `justfile`, `Taskfile`, `pyproject.toml` tasks, `tox.ini`, and `noxfile.py` as well as `package.json` scripts, and nested `package.json` scripts when there is no root one. The testing category accepts a test command from any of them.
- Git hygiene counts pre-commit, lefthook, and `.githooks/` as git hooks, gitlint, cocogitto, and commitizen as commit linting, and GoReleaser, release-please, and cargo-release as release automation. `.gitignore` entries expected for Python, Go, and Rust replace the Node.js ones in those repositories.
- `.tool-versions` counts as a Node.js version pin only when it lists `nodejs` or `node`.
- Architecture gives the 2 workspace points for `go.work`, a Cargo `[workspace]`, and `[tool.uv.workspace]` as well as pnpm and npm workspaces.
- Fixed root file names (`README.md`, `package.json`, `.gitignore`, and others) are matched with their exact case on every platform. On macOS and Windows a file such as `Readme.md` used to count as `README.md`; it no longer does, which is what Linux always reported.

### Added

- `ecosystems` in the audit result and JSON output (for example `["go"]`), also shown in terminal, Markdown, and HTML reports. Existing fields are unchanged.

### Fixed

- Install docs work on npm 12, which refuses git packages unless `--allow-git=all` is passed (`EALLOWGIT`). The README runs `ark` with `npx --yes --allow-git=all --package=github:alipajand/agent-readiness-kit#<sha>`, pins the release commit SHA, adds a GitHub Actions example on Node 24 (npm 10 on Node 22 cannot `npx` a git package), explains why `npm install -g` from git fails on npm 11, and adds the `allowBuilds` entry pnpm 11 and later need to build it.
- Noxfile sessions whose `@nox.session(...)` decorator spans several lines, as Black formats it, are read; before, the session was missed and the repository lost the test command points.
- The `ruff` and `ruff-check` hooks from `astral-sh/ruff-pre-commit` count as a Python linter.
- A Taskfile whose `tasks:` line ends with a comment is read.
- `CC ::= gcc` and `:::=` assignments in a Makefile are no longer read as targets.
- TOML table headers followed by a comment, such as `[tool.ruff]  # lint settings`, are recognized, so linter, formatter, task, and workspace config under them is no longer missed (#43).
- Testing recognizes test files outside JavaScript: Go `*_test.go`, Python `test_*.py` and `*_test.py`, Rust `tests/` and inline `#[test]` modules, Ruby `*_spec.rb`, `test_*.rb`, and `*_test.rb`, Java/Kotlin `src/test/` and `*Test(s)`, and C# `*.Tests/` and `*Test(s).cs`. The finding names the languages it matched. Files in `vendor/`, `third_party/`, `build/`, `target/`, virtual environments, `coverage/`, `fixtures/`, and `testdata/` are no longer counted (#27).

### Security

- Markdown reports escape `[` and `]` in text from the audited repository. A directory named `[Click here](http:evil.example)` showed up in a finding's path and rendered as a link.
- File discovery uses `tinyglobby` instead of `fast-glob`, so `braces` is no longer installed. `braces` has a stack-exhaustion advisory with no patched release (GHSA-vfj7-8cjw-p6xm). The audit only passes its own fixed patterns, so it was not reachable, but dependency scanners reported it for every consumer. Matching is unchanged: symlinked directories are still not walked, symlinked files are still kept only when they point at a regular file inside the repository, and `deep` limits keep their meaning.

## [1.0.0] - 2026-09-24

### Added

- `ark generate claude` also writes `.claude/settings.json` and a `/verify` command (`.claude/commands/verify.md`). The settings pre-approve nothing, ask before `git push`, and deny reading `.env` files, `curl`/`wget`, `rm -rf`, force pushes, and hard resets. The generated `CLAUDE.md` imports `AGENTS.md` with `@AGENTS.md`.
- Safety scoring reads a committed `.claude/settings.json`. Deny rules covering `.env` add 2 points. `defaultMode: bypassPermissions` or an allow rule for any `Bash` command costs 5 points. `enableAllProjectMcpServers` gets a warning. Settings linked from outside the repository are ignored.
- Agent instructions recognize Claude subagents (`.claude/agents/`), skills (`.claude/skills/*/SKILL.md`), and rules (`.claude/rules/`).
- `ark audit --min-score <n>` (and `audit.minScore` in `.arkrc`) exits with code 1 when the score is below `n`, so `ark` can gate CI on its own.
- Agent instructions now recognize Gemini (`GEMINI.md`, `.gemini/styleguide.md`), Amp (`AGENT.md`), Windsurf, Cline, Roo Code, Kiro, Junie, Augment, Continue, Goose, and Copilot path-specific instructions as tool-specific files.
- Library entry point: `import { auditRepo, formatMarkdownReport } from 'agent-readiness-kit'` (`main`, `types`, and `exports` in `package.json`).

### Security

- File type and size are checked on the opened file rather than the path (reads open non-blocking, so FIFOs cannot hang), so a file cannot be swapped between the check and the read. `.arkrc` uses the same reader.
- Markdown escaping also escapes backslashes, so a backslash in a file name cannot cancel an escaped `|` and split a table cell.
- `audit --output` and `badge --output` paths are now resolved against the audited
  repository root and rejected when they escape it (`../` segments or absolute paths
  elsewhere). Pass `--allow-outside` to opt out. `.arkrc` cannot enable it.
- The containment check also resolves symlinks, so a symlinked directory inside the
  repository cannot redirect a report or badge, and nothing is written through a
  symlink at the target. File names starting with `..` (such as `..notes.md`) are no
  longer rejected.
- `init`, `generate`, and `fix` never write through a symlink (dangling or not, even
  with `--force`) and refuse writes that escape the repository through a symlinked
  directory. Refused writes are reported as `Refused (...)`.
- `ark audit` no longer follows a `.ark-history.json` symlink. Previously, auditing a
  repository whose history file pointed elsewhere overwrote that file with JSON. Malformed
  history no longer crashes the audit.
- `.arkrc` `repoPath` values (audit, init, generate) and `audit.output` must stay inside
  the repository, and `--allow-outside` no longer widens an output path taken from `.arkrc`.
- Symlinked directories are not traversed during audits, and files are read only if they
  are regular files under 1 MiB.
- Terminal output neutralizes control and invisible characters; Markdown reports escape
  HTML and use fence-safe code spans.
- Generated CI workflows (`ark generate github`) now set `permissions: contents: read`,
  disable persisted checkout credentials, and use current action versions; the generated
  Dependabot config also updates GitHub Actions.
- Fixed the `js-yaml` (GHSA-2883-xcg3-v3hh) and `nanoid` advisories with range-scoped
  overrides; moved to pnpm 11.

### Fixed

- SARIF output links to this repository (`informationUri` pointed at an unrelated organization) and reports the package version, which `ark --version` now shares.
- `missing` no longer lists `AGENTS.md` when it exists but tool-specific instruction files
  are absent; it recommends adding those instead.
- Dependabot targeted a nonexistent `develop` branch, so version updates never ran.

### Changed

- Install docs point to GitHub (`npm install -g github:alipajand/agent-readiness-kit`).
  The npm package named `agent-readiness-kit` belongs to an unrelated project, and the
  previous `pnpm add -D agent-readiness-kit` instruction would have installed it. A
  `prepare` script builds `dist/` for git installs.
- Node.js 22.12 or later is required (`commander` 15 already needed it).
- CI runs format checks and a Node 22/24 matrix with SHA-pinned actions.

## [0.1.0] - 2026-06-19

### Added

- `ark audit` — deterministic repository audit with terminal, JSON, Markdown, HTML, JUnit, and SARIF output
- `ark init`, `ark generate`, and `ark fix` — safe-write scaffolding for agent instruction files
- Thirteen audit categories covering agent docs, architecture, workflow, testing, safety, navigability, and tooling
- Score history via `.ark-history.json`
- Starter prompt templates under `docs/prompts/`
- Cursor rules under `.cursor/rules/`
