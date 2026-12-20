import path from 'node:path';
import { escapePath } from 'tinyglobby';
import { findFiles, relativeToRepo } from '../fs/findFiles.js';
import { readTextFile } from '../fs/readTextFile.js';
import {
  ECOSYSTEM_SCAN_IGNORE,
  type DetectedEcosystems,
} from './ecosystems.js';
import {
  hasTomlTable,
  readRoot,
  readRootJson,
  repoFileExists,
  tomlTables,
} from './projectFiles.js';

/**
 * Repository layout helpers shared by the architecture, navigability, and
 * documentation checks. Everything here is a bounded glob from a fixed
 * prefix, so large repositories are not walked from the root.
 */

const DOC_EXT = '{md,mdx,rst}';

/** Fixture, example, and build directories never describe the repository. */
const LAYOUT_IGNORE = [...ECOSYSTEM_SCAN_IGNORE];

async function find(
  repoPath: string,
  patterns: string[],
  deep?: number,
  caseInsensitive = false,
): Promise<string[]> {
  const files = await findFiles(repoPath, patterns, {
    ignore: LAYOUT_IGNORE,
    caseInsensitive,
    ...(deep !== undefined ? { deep } : {}),
  });
  return files.map((f) => relativeToRepo(repoPath, f));
}

/**
 * The first of `rels` that exists, matched case-insensitively on every
 * platform (`Readme.md`, `changelog.md`), as its real repository path. An
 * exact-case match wins when both exist.
 */
export async function findFileIgnoringCase(
  repoPath: string,
  rels: readonly string[],
): Promise<string | null> {
  for (const rel of rels) {
    const matches = await find(repoPath, [escapePath(rel)], undefined, true);
    if (matches.length > 0) {
      return matches.includes(rel) ? rel : matches[0];
    }
  }
  return null;
}

/** Upper bound on pages read to check that they have content. */
const MAX_PAGES_READ = 500;

/** True when the file has at least one non-blank line. */
async function hasContent(repoPath: string, rel: string): Promise<boolean> {
  const text = await readTextFile(path.join(repoPath, rel));
  return text !== null && /\S/.test(text);
}

/**
 * The files of `rels` with content, in order, stopping after `limit` found
 * or `MAX_PAGES_READ` read. Empty placeholder files do not count as docs.
 */
export async function withContent(
  repoPath: string,
  rels: readonly string[],
  limit = Infinity,
): Promise<{ files: string[]; truncated: boolean }> {
  const files: string[] = [];
  let read = 0;
  for (const rel of rels) {
    if (files.length >= limit) break;
    if (read >= MAX_PAGES_READ) return { files, truncated: true };
    read++;
    if (await hasContent(repoPath, rel)) files.push(rel);
  }
  return { files, truncated: false };
}

/**
 * The repository root (`''`) followed by each top-level folder that holds a
 * project manifest of its own, such as `frontend/` with `frontend/package.json`
 * or `backend/` with `backend/pyproject.toml`.
 */
export function projectRoots(ecosystems: DetectedEcosystems): string[] {
  const folders = new Set<string>();
  for (const list of Object.values(ecosystems.manifests)) {
    for (const rel of list ?? []) {
      const parts = rel.split('/');
      if (parts.length === 2) folders.add(parts[0]);
    }
  }
  return ['', ...[...folders].sort().slice(0, MAX_PROJECT_FOLDERS)];
}

/** Bounds the globs repeated per project folder in very wide repositories. */
const MAX_PROJECT_FOLDERS = 20;

/** True when a project manifest sits at the repository root. */
function hasRootManifest(ecosystems: DetectedEcosystems): boolean {
  return Object.values(ecosystems.manifests).some((list) =>
    (list ?? []).some((rel) => !rel.includes('/')),
  );
}

function under(root: string, pattern: string): string {
  return root === '' ? pattern : `${escapePath(root)}/${pattern}`;
}

export type ReadmeLocation = {
  rel: string;
  /** Why this file counts as the repository README. */
  kind: 'root' | 'github' | 'docs' | 'profile' | 'project';
};

/**
 * The README a reader of the repository sees. GitHub shows `.github/`, then
 * the root, then `docs/`; an organization's `.github` repository shows
 * `profile/README.md` on the organization page; and a repository whose only
 * project lives in one folder (`frontend/README.md`) is documented there.
 */
