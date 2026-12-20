import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtemp, rm, writeFile, mkdir, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { checkArchitecture } from '../src/audit/checks/architecture.js';
import { checkNavigability } from '../src/audit/checks/navigability.js';
import { checkDocumentation } from '../src/audit/checks/documentation.js';
import { isDecisionLogName } from '../src/audit/projectLayout.js';

// Minimized layouts of common real-world repositories (#62). Each fixture
// holds only the files the check needs to see.

async function put(root: string, rel: string, content = ''): Promise<void> {
  await mkdir(path.dirname(path.join(root, rel)), { recursive: true });
  await writeFile(path.join(root, rel), content);
}

const NEXT_PKG = JSON.stringify({ dependencies: { next: '15.0.0' } });

const messages = (r: { findings: { message: string }[] }) =>
  r.findings.map((f) => f.message);

describe('framework and workspace layouts (navigability)', () => {
  let repo: string;
  beforeEach(async () => {
    repo = await mkdtemp(path.join(tmpdir(), 'ark-layout-'));
  });
  afterEach(async () => {
    await rm(repo, { recursive: true, force: true });
  });

  it('recognises a Next.js App Router project in src/app', async () => {
    await put(repo, 'package.json', NEXT_PKG);
    await put(repo, 'src/app/layout.tsx');
    await put(repo, 'src/app/(marketing)/page.tsx');
    await put(repo, 'src/components/Button.tsx');
    const result = await checkNavigability(repo);
    expect(result.score).toBe(3);
    expect(messages(result)).toContain(
      'Module layout: Next.js App Router routes: src/app/',
    );
  });

  it('recognises root app/ route folders', async () => {
    await put(repo, 'package.json', '{}');
    await put(repo, 'next.config.ts', 'export default {};');
    await put(repo, 'app/page.tsx');
    await put(repo, 'app/product/[handle]/page.tsx');
    const result = await checkNavigability(repo);
    expect(messages(result)).toContain(
      'Module layout: Next.js App Router routes: app/',
    );
  });

  it('recognises packages/* and apps/* workspaces', async () => {
    await put(repo, 'package.json', '{}');
    await put(repo, 'packages/core/package.json', '{}');
    await put(repo, 'apps/web/package.json', '{}');
    const result = await checkNavigability(repo);
    expect(messages(result)).toContain(
      'Module layout: Workspace packages (2): apps/, packages/',
    );
  });

  it('recognises a Go cmd/ + internal/ layout', async () => {
    await put(repo, 'go.mod', 'module example.com/svc\n');
    await put(repo, 'cmd/svc/main.go', 'package main\n');
    await put(repo, 'internal/server/server.go', 'package server\n');
    const result = await checkNavigability(repo);
    expect(messages(result)).toContain(
      'Module layout: Go layout: cmd/, internal/',
    );
  });

  it('does not treat cmd/ alone as a Go layout', async () => {
    await put(repo, 'go.mod', 'module example.com/svc\n');
    await put(repo, 'cmd/svc/main.go', 'package main\n');
    expect((await checkNavigability(repo)).score).toBe(0);
  });

  it('recognises a Rust workspace with crates/*', async () => {
    await put(repo, 'Cargo.toml', '[workspace]\nmembers = ["crates/*"]\n');
    await put(repo, 'crates/core/Cargo.toml', '[package]\nname = "core"\n');
    await put(repo, 'crates/cli/Cargo.toml', '[package]\nname = "cli"\n');
    const result = await checkNavigability(repo);
    expect(messages(result)).toContain(
      'Module layout: Rust workspace (2 crates): crates/',
    );
  });

  it('recognises a Python src/<pkg> layout', async () => {
    await put(repo, 'pyproject.toml', '[project]\nname = "pkg"\n');
    await put(repo, 'src/pkg/__init__.py');
    const result = await checkNavigability(repo);
    expect(messages(result)).toContain(
      'Module layout: Python src layout: src/pkg/',
    );
  });

  it('recognises a flat Python package with subpackages, not tests/', async () => {
    await put(repo, 'pyproject.toml', '[project]\nname = "stats"\n');
    await put(repo, 'stats/__init__.py');
    await put(repo, 'stats/regression/__init__.py');
    await put(repo, 'stats/tsa/__init__.py');
    await put(repo, 'tests/__init__.py');
    await put(repo, 'tests/unit/__init__.py');
    await put(repo, 'tests/e2e/__init__.py');
    const result = await checkNavigability(repo);
    expect(messages(result)).toContain(
      'Module layout: Python package with subpackages: stats/ (2)',
    );
    expect(messages(result).some((m) => m.includes('tests/'))).toBe(false);
  });

  it('looks for layouts inside a project folder', async () => {
    await put(repo, 'frontend/package.json', NEXT_PKG);
    await put(repo, 'frontend/src/app/page.tsx');
    const result = await checkNavigability(repo);
    expect(messages(result)).toContain(
      'Module layout: Next.js App Router routes: frontend/src/app/',
    );
  });

  it('does not call app/ route files Next.js without a Next.js signal', async () => {
    await put(repo, 'package.json', '{}');
    await put(repo, 'src/app/layout.ts');
    expect((await checkNavigability(repo)).score).toBe(0);
  });

  it('gives one extra point for a second distinct layout', async () => {
    await put(repo, 'package.json', NEXT_PKG);
    await put(repo, 'app/page.tsx');
    await put(repo, 'packages/a/package.json', '{}');
    await put(repo, 'packages/b/package.json', '{}');
    expect((await checkNavigability(repo)).score).toBe(4);
  });

  it('ignores layouts that exist only in fixtures and examples', async () => {
    await put(repo, 'tests/fixtures/next/app/page.tsx');
    await put(repo, 'examples/svc/cmd/x/main.go');
    await put(repo, 'examples/svc/internal/y/y.go');
    expect((await checkNavigability(repo)).score).toBe(0);
  });

  it('does not count a file named *infrastructure*.md as a structure doc', async () => {
    await put(repo, 'docs/guides/managing-infrastructure.md', '# Infra');
    expect((await checkNavigability(repo)).score).toBe(0);
  });
});

