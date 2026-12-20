import path from 'node:path';
import { fileExists } from '../../fs/fileExists.js';
import { findFiles, relativeToRepo } from '../../fs/findFiles.js';
import {
  detectEcosystems,
  findInRepo,
  scoreEcosystemSignal,
  ECOSYSTEM_IDS,
  type DetectedEcosystems,
  type EcosystemId,
  type SignalEvaluation,
  type SignalOutcome,
} from '../ecosystems.js';
import {
  hasTomlTable,
  iniSections,
  readAutomationText,
  readRoot,
  repoFileExists,
  tomlTables,
} from '../projectFiles.js';
import { readTextFile } from '../../fs/readTextFile.js';
import type { CategoryResult, Finding } from '../../types.js';

const MAX_SCORE = 10;
const LINTER_POINTS = 3;
const FORMATTER_POINTS = 3;

const ESLINT_FILES = [
  '.eslintrc',
  '.eslintrc.js',
  '.eslintrc.cjs',
  '.eslintrc.mjs',
  '.eslintrc.json',
  '.eslintrc.yml',
  '.eslintrc.yaml',
  'eslint.config.js',
  'eslint.config.mjs',
  'eslint.config.cjs',
  'eslint.config.ts',
];

const PRETTIER_FILES = [
  '.prettierrc',
  '.prettierrc.js',
  '.prettierrc.cjs',
  '.prettierrc.mjs',
  '.prettierrc.json',
  '.prettierrc.yml',
  '.prettierrc.yaml',
  '.prettierrc.toml',
  'prettier.config.js',
  'prettier.config.cjs',
  'prettier.config.mjs',
  'prettier.config.ts',
];

const LINTER_MISSING: Record<EcosystemId, string> = {
  node: 'No ESLint config detected',
  python: 'No Python linter config detected (ruff, flake8, or pylint)',
  go: 'No Go linter detected (.golangci.yml, or go vet / staticcheck in a task or CI)',
  rust: 'No Rust linter detected (clippy config, [lints.clippy], or cargo clippy in a task or CI)',
};

const FORMATTER_MISSING: Record<EcosystemId, string> = {
  node: 'No Prettier config detected',
  python: 'No Python formatter detected (ruff format or black)',
  go: 'No Go formatter step detected (gofmt, gofumpt, or goimports in a task, hook, or CI)',
  rust: 'No Rust formatter detected (rustfmt.toml, or cargo fmt in a task, hook, or CI)',
};

export async function checkCodeStyle(
  repoPath: string,
  detected?: DetectedEcosystems,
): Promise<CategoryResult> {
  const findings: Finding[] = [];
  let score = 0;

  const ecosystems = detected ?? (await detectEcosystems(repoPath));
  const automation = await readAutomationText(repoPath);
  const pyDirs = await pythonConfigDirs(repoPath, ecosystems);

  const linters = await scoreEcosystemSignal(
    ecosystems,
    LINTER_POINTS,
    (id) => evaluateLinter(repoPath, id, automation, pyDirs),
    () =>
      anyEcosystem((id) => evaluateLinter(repoPath, id, automation, pyDirs)),
  );
  score += linters.points;
  pushResults(findings, linters.results, 'linter');

  const formatters = await scoreEcosystemSignal(
    ecosystems,
    FORMATTER_POINTS,
    (id) => evaluateFormatter(repoPath, id, automation, pyDirs),
    () =>
      anyEcosystem((id) => evaluateFormatter(repoPath, id, automation, pyDirs)),
  );
  score += formatters.points;
  pushResults(findings, formatters.results, 'formatter');

  // .editorconfig
  if (await fileExists(path.join(repoPath, '.editorconfig'))) {
    score += 2;
    findings.push({
      status: 'pass',
      message: '.editorconfig found',
      files: ['.editorconfig'],
    });
  } else {
    findings.push({ status: 'warn', message: 'No .editorconfig found' });
  }

  // .prettierignore or .eslintignore
  const ignoreFiles = ['.prettierignore', '.eslintignore'];
  for (const rel of ignoreFiles) {
    if (await fileExists(path.join(repoPath, rel))) {
      score += 1;
      findings.push({
        status: 'pass',
        message: `Ignore file: ${rel}`,
        files: [rel],
      });
    }
  }

  // Biome / oxc — alternative all-in-one linters
  const biomeFiles = await findFiles(repoPath, ['biome.json', 'biome.jsonc']);
  if (biomeFiles.length > 0) {
    score += 3;
    findings.push({
      status: 'pass',
      message: 'Biome config found (lint + format)',
      files: biomeFiles.map((f) => relativeToRepo(repoPath, f)).slice(0, 3),
    });
  }

  score = Math.min(MAX_SCORE, score);

  if (score === 0) {
    const nodeOrUnknown =
      ecosystems.ids.length === 0 ||
      (ecosystems.ids.length === 1 && ecosystems.ids[0] === 'node');
    findings.push({
      status: 'fail',
      message: nodeOrUnknown
        ? 'No code style tooling detected (ESLint / Prettier / Biome / .editorconfig)'
        : 'No code style tooling detected (linter, formatter, or .editorconfig)',
    });
  }

  return {
    id: 'code-style',
    label: 'Code style tooling',
    score,
    maxScore: MAX_SCORE,
    findings,
  };
}