export async function findReadme(
  repoPath: string,
  ecosystems: DetectedEcosystems,
): Promise<ReadmeLocation | null> {
  // GitHub's own order when several exist: `.github/`, the root, `docs/`.
  // A blank file is passed over, so an empty `.github/README.md` does not
  // hide the root README; when every one is blank, the root one still counts
  // as present, as before.
  // README names are matched in any case (`Readme.md`), on every platform.
  const blank: ReadmeLocation[] = [];
  for (const [rel, kind] of [
    ['.github/README.md', 'github'],
    ['README.md', 'root'],
    ['docs/README.md', 'docs'],
  ] as const) {
    const found = await findFileIgnoringCase(repoPath, [rel]);
    if (!found) continue;
    if (await hasContent(repoPath, found)) return { rel: found, kind };
    blank.push({ rel: found, kind });
  }
  if (blank.length > 0) {
    return blank.find((r) => r.kind === 'root') ?? blank[0];
  }
  // Only when the root is not a project itself: a Go module at the root with
  // a `web/README.md` beside it still lacks a README.
  const folders = projectRoots(ecosystems).slice(1);
  if (folders.length === 1 && !hasRootManifest(ecosystems)) {
    const found = await findFileIgnoringCase(repoPath, [
      `${folders[0]}/README.md`,
    ]);
    if (found) return { rel: found, kind: 'project' };
  }
  if (ecosystems.ids.length === 0) {
    const found = await findFileIgnoringCase(repoPath, ['profile/README.md']);
    if (found) return { rel: found, kind: 'profile' };
  }
  return null;
}

export function describeReadme(readme: ReadmeLocation): string {
  switch (readme.kind) {
    case 'root':
      return `${readme.rel} found`;
    case 'github':
    case 'docs':
      return `README found: ${readme.rel} (GitHub shows it as the repository README)`;
    case 'profile':
      return `Organization profile README found: ${readme.rel}`;
    case 'project':
      return `README found in the project folder: ${readme.rel}`;
  }
}

const ARCH_NAMES = '{architecture,Architecture,ARCHITECTURE}';

/**
 * Architecture and project layout documents: `ARCHITECTURE.md` at a project
 * root, any `docs/**` file with "architecture" in its name or inside an
 * `architecture/` folder, and `docs/**` project layout or structure guides.
 * Exact `docs/ARCHITECTURE.md` and `docs/architecture.md` come first. Empty
 * files do not count; at most five are returned.
 */
export async function findArchitectureDocs(
  repoPath: string,
  roots: readonly string[],
): Promise<string[]> {
  const preferred = ['docs/ARCHITECTURE.md', 'docs/architecture.md'];
  const patterns = roots.flatMap((root) => [
    under(root, `${ARCH_NAMES}.md`),
    under(root, `docs/**/*${ARCH_NAMES}*.${DOC_EXT}`),
    under(root, `docs/**/${ARCH_NAMES}/**/*.${DOC_EXT}`),
    under(
      root,
      `docs/**/*{project-layout,project-structure,PROJECT_LAYOUT,PROJECT_STRUCTURE}*.${DOC_EXT}`,
    ),
  ]);
  const found = await find(repoPath, patterns);
  const ordered = [
    ...preferred.filter((p) => found.includes(p)),
    ...found.filter((p) => !preferred.includes(p)),
  ];
  return (await withContent(repoPath, ordered, 5)).files;
}

const DECISION_FOLDER = /^(?:adrs?|decisions|decision-records|rfcs?)$/i;

function inDecisionFolder(rel: string): boolean {
  return rel
    .split('/')
    .slice(0, -1)
    .some((p) => DECISION_FOLDER.test(p));
}

/** Words that may come before the decision word in a decision log's name. */
const DECISION_QUALIFIERS = new Set([
  'architecture',
  'architectural',
  'design',
  'technical',
  'tech',
  'key',
  'project',
]);

/**
 * A decision log file name: after an optional number prefix and qualifiers
 * such as "architecture" or "design", the whole word `decisions`, `adr`, or
 * `decision` followed by `record(s)` or `log`. `06-decisions.md` and
 * `design-decisions.md` count; `no-decisions.md` and `decision-tree.md` do
 * not.
 */
export function isDecisionLogName(base: string): boolean {
  const words = base
    .replace(/\.(?:md|mdx|rst)$/i, '')
    .toLowerCase()
    .split(/[-_.\s]+/)
    .filter((w) => w !== '' && !/^\d+$/.test(w));
  let i = 0;
  while (i < words.length && DECISION_QUALIFIERS.has(words[i])) i++;
  const word = words[i];
  const next = words[i + 1];
  return (
    word === 'decisions' ||
    word === 'adr' ||
    word === 'adrs' ||
    (word === 'decision' &&
      (next === 'record' || next === 'records' || next === 'log'))
  );
}

const DECISION_DIRS =
  '{adr,adrs,ADR,ADRs,decisions,decision-records,rfcs,RFCs,RFC,rfc}';

