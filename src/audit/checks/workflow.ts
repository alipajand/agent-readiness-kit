import { detectEcosystems, type DetectedEcosystems } from '../ecosystems.js';
import {
  isPackageJsonSource,
  readTaskSources,
  type TaskSource,
} from '../projectFiles.js';
import type { CategoryResult, Finding } from '../../types.js';

const MAX_SCORE = 15;

const ALL_SCRIPTS = [
  'dev',
  'build',
  'lint',
  'test',
  'typecheck',
  'format',
  'clean',
] as const;

type Role = (typeof ALL_SCRIPTS)[number];

const SCRIPT_POINTS: Record<Role, number> = {
  dev: 2,
  build: 3,
  lint: 2,
  test: 3,
  typecheck: 3,
  format: 1,
  clean: 1,
};

/**
 * Names that fill each role in task runners. `test`, `lint`, `typecheck`,
 * `build`, and `format` also match prefixed names such as `test-unit`.
 * package.json scripts use their own, narrower typecheck names (see
 * `PACKAGE_JSON_TYPECHECK_PREFIXES`); other npm scripts keep their exact names.
 */
const ROLE_ALIASES: Record<Role, string[]> = {
  dev: ['dev', 'run', 'serve', 'start', 'watch'],
  build: ['build', 'compile'],
  lint: ['lint', 'vet', 'clippy'],
  test: ['test', 'tests'],
  typecheck: ['typecheck', 'type-check', 'tsc', 'types', 'mypy', 'pyright'],
  format: ['format', 'fmt'],
  clean: ['clean'],
};

const PREFIX_ROLES = new Set<Role>([
  'build',
  'lint',
  'test',
  'typecheck',
  'format',
]);

/**
 * package.json script names that fill the typecheck role. Narrower than
 * `ROLE_ALIASES.typecheck`: npm scripts such as `types:generate` or
 * `types:build` emit declarations and check nothing, so `types` is left out.
 * `typecheck` and `type-check` also match prefixed names (`typecheck:watch`);
 * `tsc` and the `check:types` forms match exactly, so `tsc-alias`, a path
 * rewriting tool, does not count. Any other script counts when its command
 * runs a type checker without emitting (`runsTypecheck`), so `"types":
 * "tsc --noEmit"` counts and `"types": "tsc --emitDeclarationOnly"` does not.
 * Other npm
 * scripts keep their exact names (`start` is not `dev`, `test:unit` is not
 * `test`).
 */
const PACKAGE_JSON_TYPECHECK_PREFIXES = ['typecheck', 'type-check'];
const PACKAGE_JSON_TYPECHECK_NAMES = new Set([
  'tsc',
  'check:types',
  'check-types',
  'types:check',
]);

/** Ecosystems whose compiler type-checks during a build. */
const COMPILED = new Set(['go', 'rust']);

export const TASK_RUNNER_LIST =
  'package.json scripts, Makefile, justfile, Taskfile, pyproject.toml tasks, tox.ini, or noxfile.py';

export function commandFillsRole(
  source: string,
  name: string,
  role: Role,
  body?: string,
): boolean {
  const lower = name.toLowerCase();
  if (isPackageJsonSource(source)) {
    if (role !== 'typecheck') return name === role;
    return (
      PACKAGE_JSON_TYPECHECK_NAMES.has(lower) ||
      matchesAlias(lower, PACKAGE_JSON_TYPECHECK_PREFIXES, true) ||
      // A script named for another role (`lint: "tsc --noEmit"`) keeps
      // that role only, as before.
      (body !== undefined &&
        !(ALL_SCRIPTS as readonly string[]).includes(name) &&
        runsTypecheck(body))
    );
  }
  return matchesAlias(lower, ROLE_ALIASES[role], PREFIX_ROLES.has(role));
}

/** Python type checkers that count when they are the command a segment runs. */
const PYTHON_CHECKERS = new Set(['mypy', 'pyright', 'basedpyright']);

/**
 * The command a script segment runs, after environment assignments and
 * runner prefixes: `npx`, `bunx`, `pnpm exec`, `yarn`, `uv run`,
 * `poetry run`, `pipenv run`, `pdm run`, `hatch run`, and `python -m`. Flags
 * between a prefix and the command (`uv run --frozen mypy`) are skipped.
 */
function commandWords(words: string[]): string[] {
  let rest = words.filter((w) => w !== '');
  for (;;) {
    while (rest.length > 0 && /^[A-Za-z_][A-Za-z0-9_]*=/.test(rest[0])) {
      rest = rest.slice(1);
    }
    const [first, second] = rest;
    let drop = 0;
    if (first === 'npx' || first === 'bunx' || first === 'yarn') drop = 1;
    else if (first === 'pnpm' && second === 'exec') drop = 2;
    else if (
      ['uv', 'poetry', 'pipenv', 'pdm', 'hatch'].includes(first) &&
      second === 'run'
    ) {
      drop = 2;
    } else if (
      /^python(?:3(?:\.\d+)?)?$/.test(first ?? '') &&
      second === '-m'
    ) {
      drop = 2;
    }
    if (drop === 0) return rest;
    rest = rest.slice(drop);
    while (rest.length > 0 && rest[0].startsWith('-')) rest = rest.slice(1);
  }
}