describe('architecture docs and decision records', () => {
  let repo: string;
  beforeEach(async () => {
    repo = await mkdtemp(path.join(tmpdir(), 'ark-archdocs-'));
    await put(repo, 'README.md', '# Project');
  });
  afterEach(async () => {
    await rm(repo, { recursive: true, force: true });
  });

  it('finds ARCHITECTURE.md at the repository root', async () => {
    await put(repo, 'ARCHITECTURE.md', '# Architecture\nComponents.');
    const result = await checkArchitecture(repo);
    expect(result.score).toBe(12);
    expect(messages(result)).toContain('Architecture doc: ARCHITECTURE.md');
  });

  it('finds a numbered architecture doc nested under docs/', async () => {
    await put(repo, 'docs/plan/05-architecture.md', '# Architecture');
    const result = await checkArchitecture(repo);
    expect(result.score).toBe(12);
    expect(messages(result)).toContain(
      'Architecture doc: docs/plan/05-architecture.md',
    );
  });

  it('finds a docs/**/architecture/ folder and a project layout guide', async () => {
    await put(repo, 'docs/content/concepts/architecture/_index.md', '# A');
    expect((await checkArchitecture(repo)).score).toBe(12);
    await rm(path.join(repo, 'docs'), { recursive: true });
    await put(repo, 'docs/project-layout.md', '# Layout');
    expect((await checkArchitecture(repo)).score).toBe(12);
  });

  it('finds a separate decisions file and an RFC folder', async () => {
    await put(repo, 'docs/plan/06-decisions.md', '# Decisions');
    const fileResult = await checkArchitecture(repo);
    expect(fileResult.score).toBe(12);
    expect(messages(fileResult)).toContain(
      'Decision record: docs/plan/06-decisions.md',
    );
    await rm(path.join(repo, 'docs'), { recursive: true });
    await put(repo, 'dev-docs/RFCs/v5/viewports.md', '# RFC');
    const rfcResult = await checkArchitecture(repo);
    expect(messages(rfcResult)).toContain(
      'ADR/decisions directory: dev-docs/RFCs',
    );
  });

  it('finds an architecture doc in a project folder', async () => {
    await put(repo, 'ui/package.json', '{}');
    await put(repo, 'ui/docs/ARCHITECTURE.md', '# UI architecture');
    expect(messages(await checkArchitecture(repo))).toContain(
      'Architecture doc: ui/docs/ARCHITECTURE.md',
    );
  });

  it('finds docs/ADR.md, a decision log named only ADR (#73)', async () => {
    await put(repo, 'docs/ADR.md', '# Decisions\n\n## 1. Use TypeScript');
    const result = await checkArchitecture(repo);
    expect(result.score).toBe(12);
    expect(messages(result)).toContain('Decision record: docs/ADR.md');
    await rm(path.join(repo, 'docs'), { recursive: true });
    await put(repo, 'docs/guide/adrs.md', '# ADRs');
    expect(messages(await checkArchitecture(repo))).toContain(
      'Decision record: docs/guide/adrs.md',
    );
    await rm(path.join(repo, 'docs'), { recursive: true });
    await put(repo, 'docs/quadratic.md', '# Not a decision log');
    expect((await checkArchitecture(repo)).score).toBe(5);
  });

  it('does not count a file that only mentions "decision" in its name', async () => {
    await put(repo, 'docs/decision-tree.md', '# Which API to call');
    expect((await checkArchitecture(repo)).score).toBe(5);
  });

  it('does not follow a docs/architecture symlink out of the repository', async () => {
    const outside = await mkdtemp(path.join(tmpdir(), 'ark-outside-'));
    try {
      await put(outside, 'overview.md', '# Elsewhere');
      await put(outside, 'ARCHITECTURE.md', '# Elsewhere');
      await mkdir(path.join(repo, 'docs'), { recursive: true });
      await symlink(outside, path.join(repo, 'docs', 'architecture'));
      await symlink(
        path.join(outside, 'ARCHITECTURE.md'),
        path.join(repo, 'ARCHITECTURE.md'),
      );
      expect((await checkArchitecture(repo)).score).toBe(5);
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });

  it('still fails without any architecture or decision document', async () => {
    await put(repo, 'docs/guide.md', '# Guide');
    await put(repo, 'tests/fixtures/app/ARCHITECTURE.md', '# fixture');
    const result = await checkArchitecture(repo);
    expect(result.score).toBe(5);
    expect(
      messages(result).includes(
        'No architecture doc or ADR directory (required for >10 points)',
      ),
    ).toBe(true);
  });
});

describe('READMEs outside the root and docs/ pages', () => {
  let repo: string;
  beforeEach(async () => {
    repo = await mkdtemp(path.join(tmpdir(), 'ark-readme-'));
  });
  afterEach(async () => {
    await rm(repo, { recursive: true, force: true });
  });

  it('accepts the README of a project that lives in one subfolder', async () => {
    await put(repo, 'frontend/package.json', '{}');
    await put(repo, 'frontend/README.md', '# App\n');
    await put(repo, 'frontend/docs/a.md', '# Page');
    await put(repo, 'frontend/docs/b.md', '# Page');
    await put(repo, 'frontend/docs/c.md', '# Page');
    const arch = await checkArchitecture(repo);
    expect(messages(arch)).toContain(
      'README found in the project folder: frontend/README.md',
    );
    expect(arch.score).toBe(5);
    const docs = await checkDocumentation(repo);
    expect(messages(docs)).not.toContain('README.md not found');
    expect(messages(docs)).not.toContain('No documentation files detected');
    expect(messages(docs)).toContain(
      'Documentation pages: 3 in frontend/docs/',
    );
  });

  it('still requires a root README when there are several project folders', async () => {
    await put(repo, 'backend/pyproject.toml', '[project]\nname = "api"\n');
    await put(repo, 'backend/README.md', '# API');
    await put(repo, 'frontend/package.json', '{}');
    await put(repo, 'frontend/README.md', '# Web');
    const arch = await checkArchitecture(repo);
    expect(arch.score).toBe(0);
    expect(messages(arch)).toContain(
      'README.md not found (required for >5 points)',
    );
  });

  it('does not use a subfolder README when the root is a project itself', async () => {
    await put(repo, 'go.mod', 'module example.com/svc\n');
    await put(repo, 'web/package.json', '{}');
    await put(repo, 'web/README.md', '# Create React App');
    expect((await checkArchitecture(repo)).score).toBe(0);
  });

  it('escapes glob characters in project folder names', async () => {
    await put(repo, '[w]/package.json', '{}');
    await put(repo, 'w/README.md', '# Not the project');
    expect((await checkArchitecture(repo)).score).toBe(0);
    await put(repo, '[w]/README.md', '# Project');
    expect(messages(await checkArchitecture(repo))).toContain(
      'README found in the project folder: [w]/README.md',
    );
  });

  it('does not count docs/prompts/ or ark init scaffolding as docs pages', async () => {
    await put(repo, 'docs/ARCHITECTURE.md', '# Architecture');
    await put(repo, 'docs/prompts/QA_AUDIT_PROMPT.md');
    await put(repo, 'docs/prompts/FEATURE.md');
    await put(repo, 'docs/prompts/BUGFIX.md');
    expect(
      messages(await checkDocumentation(repo)).some((m) =>
        m.startsWith('Documentation pages'),
      ),
    ).toBe(false);
  });

  it('labels docs pages by the docs folder of their project', async () => {
    await put(repo, 'apidocs/package.json', '{}');
    for (const f of ['a', 'b', 'c'])
      await put(repo, `apidocs/docs/${f}.md`, '# Page');
    expect(messages(await checkDocumentation(repo))).toContain(
      'Documentation pages: 3 in apidocs/docs/',
    );
  });

  it('accepts .github/README.md, which GitHub shows as the README', async () => {
    await put(repo, '.github/README.md', '# Project');
    expect((await checkArchitecture(repo)).score).toBe(5);
  });

  it('prefers .github/README.md over the root README, as GitHub does (#73)', async () => {
    const rich = [
      '# Project',
      '## Overview',
      '## Install',
      '## Usage',
      '## Development',
      '## License',
      ...Array.from({ length: 20 }, (_, i) => `Line ${i}`),
    ].join('\n');
    await put(repo, 'README.md', '# Mirror');
    await put(repo, '.github/README.md', rich);
    expect(messages(await checkArchitecture(repo))).toContain(
      'README found: .github/README.md (GitHub shows it as the repository README)',
    );
    const docs = await checkDocumentation(repo);
    expect(docs.score).toBe(4);
    expect(docs.findings[0].files).toEqual(['.github/README.md']);
    // The root README still comes before docs/README.md.
    await rm(path.join(repo, '.github'), { recursive: true });
    await put(repo, 'docs/README.md', rich);
    expect(messages(await checkArchitecture(repo))).toContain(
      'README.md found',
    );
  });

  it('skips a blank README location and falls through to the next one (#73)', async () => {
    const rich = [
      '# Project',
      '## Overview',
      '## Install',
      '## Usage',
      '## Development',
      '## License',
      ...Array.from({ length: 20 }, (_, i) => `Line ${i}`),
    ].join('\n');
    await put(repo, '.github/README.md', ' \n\t\n');
    await put(repo, 'README.md', rich);
    expect(messages(await checkArchitecture(repo))).toContain(
      'README.md found',
    );
    const docs = await checkDocumentation(repo);
    expect(docs.score).toBe(4);
    expect(docs.findings[0].files).toEqual(['README.md']);
    // With every location blank, the root README still counts as present.
    await put(repo, 'README.md', '');
    expect((await checkArchitecture(repo)).score).toBe(5);
    expect(messages(await checkArchitecture(repo))).toContain(
      'README.md found',
    );
  });

  it('accepts profile/README.md in an organization profile repository', async () => {
    await put(repo, 'profile/README.md', '# Our org');
    await put(repo, 'CONTRIBUTING.md', '# Contributing');
    const arch = await checkArchitecture(repo);
    expect(messages(arch)).toContain(
      'Organization profile README found: profile/README.md',
    );
    const docs = await checkDocumentation(repo);
    expect(messages(docs)).not.toContain('README.md not found');
  });

  it('does not treat profile/README.md as the README of a code repository', async () => {
    await put(repo, 'package.json', '{}');
    await put(repo, 'profile/README.md', '# Profile page');
    expect((await checkArchitecture(repo)).score).toBe(0);
  });

  it('gives 2 points for at least three docs/ pages, and none for fewer', async () => {
    await put(repo, 'docs/a.md', '# Page');
    await put(repo, 'docs/guide/b.mdx', '# Page');
    expect((await checkDocumentation(repo)).score).toBe(0);
    await put(repo, 'docs/api/c.rst', '# Page');
    const result = await checkDocumentation(repo);
    expect(result.score).toBe(2);
    expect(messages(result)).toContain('Documentation pages: 3 in docs/');
  });
});

describe('docs page threshold per docs tree (#73)', () => {
  let repo: string;
  beforeEach(async () => {
    repo = await mkdtemp(path.join(tmpdir(), 'ark-docstrees-'));
  });
  afterEach(async () => {
    await rm(repo, { recursive: true, force: true });
  });

  it('does not add up pages from different docs trees', async () => {
    await put(repo, 'frontend/package.json', '{}');
    await put(repo, 'backend/pyproject.toml', '[project]\nname = "api"\n');
    await put(repo, 'docs/a.md', '# Page');
    await put(repo, 'frontend/docs/b.md', '# Page');
    await put(repo, 'backend/docs/c.md', '# Page');
    const none = await checkDocumentation(repo);
    expect(none.score).toBe(0);
    expect(
      messages(none).some((m) => m.startsWith('Documentation pages')),
    ).toBe(false);
    await put(repo, 'frontend/docs/d.md', '# Page');
    await put(repo, 'frontend/docs/e.md', '# Page');
    const result = await checkDocumentation(repo);
    expect(result.score).toBe(2);
    const pages = messages(result).find((m) =>
      m.startsWith('Documentation pages: 5 in '),
    );
    expect(pages?.split(' in ')[1].split(', ').sort()).toEqual([
      'backend/docs/',
      'docs/',
      'frontend/docs/',
    ]);
  });
});

describe('changelog equivalents', () => {
  let repo: string;
  beforeEach(async () => {
    repo = await mkdtemp(path.join(tmpdir(), 'ark-changelog-'));
  });
  afterEach(async () => {
    await rm(repo, { recursive: true, force: true });
  });

  for (const rel of [
    'CHANGES.rst',
    'NEWS.md',
    'release-notes.md',
    'docs/source/release/index.rst',
    'packages/core/CHANGELOG.md',
  ]) {
    it(`counts ${rel}`, async () => {
      await put(repo, rel, '# Changes');
      const result = await checkDocumentation(repo);
      expect(messages(result)).toContain(`CHANGELOG found: ${rel}`);
      expect(messages(result)).not.toContain('No CHANGELOG.md found');
    });
  }

  it('does not count a changelog inside node_modules or fixtures', async () => {
    await put(repo, 'node_modules/x/CHANGELOG.md', '# Changes');
    await put(repo, 'tests/fixtures/docs/changelog.md', '# Changes');
    expect(messages(await checkDocumentation(repo))).toContain(
      'No CHANGELOG.md found',
    );
  });
});

describe('names matched in any case, on every platform', () => {
  let repo: string;
  beforeEach(async () => {
    repo = await mkdtemp(path.join(tmpdir(), 'ark-case-'));
  });
  afterEach(async () => {
    await rm(repo, { recursive: true, force: true });
  });

  it('counts Readme.md, changelog.md, and Contributing.md', async () => {
    await put(repo, 'Readme.md', '# Project\n');
    await put(repo, 'changelog.md', '# Changes\n');
    await put(repo, 'Contributing.md', '# Contributing\n');
    const arch = await checkArchitecture(repo);
    expect(arch.score).toBe(5);
    expect(messages(arch)).toContain('Readme.md found');
    const docs = await checkDocumentation(repo);
    expect(messages(docs)).toContain('CHANGELOG found: changelog.md');
    expect(messages(docs)).toContain(
      'CONTRIBUTING guide found: Contributing.md',
    );
    expect(messages(docs)).not.toContain('README.md not found');
  });

  it('counts lower-case changelog equivalents such as history.rst', async () => {
    await put(repo, 'history.rst', 'Changes\n=======\n');
    expect(messages(await checkDocumentation(repo))).toContain(
      'CHANGELOG found: history.rst',
    );
  });
});

describe('empty files and generated reports earn nothing', () => {
  let repo: string;
  beforeEach(async () => {
    repo = await mkdtemp(path.join(tmpdir(), 'ark-empty-'));
    await put(repo, 'README.md', '# Project');
  });
  afterEach(async () => {
    await rm(repo, { recursive: true, force: true });
  });

  it('does not count empty or blank docs pages', async () => {
    await put(repo, 'docs/a.md', '# A');
    await put(repo, 'docs/b.md', '');
    await put(repo, 'docs/c.md', '  \n\n');
    expect(
      messages(await checkDocumentation(repo)).some((m) =>
        m.startsWith('Documentation pages'),
      ),
    ).toBe(false);
  });

  it('does not count ark reports as docs pages', async () => {
    await put(repo, 'docs/a.md', '# A');
    await put(repo, 'docs/b.md', '# B');
    await put(
      repo,
      'docs/agent-readiness-report.md',
      '# Agent Readiness Report',
    );
    await put(repo, 'docs/agent-readiness-report.html', '<html></html>');
    expect(
      messages(await checkDocumentation(repo)).some((m) =>
        m.startsWith('Documentation pages'),
      ),
    ).toBe(false);
  });

  it('does not count an empty architecture doc or decision record', async () => {
    await put(repo, 'ARCHITECTURE.md', '');
    // An empty docs/adr folder still counts, as in 1.1.1; other folders need content.
    await put(repo, 'dev-docs/RFCs/0001-record.md', '\n');
    await put(repo, 'docs/plan/06-decisions.md', '   ');
    expect((await checkArchitecture(repo)).score).toBe(5);
  });

  it('does not count no-decisions.md, but counts design-decisions.md', async () => {
    await put(repo, 'docs/no-decisions.md', '# Nothing decided yet');
    expect((await checkArchitecture(repo)).score).toBe(5);
    await put(repo, 'docs/design-decisions.md', '# Decisions');
    expect(messages(await checkArchitecture(repo))).toContain(
      'Decision record: docs/design-decisions.md',
    );
  });

  it('names decision logs by whole words', () => {
    for (const ok of [
      'decisions.md',
      '06-decisions.md',
      'architecture-decisions.md',
      'decision-log.md',
      'DECISION_RECORDS.md',
    ]) {
      expect(isDecisionLogName(ok)).toBe(true);
    }
    for (const no of [
      'no-decisions.md',
      'decision-tree.md',
      'indecisions.md',
      'undecided.md',
    ]) {
      expect(isDecisionLogName(no)).toBe(false);
    }
  });
});

describe('layout finding paths', () => {
  let repo: string;
  beforeEach(async () => {
    repo = await mkdtemp(path.join(tmpdir(), 'ark-slash-'));
  });
  afterEach(async () => {
    await rm(repo, { recursive: true, force: true });
  });

  it('reports nested layout, architecture, and docs paths with forward slashes', async () => {
    await put(repo, 'web/package.json', NEXT_PKG);
    await put(repo, 'web/src/app/dashboard/page.tsx', 'export {};');
    await put(repo, 'web/README.md', '# Web');
    await put(repo, 'web/docs/design/ARCHITECTURE.md', '# Architecture');
    await put(repo, 'web/docs/adr/0001-use-next.md', '# Use Next.js');
    await put(repo, 'web/docs/guide/a.md', '# A');
    await put(repo, 'web/docs/guide/b.md', '# B');
    await put(repo, 'web/CHANGELOG.md', '# Changes');
    const results = [
      await checkNavigability(repo),
      await checkArchitecture(repo),
      await checkDocumentation(repo),
    ];
    const reported = results.flatMap((r) =>
      r.findings.flatMap((f) => f.files ?? []),
    );
    expect(reported).toContain('web/src/app');
    expect(reported).toContain('web/README.md');
    expect(reported).toContain('web/docs/design/ARCHITECTURE.md');
    expect(reported).toContain('web/docs/adr');
    expect(reported).toContain('web/docs');
    expect(reported.filter((f) => f.includes('\\'))).toEqual([]);
    expect(
      results
        .flatMap((r) => r.findings.map((f) => f.message))
        .filter((m) => m.includes('\\')),
    ).toEqual([]);
  });
});
