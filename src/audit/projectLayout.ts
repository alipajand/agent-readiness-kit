import path from 'node:path';
import { escapePath } from 'tinyglobby';
import { findFiles } from '../fs/findFiles.js';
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
): Promise<string[]> {
  const files = await findFiles(repoPath, patterns, {
    ignore: LAYOUT_IGNORE,
    ...(deep !== undefined ? { deep } : {}),
  });
  return files.map((f) => path.relative(repoPath, f).split(path.sep).join('/'));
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
  if (await repoFileExists(repoPath, 'README.md')) {
    return { rel: 'README.md', kind: 'root' };
  }
  for (const [rel, kind] of [
    ['.github/README.md', 'github'],
    ['docs/README.md', 'docs'],
  ] as const) {
    if (await repoFileExists(repoPath, rel)) return { rel, kind };
  }
  // Only when the root is not a project itself: a Go module at the root with
  // a `web/README.md` beside it still lacks a README.
  const folders = projectRoots(ecosystems).slice(1);
  if (folders.length === 1 && !hasRootManifest(ecosystems)) {
    const rel = `${folders[0]}/README.md`;
    if (await repoFileExists(repoPath, rel)) return { rel, kind: 'project' };
  }
  if (
    ecosystems.ids.length === 0 &&
    (await repoFileExists(repoPath, 'profile/README.md'))
  ) {
    return { rel: 'profile/README.md', kind: 'profile' };
  }
  return null;
}

export function describeReadme(readme: ReadmeLocation): string {
  switch (readme.kind) {
    case 'root':
      return 'README.md found';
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
 * Exact `docs/ARCHITECTURE.md` and `docs/architecture.md` come first.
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
  return [
    ...preferred.filter((p) => found.includes(p)),
    ...found.filter((p) => !preferred.includes(p)),
  ];
}

const DECISION_DIRS =
  '{adr,adrs,ADR,ADRs,decisions,decision-records,rfcs,RFCs,RFC,rfc}';

/**
 * Architecture decision records and design proposals: files in an `adr/`,
 * `decisions/`, or `rfcs/` folder under `docs/`, `doc/`, `dev-docs/`, or at
 * the root, and `docs/**` decision logs (`*decisions*`, `*decision-record*`,
 * `*decision-log*`; a `decision-tree.md` does not count). Returns the
 * folders (or files) that hold them.
 */
export async function findDecisionRecords(
  repoPath: string,
  roots: readonly string[],
): Promise<string[]> {
  const patterns = roots.flatMap((root) => [
    under(root, `{docs,doc,dev-docs}/**/${DECISION_DIRS}/**/*.${DOC_EXT}`),
    under(root, `${DECISION_DIRS}/**/*.${DOC_EXT}`),
    under(
      root,
      `docs/**/*{decisions,Decisions,DECISIONS,decision-record,decision-log,DECISION_RECORD,DECISION_LOG}*.${DOC_EXT}`,
    ),
  ]);
  const found = await find(repoPath, patterns);
  const holders = new Set<string>();
  for (const rel of found) {
    const parts = rel.split('/');
    const idx = parts.findIndex((p) =>
      /^(?:adrs?|decisions|decision-records|rfcs?)$/i.test(p),
    );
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
 * are what `ark init` scaffolds, so they are left out.
 */
export async function findDocsFiles(
  repoPath: string,
  roots: readonly string[],
): Promise<string[]> {
  const files = await find(
    repoPath,
    roots.map((root) => under(root, `docs/**/*.${DOC_EXT}`)),
  );
  return files.filter((f) => !/(?:^|\/)docs\/prompts\//.test(f));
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
    'release-notes.md',
    'docs/CHANGELOG.md',
  ];
  const root: string[] = [];
  for (const rel of rootNames) {
    if (await repoFileExists(repoPath, rel)) root.push(rel);
  }
  if (root.length > 0) return root;
  return find(repoPath, [
    `docs/**/{changelog,CHANGELOG,changes,CHANGES,history,HISTORY,release-notes,RELEASE_NOTES,releases,whats-new}.${DOC_EXT}`,
    `docs/**/{release,releases,release-notes,changelog}/**/*.${DOC_EXT}`,
    '{packages,apps,crates,modules}/*/CHANGELOG.md',
  ]);
}