/** A directory that can hold Python tool config, with its pyproject.toml. */
type PyDir = {
  dir: string;
  pyproject: { rel: string; tables: Map<string, string[]> } | null;
};

/**
 * The repository root, then the directory of each Python manifest that
 * detection found (such as `apps/worker/pyproject.toml`), so tool config in a
 * nested Python project counts.
 */
async function pythonConfigDirs(
  repoPath: string,
  ecosystems: DetectedEcosystems,
): Promise<PyDir[]> {
  const dirs = ['.'];
  for (const manifest of ecosystems.manifests.python ?? []) {
    const dir = path.posix.dirname(manifest);
    if (!dirs.includes(dir)) dirs.push(dir);
  }
  const result: PyDir[] = [];
  for (const dir of dirs) {
    const rel = inDir(dir, 'pyproject.toml');
    const content = await readRoot(repoPath, rel);
    result.push({
      dir,
      pyproject: content === null ? null : { rel, tables: tomlTables(content) },
    });
  }
  return result;
}

function inDir(dir: string, name: string): string {
  return dir === '.' ? name : `${dir}/${name}`;
}

/** Root config first (as before), then configs in nested packages. */
async function findConfig(
  repoPath: string,
  names: string[],
): Promise<string | null> {
  for (const rel of names) {
    if (await repoFileExists(repoPath, rel)) return rel;
  }
  const nested = await findInRepo(
    repoPath,
    names.map((n) => `**/${n}`),
  );
  return nested[0] ?? null;
}

