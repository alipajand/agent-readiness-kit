# Installation

`ark` is published to npm as `@alipajand/agent-readiness-kit`.
**The npm package named `agent-readiness-kit` is an unrelated project**; installing it does not give
you this tool and runs someone else's code.

## Requirements

- Node.js 22.12 or later.

## Run with npx

```bash
npx @alipajand/agent-readiness-kit@1.2.3 audit
```

Pin the version in scripts and CI. A published npm version never changes.

## Project dev dependency

```bash
npm install --save-dev @alipajand/agent-readiness-kit@1.2.3
npx ark audit
```

With pnpm:

```bash
pnpm add -D @alipajand/agent-readiness-kit@1.2.3
pnpm ark audit
```

## Global install

```bash
npm install -g @alipajand/agent-readiness-kit@1.2.3
ark audit
```

## Check where a release came from

Each release is published by this repository's `.github/workflows/publish.yml` from the release tag,
with [npm provenance](https://docs.npmjs.com/generating-provenance-statements). In a project that
has the package installed, `npm audit signatures` checks the registry signature and the provenance
attestation. The package page on npmjs.com links the provenance to the commit and the workflow run.

## From GitHub, pinned to a commit

To run a commit that is not on npm, or to avoid the registry, run it from GitHub with npm 11 or later
(npm 10, the default on Node.js 22, exits with code 1 and no message when `npx` runs a package from
git). Pin the commit SHA, because tags can be moved: `652a5e62af207f55a48e69fdf6746e8d8723a957` is `v1.2.3`.

```bash
npx --yes --allow-git=all \
  --package=github:alipajand/agent-readiness-kit#652a5e62af207f55a48e69fdf6746e8d8723a957 \
  -- ark audit
```

`--allow-git=all` is required on npm 12, which refuses packages fetched from git by default. pnpm 11
and later also refuse to build a git package until it is allowed in `pnpm-workspace.yaml`:

```yaml
allowBuilds:
  '@alipajand/agent-readiness-kit@https://codeload.github.com/alipajand/agent-readiness-kit/tar.gz/652a5e62af207f55a48e69fdf6746e8d8723a957': true
```

## GitHub Actions

```yaml
- uses: actions/setup-node@v7
  with:
    node-version: 24
- run: npx --yes @alipajand/agent-readiness-kit@1.2.3 audit --min-score 70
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