/**
 * True when an npm script body runs a type checker without emitting files:
 * `tsc` or `vue-tsc` with `--noEmit` (and not `--emitDeclarationOnly`),
 * `svelte-check`, or a Python checker run as the command (`mypy`, `pyright`,
 * `basedpyright`, `pyre check`, also through `uv run`, `poetry run`,
 * `python -m`, or `npx`). Each `&&`, `||`, `;`, or `|` segment is checked on
 * its own, so `tsc --emitDeclarationOnly && tsc --noEmit` counts,
 * `tsc -p . && eslint --noEmit` does not, and `pip install mypy` does not.
 */
export function runsTypecheck(body: string): boolean {
  for (const segment of body.split(/&&|\|\||[;|]/)) {
    const words = segment.trim().split(/\s+/);
    const tool = (w: string) => w.split('/').pop() ?? w;
    if (words.some((w) => tool(w) === 'svelte-check')) return true;
    const command = commandWords(words);
    const name = command.length > 0 ? tool(command[0]) : '';
    if (PYTHON_CHECKERS.has(name)) return true;
    if (name === 'pyre' && command[1] === 'check') return true;
    const compiles = words.some(
      (w) => tool(w) === 'tsc' || tool(w) === 'vue-tsc',
    );
    if (!compiles) continue;
    const flags = words.map((w) => w.toLowerCase());
    if (
      flags.some((f) => f === '--noemit' || f.startsWith('--noemit=true')) &&
      !flags.some((f) => f.startsWith('--emitdeclarationonly'))
    ) {
      return true;
    }
  }
  return false;
}

function matchesAlias(
  lower: string,
  aliases: readonly string[],
  prefixed: boolean,
): boolean {
  return aliases.some(
    (alias) =>
      lower === alias ||
      (prefixed &&
        (lower.startsWith(`${alias}-`) ||
          lower.startsWith(`${alias}_`) ||
          lower.startsWith(`${alias}:`))),
  );
}

/** First source and command name that fills `role`, if any. */
export function findRoleCommand(
  sources: TaskSource[],
  role: Role,
): { source: string; name: string } | null {
  for (const { source, names, bodies } of sources) {
    const name = names.find((n) =>
      commandFillsRole(source, n, role, bodies?.[n]),
    );
    if (name !== undefined) return { source, name };
  }
  return null;
}

export async function checkWorkflow(
  repoPath: string,
  detected?: DetectedEcosystems,
): Promise<CategoryResult> {
  const ecosystems = detected ?? (await detectEcosystems(repoPath));
  const sources = await readTaskSources(
    repoPath,
    ecosystems.manifests.node ?? [],
  );
  const npmOnly = sources.every((s) => s.source === 'package.json');

  if (sources.length === 0) {
    const message =
      ecosystems.ids.length === 1 && ecosystems.ids[0] === 'node'
        ? 'No package.json scripts found'
        : `No task runner commands found (${TASK_RUNNER_LIST})`;
    return result(0, [{ status: 'fail', message }]);
  }

  const found = new Map<Role, { source: string; name: string }>();
  for (const role of ALL_SCRIPTS) {
    const hit = findRoleCommand(sources, role);
    if (hit) found.set(role, hit);
  }

  const findings: Finding[] = [];
  const present = ALL_SCRIPTS.filter((r) => found.has(r));
  if (npmOnly) {
    findings.push({
      status: 'pass',
      message: `Scripts present: ${
        present
          .map((r) => {
            const name = found.get(r)?.name;
            return name === r ? r : `${r} (${name})`;
          })
          .join(', ') || 'none'
      }`,
      files: present.map((r) => `package.json#scripts.${found.get(r)?.name}`),
    });
  } else {
    findings.push({
      status: 'pass',
      message: `Commands present: ${
        present.map((r) => `${r} (${found.get(r)?.source})`).join(', ') ||
        'none'
      }`,
      files: present.map((r) => {
        const hit = found.get(r);
        return hit && isPackageJsonSource(hit.source)
          ? `${hit.source}#scripts.${hit.name}`
          : `${hit?.source}#${hit?.name}`;
      }),
    });
  }

  // Go and Rust compile with type checking, so a build command covers it.
  const compiledOnly =
    ecosystems.ids.length > 0 && ecosystems.ids.every((id) => COMPILED.has(id));
  let typecheckViaBuild = false;
  if (!found.has('typecheck') && found.has('build') && compiledOnly) {
    typecheckViaBuild = true;
    findings.push({
      status: 'pass',
      message: `Type checking runs in the build command (${found.get('build')?.source})`,
    });
  }

  let score = 0;
  for (const role of ALL_SCRIPTS) {
    if (found.has(role) || (role === 'typecheck' && typecheckViaBuild)) {
      score += SCRIPT_POINTS[role];
    }
  }
  score = Math.min(MAX_SCORE, score);

  const noun = npmOnly ? 'script' : 'command';
  if (!found.has('test')) {
    findings.push({
      status: 'fail',
      message: `Missing test ${noun} — agents need a clear test command`,
    });
  }
  if (!found.has('typecheck') && !typecheckViaBuild) {
    findings.push({
      status: 'warn',
      message: `Missing typecheck ${noun} — recommend adding explicit typecheck`,
    });
  }
  for (const name of ['dev', 'build', 'lint'] as const) {
    if (!found.has(name)) {
      findings.push({ status: 'warn', message: `Missing ${noun}: ${name}` });
    }
  }

  return result(score, findings);
}

function result(score: number, findings: Finding[]): CategoryResult {
  return {
    id: 'workflow',
    label: 'Developer workflow clarity',
    score,
    maxScore: MAX_SCORE,
    findings,
  };
}