async function evaluateLinter(
  repoPath: string,
  id: EcosystemId,
  automation: string,
  pyDirs: PyDir[],
): Promise<SignalEvaluation> {
  const pass = (message: string, file?: string): SignalEvaluation => ({
    satisfied: true,
    passMessage: message,
    ...(file ? { files: [file] } : {}),
  });
  const missing = { satisfied: false, missingMessage: LINTER_MISSING[id] };

  if (id === 'node') {
    const eslint = await findConfig(repoPath, ESLINT_FILES);
    return eslint ? pass(`ESLint config found: ${eslint}`, eslint) : missing;
  }
  if (id === 'python') {
    const file = await findConfig(repoPath, [
      'ruff.toml',
      '.ruff.toml',
      '.flake8',
      '.pylintrc',
      'pylintrc',
    ]);
    if (file) return pass(`Python linter config found: ${file}`, file);
    for (const { pyproject } of pyDirs) {
      if (!pyproject) continue;
      for (const table of ['tool.ruff', 'tool.pylint', 'tool.flake8']) {
        if (hasTomlTable(pyproject.tables, table)) {
          return pass(
            `Python linter config found: ${pyproject.rel} [${table}]`,
            pyproject.rel,
          );
        }
      }
    }
    for (const rel of ['setup.cfg', 'tox.ini']) {
      const content = await readRoot(repoPath, rel);
      if (content && iniSections(content).includes('flake8')) {
        return pass(`Python linter config found: ${rel} [flake8]`, rel);
      }
    }
    if (/\bruff check\b|\bflake8\b|\bpylint\b/.test(automation)) {
      return pass('Python linter runs in a task, hook, or CI');
    }
    // The `ruff` or `ruff-check` hook from astral-sh/ruff-pre-commit (not
    // `ruff-format`, the formatter). Only pre-commit config counts: a workflow
    // step can also have `id: ruff`.
    for (const rel of ['.pre-commit-config.yaml', '.pre-commit-config.yml']) {
      const content = await readRoot(repoPath, rel);
      if (content && declaresRuffHook(content)) {
        return pass('Python linter runs in a task, hook, or CI');
      }
    }
    return missing;
  }
  if (id === 'go') {
    const file = await findConfig(repoPath, [
      '.golangci.yml',
      '.golangci.yaml',
      '.golangci.toml',
      '.golangci.json',
    ]);
    if (file) return pass(`golangci-lint config found: ${file}`, file);
    if (/\bgolangci-lint\b|\bgo vet\b|\bstaticcheck\b/.test(automation)) {
      return pass('Go linter runs in a task, hook, or CI');
    }
    return missing;
  }
  const clippy = await findConfig(repoPath, ['clippy.toml', '.clippy.toml']);
  if (clippy) return pass(`Clippy config found: ${clippy}`, clippy);
  const cargo = await readRoot(repoPath, 'Cargo.toml');
  if (
    cargo &&
    (hasTomlTable(tomlTables(cargo), 'lints.clippy') ||
      hasTomlTable(tomlTables(cargo), 'workspace.lints.clippy'))
  ) {
    return pass('Clippy lints configured in Cargo.toml', 'Cargo.toml');
  }
  if (/\bcargo clippy\b|\bclippy\b/.test(automation)) {
    return pass('Clippy runs in a task, hook, or CI');
  }
  return missing;
}