/**
 * Architecture decision records and design proposals: files in an `adr/`,
 * `decisions/`, or `rfcs/` folder under `docs/`, `doc/`, `dev-docs/`, or at
 * the root, and `docs/**` decision logs named as `isDecisionLogName`
 * describes. Empty files do not count. Returns the folders (or files) that
 * hold them.
 */
export async function findDecisionRecords(
  repoPath: string,
  roots: readonly string[],
): Promise<string[]> {
  const patterns = roots.flatMap((root) => [
    under(root, `{docs,doc,dev-docs}/**/${DECISION_DIRS}/**/*.${DOC_EXT}`),
    under(root, `${DECISION_DIRS}/**/*.${DOC_EXT}`),
    under(root, `docs/**/*{decision,Decision,DECISION}*.${DOC_EXT}`),
    under(root, `docs/**/*{adr,Adr,ADR}*.${DOC_EXT}`),
  ]);
  const candidates = (await find(repoPath, patterns)).filter(
    (rel) =>
      inDecisionFolder(rel) || isDecisionLogName(path.posix.basename(rel)),
  );
  const { files } = await withContent(repoPath, candidates);
  const holders = new Set<string>();
  for (const rel of files) {
    const parts = rel.split('/');
    const idx = parts.slice(0, -1).findIndex((p) => DECISION_FOLDER.test(p));
    holders.add(idx >= 0 ? parts.slice(0, idx + 1).join('/') : rel);
  }
  return [...holders].sort();
}

export type ModuleLayout = { label: string; files: string[] };

const NEXT_ROUTE_FILES = '{page,layout,route}.{tsx,jsx,ts,js,mdx}';
const PY_NON_PACKAGES = new Set([
  'tests',
  'test',
  'docs',
  'doc',
  'examples',
  'example',
  'scripts',
  'tools',
  'benchmarks',
  'bench',
]);

/**
 * Conventional source layouts that tell an agent where code lives: Next.js
 * App Router route folders, JavaScript workspace packages, Go `cmd/` with
 * `internal/` or `pkg/`, Rust workspaces, and Python packages in `src/` or
 * with subpackages. Checked at the root and in each project folder.
 */
