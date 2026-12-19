# Installation

`ark` is not published to npm yet. It will be published as `@alipajand/agent-readiness-kit`.
**The npm package named `agent-readiness-kit` is an unrelated project**; installing it does not give
you this tool and runs someone else's code.

Until then, run a release from GitHub. npm builds the CLI when it fetches it. Pin the release's
commit SHA, because tags can be moved: `d7c8ee35a1b07a1245d025679e5526a5ef614b4e` is `v1.2.0`.

## Requirements

- Node.js 22.12 or later.
- npm 11 or later to run it from GitHub. Node.js 24 ships npm 11. npm 10, the default on Node.js 22,
  exits with code 1 and no message when `npx` runs a package from git.

## Run with npx

```bash
npx --yes --allow-git=all \
  --package=github:alipajand/agent-readiness-kit#d7c8ee35a1b07a1245d025679e5526a5ef614b4e \
  -- ark audit
```

`--allow-git=all` is required on npm 12, which refuses packages fetched from git by default
(`EALLOWGIT: Fetching packages of type "git" have been disabled`). npm 11 accepts the flag too.

## Global install

Prefer `npx`. On npm 11, a global install from git fails while building the CLI: npm runs the
`prepare` build as another global install, so TypeScript is never installed and the build stops with
`tsc: command not found`. On npm 12 it works:

```bash
npm install -g --allow-git=all github:alipajand/agent-readiness-kit#d7c8ee35a1b07a1245d025679e5526a5ef614b4e
ark audit
```

## Project dev dependency (pnpm)

pnpm 11 and later refuse to build a git package that is not allowed in `pnpm-workspace.yaml`
(`ERR_PNPM_GIT_DEP_PREPARE_NOT_ALLOWED`), and then do not add it. Add the entry first:

```yaml
allowBuilds:
  '@alipajand/agent-readiness-kit@https://codeload.github.com/alipajand/agent-readiness-kit/tar.gz/d7c8ee35a1b07a1245d025679e5526a5ef614b4e': true
```

Then add the package and run it:

```bash
pnpm add -D github:alipajand/agent-readiness-kit#d7c8ee35a1b07a1245d025679e5526a5ef614b4e
pnpm ark audit
```

## GitHub Actions

```yaml
- uses: actions/setup-node@v7
  with:
    node-version: 24
- run: npx --yes --allow-git=all --package=github:alipajand/agent-readiness-kit#d7c8ee35a1b07a1245d025679e5526a5ef614b4e -- ark audit --min-score 70
```

[agent-readiness-action](https://github.com/alipajand/agent-readiness-action) bundles the same engine
with job summaries, PR comments, and a baseline comparison, and downloads nothing at run time.

## From source

```bash
git clone https://github.com/alipajand/agent-readiness-kit.git
cd agent-readiness-kit
pnpm install
pnpm build
node dist/cli.js audit /path/to/repo
```

During development, `pnpm dev audit` runs the TypeScript source against the current directory. See
[CONTRIBUTING.md](../CONTRIBUTING.md) for the checks to run before a pull request.