async function evaluateFormatter(
  repoPath: string,
  id: EcosystemId,
  automation: string,
  pyDirs: PyDir[],
): Promise<SignalEvaluation> {
  const pass = (message: string, file?: string): SignalEvaluation => ({
    satisfied: true,
    passMessage: message,
    ...(file ? { files: [file] } : {}),
  });
  const missing = { satisfied: false, missingMessage: FORMATTER_MISSING[id] };

  if (id === 'node') {
    const prettier = await findConfig(repoPath, PRETTIER_FILES);
    return prettier
      ? pass(`Prettier config found: ${prettier}`, prettier)
      : missing;
  }
  if (id === 'python') {
    // Ruff config (`[tool.ruff]`, ruff.toml) also configures `ruff format`.
    for (const { dir, pyproject } of pyDirs) {
      if (pyproject) {
        for (const table of ['tool.black', 'tool.ruff.format', 'tool.ruff']) {
          if (hasTomlTable(pyproject.tables, table)) {
            return pass(
              `Python formatter config found: ${pyproject.rel} [${table}]`,
              pyproject.rel,
            );
          }
        }
      }
      for (const name of ['ruff.toml', '.ruff.toml']) {
        const rel = inDir(dir, name);
        const content = await readRoot(repoPath, rel);
        if (content === null) continue;
        return hasTomlTable(tomlTables(content), 'format')
          ? pass(`Python formatter config found: ${rel} [format]`, rel)
          : pass(`Python formatter config found: ${rel}`, rel);
      }
    }
    if (
      /\bruff format\b|\bruff-format\b|psf\/black|(?:^|[\s"'])black(?:\s|$)/m.test(
        automation,
      )
    ) {
      return pass('Python formatter runs in a task, hook, or CI');
    }
    return missing;
  }
  if (id === 'go') {
    if (/\bgofmt\b|\bgo fmt\b|\bgofumpt\b|\bgoimports\b/.test(automation)) {
      return pass('Go formatter runs in a task, hook, or CI');
    }
    const golangci = await findConfig(repoPath, [
      '.golangci.yml',
      '.golangci.yaml',
      '.golangci.toml',
    ]);
    // findConfig found it through findFiles, so it is inside the repository.
    const content = golangci
      ? await readTextFile(path.join(repoPath, golangci))
      : null;
    if (content && /\b(gofmt|gofumpt|goimports)\b/.test(content)) {
      return pass(`Go formatter enabled in ${golangci}`, golangci ?? undefined);
    }
    return missing;
  }
  const rustfmt = await findConfig(repoPath, ['rustfmt.toml', '.rustfmt.toml']);
  if (rustfmt) return pass(`rustfmt config found: ${rustfmt}`, rustfmt);
  if (/\bcargo fmt\b|\brustfmt\b/.test(automation)) {
    return pass('rustfmt runs in a task, hook, or CI');
  }
  return missing;
}

/** Fallback when no ecosystem is detected: any supported ecosystem's tool. */
async function anyEcosystem(
  evaluate: (id: EcosystemId) => Promise<SignalEvaluation>,
): Promise<SignalEvaluation> {
  let first: SignalEvaluation | null = null;
  for (const id of ECOSYSTEM_IDS) {
    const evaluation = await evaluate(id);
    if (evaluation.satisfied) return evaluation;
    first ??= evaluation;
  }
  // Unknown stacks report the Node.js wording, as before.
  return first ?? { satisfied: false };
}

function pushResults(
  findings: Finding[],
  results: SignalOutcome['results'],
  kind: 'linter' | 'formatter',
): void {
  for (const { evaluation } of results) {
    findings.push(
      evaluation.satisfied
        ? {
            status: 'pass',
            message: evaluation.passMessage ?? `${kind} configured`,
            ...(evaluation.files ? { files: evaluation.files } : {}),
          }
        : {
            status: 'warn',
            message: evaluation.missingMessage ?? `No ${kind} detected`,
          },
    );
  }
}

const isSpace = (char: string | undefined): boolean =>
  char !== undefined && /\s/.test(char);
const isLineTerminator = (char: string | undefined): boolean =>
  char !== undefined && /[\n\r\u2028\u2029]/.test(char);

/**
 * Whether a pre-commit config has an `id: ruff` or `id: ruff-check` hook, as
 * `/^\s*-?\s*id:\s*["']?ruff(?:-check)?["']?\s*(?:#.*)?$/m` tests it, in
 * linear time. In multiline mode the expression starts at every line and its
 * `\s*` runs cross lines, so a file of blank lines took seconds per kilobyte.
 * Here each `id:` is checked once: the text before it back to a line start
 * must be white space with at most one `-`, and the text after it a quoted or
 * bare `ruff` or `ruff-check`, then white space up to a comment, a line end,
 * or the end of the file.
 */
export function declaresRuffHook(content: string): boolean {
  for (
    let at = content.indexOf('id:');
    at !== -1;
    at = content.indexOf('id:', at + 1)
  ) {
    if (startsLine(content, at) && endsAsRuff(content, at + 3)) return true;
  }
  return false;
}

// Whether `\s*-?\s*` can reach `at` from a line start.
function startsLine(content: string, at: number): boolean {
  const lineStartIn = (from: number, to: number): boolean => {
    for (let p = from; p <= to; p++) {
      if (p === 0 || isLineTerminator(content[p - 1])) return true;
    }
    return false;
  };
  let start = at;
  while (isSpace(content[start - 1])) start--;
  if (lineStartIn(start, at)) return true;
  if (content[start - 1] !== '-') return false;
  let before = start - 1;
  while (isSpace(content[before - 1])) before--;
  return lineStartIn(before, start - 1);
}

// Whether `\s*["']?ruff(?:-check)?["']?\s*(?:#.*)?$` matches at `from`.
function endsAsRuff(content: string, from: number): boolean {
  let i = from;
  while (isSpace(content[i])) i++;
  if (content[i] === '"' || content[i] === "'") i++;
  if (!content.startsWith('ruff', i)) return false;
  i += 4;
  if (content.startsWith('-check', i)) i += 6;
  if (content[i] === '"' || content[i] === "'") i++;
  for (; isSpace(content[i]); i++) {
    if (isLineTerminator(content[i])) return true;
  }
  return i === content.length || content[i] === '#';
}