export async function detectModuleLayouts(
  repoPath: string,
  roots: readonly string[],
): Promise<ModuleLayout[]> {
  const layouts: ModuleLayout[] = [];
  const seen = new Set<string>();
  const add = (kind: string, label: string, files: string[]) => {
    if (seen.has(kind)) return;
    seen.add(kind);
    layouts.push({ label, files });
  };

  for (const root of roots) {
    const prefix = root === '' ? '' : `${root}/`;

    const appRoutes = (await usesNext(repoPath, prefix))
      ? await find(repoPath, [
          under(root, `app/**/${NEXT_ROUTE_FILES}`),
          under(root, `src/app/**/${NEXT_ROUTE_FILES}`),
        ])
      : [];
    if (appRoutes.length > 0) {
      const dir = appRoutes[0].startsWith(`${prefix}src/app/`)
        ? `${prefix}src/app`
        : `${prefix}app`;
      add('next-app', `Next.js App Router routes: ${dir}/`, [dir]);
    }

    if (root === '') {
      const pkgs = await find(
        repoPath,
        ['{packages,apps,modules,libs,services}/*/package.json'],
        3,
      );
      if (pkgs.length >= 2) {
        const dirs = [...new Set(pkgs.map((p) => p.split('/')[0]))];
        add(
          'workspace',
          `Workspace packages (${pkgs.length}): ${dirs.map((d) => `${d}/`).join(', ')}`,
          dirs,
        );
      }
    }

    const goCmd = await find(repoPath, [under(root, 'cmd/**/*.go')], 4);
    if (goCmd.length > 0) {
      const goPkgs = await find(
        repoPath,
        [under(root, '{internal,pkg}/**/*.go')],
        4,
      );
      if (goPkgs.length > 0) {
        const dirs = [
          `${prefix}cmd`,
          ...new Set(
            goPkgs.map((p) =>
              p
                .split('/')
                .slice(0, prefix ? 2 : 1)
                .join('/'),
            ),
          ),
        ];
        add('go', `Go layout: ${dirs.map((d) => `${d}/`).join(', ')}`, dirs);
      }
    }

    const cargo = await readRoot(repoPath, `${prefix}Cargo.toml`);
    if (cargo && hasTomlTable(tomlTables(cargo), 'workspace')) {
      const members = (
        await find(
          repoPath,
          [under(root, '*/Cargo.toml'), under(root, '*/*/Cargo.toml')],
          prefix ? 4 : 3,
        )
      ).filter((p) => !/(?:^|\/)(?:fuzz|benches|examples)\//.test(p));
      if (members.length >= 2) {
        const depth = prefix ? 2 : 1;
        const dirs = [
          ...new Set(
            members.map((m) => m.split('/').slice(0, depth).join('/')),
          ),
        ];
        add(
          'rust',
          `Rust workspace (${members.length} crates): ${dirs.map((d) => `${d}/`).join(', ')}`,
          dirs,
        );
      }
    }

    const pyProject =
      (await repoFileExists(repoPath, `${prefix}pyproject.toml`)) ||
      (await repoFileExists(repoPath, `${prefix}setup.py`)) ||
      (await repoFileExists(repoPath, `${prefix}setup.cfg`));
    if (pyProject) {
      const srcPkgs = await find(
        repoPath,
        [under(root, 'src/*/__init__.py')],
        4,
      );
      if (srcPkgs.length > 0) {
        const pkg = path.posix.dirname(srcPkgs[0]);
        add('python', `Python src layout: ${pkg}/`, [pkg]);
      } else {
        const subpackages = (
          await find(repoPath, [under(root, '*/*/__init__.py')], prefix ? 4 : 3)
        ).filter((p) => !PY_NON_PACKAGES.has(p.split('/')[prefix ? 1 : 0]));
        const byPackage = new Map<string, number>();
        for (const p of subpackages) {
          const pkg = p
            .split('/')
            .slice(0, prefix ? 2 : 1)
            .join('/');
          if (await repoFileExists(repoPath, `${pkg}/__init__.py`)) {
            byPackage.set(pkg, (byPackage.get(pkg) ?? 0) + 1);
          }
        }
        const top = [...byPackage.entries()].find(([, n]) => n >= 2);
        if (top) {
          add(
            'python',
            `Python package with subpackages: ${top[0]}/ (${top[1]})`,
            [top[0]],
          );
        }
      }
    }
  }
  return layouts;
}

type PackageJson = {
  dependencies?: Record<string, unknown>;
  devDependencies?: Record<string, unknown>;
};

/** A `next.config.*` file or a `next` dependency in the folder's package.json. */
async function usesNext(repoPath: string, prefix: string): Promise<boolean> {
  const configs = await find(
    repoPath,
    [`${escapePath(prefix)}next.config.{js,mjs,cjs,ts,mts}`],
    prefix ? 2 : 1,
  );
  if (configs.length > 0) return true;
  const pkg = await readRootJson<PackageJson>(
    repoPath,
    `${prefix}package.json`,
  );
  return Boolean(pkg?.dependencies?.next ?? pkg?.devDependencies?.next);
}

/**
 * Markdown, MDX, and reStructuredText files under `docs/` of each root.
 * Prompt templates (`docs/prompts/`) are scored as prompt assets instead, and
 * are what `ark init` scaffolds, so they are left out, as are reports ark
 * itself writes (`docs/agent-readiness-report.md`).
 */
export async function findDocsFiles(
  repoPath: string,
  roots: readonly string[],
): Promise<string[]> {
  const files = await find(
    repoPath,
    roots.map((root) => under(root, `docs/**/*.${DOC_EXT}`)),
  );
  return files.filter(
    (f) =>
      !/(?:^|\/)docs\/prompts\//.test(f) &&
      !/(?:^|\/)agent-readiness-report\.[^/]+$/.test(f),
  );
}

/** The `docs` folder a page from `findDocsFiles` belongs to. */
export function docsFolderOf(rel: string): string {
  return rel.startsWith('docs/') ? 'docs' : `${rel.split('/')[0]}/docs`;
}

/**
 * Changelogs and release notes beyond the root `CHANGELOG.md`: common root
 * names, `docs/**` changelog or release-note files and folders, and
 * per-package changelogs written by tools such as Changesets.
 */
export async function findChangelogs(repoPath: string): Promise<string[]> {
  const rootNames = [
    'CHANGELOG.md',
    'CHANGELOG',
    'CHANGELOG.rst',
    'CHANGES.md',
    'CHANGES.rst',
    'CHANGES',
    'HISTORY.md',
    'HISTORY.rst',
    'NEWS.md',
    'NEWS.rst',
    'NEWS',
    'RELEASES.md',
    'RELEASE_NOTES.md',
    'RELEASE-NOTES.md',
    'docs/CHANGELOG.md',
  ];
  // Names are matched in any case (`changelog.md`), on every platform.
  const root = await findFileIgnoringCase(repoPath, rootNames);
  if (root) return [root];
  return find(
    repoPath,
    [
      `docs/**/{changelog,changes,history,release-notes,release_notes,releases,whats-new}.${DOC_EXT}`,
      `docs/**/{release,releases,release-notes,changelog}/**/*.${DOC_EXT}`,
      '{packages,apps,crates,modules}/*/CHANGELOG.md',
    ],
    undefined,
    true,
  );
}
