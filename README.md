# agent-readiness-kit

[![version](https://img.shields.io/github/v/release/alipajand/agent-readiness-kit?label=version&color=blue)](https://github.com/alipajand/agent-readiness-kit/releases)
[![CI](https://github.com/alipajand/agent-readiness-kit/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/alipajand/agent-readiness-kit/actions/workflows/ci.yml)
[![CodeQL](https://github.com/alipajand/agent-readiness-kit/actions/workflows/codeql.yml/badge.svg?branch=main)](https://github.com/alipajand/agent-readiness-kit/actions/workflows/codeql.yml)
[![license](https://img.shields.io/github/license/alipajand/agent-readiness-kit?color=blue)](LICENSE)

`ark` scores how ready a repository is for AI coding agents such as Claude Code, Cursor, Codex, and GitHub Copilot. It checks 13 categories, from agent instruction files and architecture notes to scripts, tests, and safety boundaries, and prints a 0–100 score with the next actions to take. It can also scaffold the missing starter files.

## Why it exists

Coding agents do better work in repositories that say how to build, test, and where the boundaries are. Most repositories leave that implicit. `ark` makes the gaps visible as a deterministic score you can track over time and gate in CI. It runs entirely on your machine: no network calls, no telemetry, no LLM calls.

## Installation

`ark` is not on npm yet; it will be published as `@alipajand/agent-readiness-kit`. The unscoped `agent-readiness-kit` package on npm is an unrelated project. Until then, run the `v1.2.0` release from GitHub, pinned to its commit (npm 11 or later):

```bash
npx --yes --allow-git=all \
  --package=github:alipajand/agent-readiness-kit#d7c8ee35a1b07a1245d025679e5526a5ef614b4e \
  -- ark audit
```

The examples below call `ark` directly; with `npx`, put the prefix above in front of them. For pnpm, global installs, CI, and building from source, see [docs/INSTALL.md](docs/INSTALL.md).

## Example

```bash
cd your-repo
ark audit
```

```text
Agent Readiness Score: 18 / 100
Points: 18 / 150 (the score is this total capped at 100)
Ecosystems: Node.js

Category scores:
  Agent instructions: 15/20
  Project architecture clarity: 0/15
  Developer workflow clarity: 3/15
  Testing and validation: 0/15
  ...

Strong:
  ✓ AGENTS.md found
  ✓ Scripts present: build

Missing:
  ✗ README.md
  ✗ docs/ARCHITECTURE.md
  ...

Recommended next actions:
  1. Add README.md with setup and project overview
  2. Add docs/ARCHITECTURE.md describing system boundaries
  ...
```

The score is the sum of category points, capped at 100. Category maximums add up to 150, so the terminal, Markdown, and HTML reports also show `Points: N / 150`, and at 100 they list the categories still below their maximum (`Below maximum: …`). JSON and SARIF carry the same totals as `points` and `maxPoints`. `score`, `--min-score`, score history, and the badge use the capped score.

Then scaffold what is missing and gate CI on the score:

```bash
ark init                  # create starter files; existing files are never overwritten
ark audit --min-score 70  # exit 1 when the score is below 70
```

## Key capabilities

- **13 scored categories** with ecosystem detection for Node.js, Python, Go, and Rust ([scoring model](docs/SCORING.md)).
- **Common layouts recognized:** Next.js App Router, `packages/*` and `apps/*` workspaces, Go `cmd/` with `internal/`, Rust workspaces, Python `src/` packages, architecture docs and ADR or RFC folders under `docs/`, and projects that live in one subfolder.
- **Instruction files for every major agent:** `AGENTS.md`, `CLAUDE.md` and `.claude/` settings, commands, skills, and rules, Cursor rules, Copilot instructions, Gemini, Windsurf, and more.
- **Reports** in the terminal or as JSON, Markdown, HTML, JUnit, or SARIF, plus an SVG badge.
- **CI gate** with `--min-score`, score history, and `ark diff` between two runs.
- **Safe scaffolding:** `ark init`, `ark fix`, and `ark generate cursor|codex|claude|copilot|github|vscode` skip existing files unless you pass `--force`. Generated Claude Code settings pre-approve nothing and deny `.env` reads.
- **Contained writes:** report paths must stay inside the audited repository unless you pass `--allow-outside`.

## Limitations

- The checks look for files and patterns. They measure whether a repository documents its commands and boundaries, not whether that documentation is correct or whether an agent will do good work.
- A score of 100 does not mean every category is complete. Check the `Points` line and the category breakdown.
- Layouts and tools outside the recognized conventions can still be missed. For example, oxlint and oxfmt are not recognized, Biome counts only at the repository root, and libraries are asked for a Dockerfile.
- It does not replace human review.

## Documentation

- [Installation](docs/INSTALL.md): npx, pnpm, global install, GitHub Actions, from source
- [Command reference](docs/ROUTES.md): every command and flag
- [Configuration](docs/CONFIGURATION.md): `.arkrc`, config lookup, score history
- [Scoring model](docs/SCORING.md): categories, points, and recognized instruction files
- [Architecture](docs/ARCHITECTURE.md) and [library API](docs/API.md)
- [Contributing](CONTRIBUTING.md) and development setup, [security policy](SECURITY.md), [changelog](CHANGELOG.md), [release runbook](docs/RELEASE.md)

## Part of Agent Readiness

Four deterministic, local-first tools for repositories that AI coding agents work in:

| Tool                                                                              | What it answers                                                     |
| --------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| [agent-readiness-kit](https://github.com/alipajand/agent-readiness-kit) (`ark`)   | Is this repository ready for coding agents?                         |
| [agent-context-doctor](https://github.com/alipajand/agent-context-doctor) (`acd`) | Are the agent instruction files and settings specific and safe?     |
| [agent-pr-reviewer-lite](https://github.com/alipajand/agent-pr-reviewer-lite)     | Which files in this pull request need a human reviewer?             |
| [agent-readiness-action](https://github.com/alipajand/agent-readiness-action)     | All three in one GitHub Action, plus an Agent Skill and MCP server. |

## License

[MIT](LICENSE)
