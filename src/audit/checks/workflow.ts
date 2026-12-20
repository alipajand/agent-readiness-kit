import path from 'node:path';
import { detectEcosystems, type DetectedEcosystems } from '../ecosystems.js';
import {
  isPackageJsonSource,
  parseJsonc,
  readRoot,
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
  noEmitConfigs?: ReadonlySet<string>,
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
        runsTypecheck(body, (project) => {
          const rel = resolveProject(source, project);
          return rel !== null && (noEmitConfigs?.has(rel) ?? false);
        }))
    );
  }
  return matchesAlias(lower, ROLE_ALIASES[role], PREFIX_ROLES.has(role));
}

/** Python type checkers that count when they are the command a segment runs. */
const PYTHON_CHECKERS = new Set(['mypy', 'pyright', 'basedpyright']);

/** JavaScript type checkers that count when they are the command a segment runs. */
const TSC_CHECKERS = new Set(['tsc', 'vue-tsc']);

const ENV_ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;

/** The last path segment of a command word: `node_modules/.bin/tsc` is `tsc`. */
function tool(word: string): string {
  return word.slice(word.lastIndexOf('/') + 1);
}

/**
 * The commands of a script body, each as its words with shell quoting
 * removed: `tsc -p "tsconfig.check.json"` gives `tsc`, `-p`, and
 * `tsconfig.check.json`. Commands are split at `&&`, `||`, `;`, `|`, `&`,
 * parentheses, and line breaks outside quotes; `2>&1` and `&>` are
 * redirections, not separators. Single quotes keep everything as written; a
 * backslash escapes the next character outside quotes, and `"`, `\`, `$`, or
 * a backtick inside double quotes. An unclosed quote runs to the end of the
 * body, and a `#` that starts a word starts a comment that runs to the end of
 * the line. A heredoc body is not read for commands: after `<<WORD` or
 * `<<-WORD` (see `heredocDelimiter`), the rest of that line is read as usual,
 * then the lines after it are skipped up to a line that is exactly the
 * delimiter (after leading tabs for `<<-`), or to the end of the body (see
 * `skipHeredocBodies` for a delimiter that closes a command substitution).
 * Several heredocs on one line have their bodies one after another, in order.
 * A shell does run the `$(`…`)` and backtick substitutions of a body whose
 * delimiter is unquoted; they are skipped too, which can only withhold credit.
 * `<<<` is a here-string, whose word is read as usual, and `<<` inside
 * `((`…`))` arithmetic (`$((1<<2))`), `${`…`}` or `$[`…`]` is not a heredoc. One pass over the body; a heredoc
 * delimiter word is read twice.
 */
function scriptCommands(body: string): string[][] {
  const commands: string[][] = [];
  let words: string[] = [];
  let word = '';
  // A word can be empty (`""`), so whether one is open is kept separately.
  let open = false;
  let quote = '';
  // Open parentheses inside `((`…`))` arithmetic, where `<<` is a shift.
  let arithmetic = 0;
  // Open `${`…`}` and `$[`…`]` expansions, where `<<` is not a heredoc.
  let expansion = 0;
  // Heredocs whose bodies start after the current line.
  const heredocs: Heredoc[] = [];
  const endWord = () => {
    if (open) words.push(word);
    word = '';
    open = false;
  };
  const endCommand = () => {
    endWord();
    if (words.length > 0) commands.push(words);
    words = [];
  };
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (quote === "'") {
      if (ch === "'") quote = '';
      else word += ch;
    } else if (quote === '"') {
      if (ch === '"') quote = '';
      else if (ch === '\\' && '"\\$`'.includes(body[i + 1] ?? ' ')) {
        word += body[++i];
      } else word += ch;
    } else if (ch === "'" || ch === '"') {
      quote = ch;
      open = true;
    } else if (ch === '\\') {
      const next = body[i + 1];
      if (next === undefined) continue;
      i++;
      // A backslash before a line break joins the lines.
      if (next === '\n') continue;
      word += next;
      open = true;
    } else if (ch === ' ' || ch === '\t') {
      endWord();
    } else if (ch === '#' && !open) {
      // A `#` that starts a word starts a comment that runs to the line end.
      while (
        i + 1 < body.length &&
        body[i + 1] !== '\n' &&
        body[i + 1] !== '\r'
      ) {
        i++;
      }
    } else if (
      ch === '&' &&
      (body[i - 1] === '>' || body[i - 1] === '<' || body[i + 1] === '>')
    ) {
      word += ch;
      open = true;
    } else if (
      ch === '<' &&
      body[i + 1] === '<' &&
      arithmetic === 0 &&
      expansion === 0
    ) {
      // A run of `<` is one operator: `<<` starts a heredoc, `<<<` does not.
      let end = i + 2;
      while (body[end] === '<') end++;
      if (end === i + 2) {
        const heredoc = heredocDelimiter(body, end);
        if (heredoc) heredocs.push(heredoc);
      }
      word += body.slice(i, end);
      open = true;
      i = end - 1;
    } else if ('&|;()\n\r'.includes(ch)) {
      if (ch === '(') {
        if (arithmetic > 0) arithmetic++;
        else if (body[i + 1] === '(') {
          arithmetic = 2;
          i++;
        }
      } else if (ch === ')' && arithmetic > 0) {
        arithmetic--;
      }
      endCommand();
      if (ch === '\n' && heredocs.length > 0) {
        i = skipHeredocBodies(body, i + 1, heredocs);
        heredocs.length = 0;
      }
    } else {
      if (ch === '$' && (body[i + 1] === '{' || body[i + 1] === '[')) {
        expansion++;
        word += ch + body[++i];
      } else if ((ch === '}' || ch === ']') && expansion > 0) {
        expansion--;
        word += ch;
      } else word += ch;
      open = true;
    }
  }
  endCommand();
  return commands;
}

/** A heredoc's delimiter, and whether `<<-` lets its lines start with tabs. */
type Heredoc = { delimiter: string; tabs: boolean };

/**
 * The heredoc that a `<<` ending just before `start` opens: an optional `-`
 * (`<<-`), blanks, then the delimiter word with quotes and backslashes
 * removed (`<<'EOF'`, `<<"EOF"`, `<<\EOF`, and `<<E"O"F` all end at `EOF`).
 * The word ends at a blank, line break, or `;&|()<>` outside quotes; a quoted
 * empty word (`<<''`) is a delimiter. Null when there is no word.
 */
function heredocDelimiter(body: string, start: number): Heredoc | null {
  let i = start;
  const tabs = body[i] === '-';
  if (tabs) i++;
  while (body[i] === ' ' || body[i] === '\t') i++;
  let delimiter = '';
  let found = false;
  for (; i < body.length; i++) {
    const ch = body[i];
    if (ch === "'") {
      const close = body.indexOf("'", i + 1);
      const end = close < 0 ? body.length : close;
      delimiter += body.slice(i + 1, end);
      i = end;
    } else if (ch === '"') {
      for (i++; i < body.length && body[i] !== '"'; i++) {
        if (body[i] === '\\' && '"\\$`'.includes(body[i + 1] ?? ' ')) i++;
        delimiter += body[i];
      }
    } else if (ch === '\\') {
      if (i + 1 < body.length) delimiter += body[++i];
    } else if (' \t\n;&|()<>'.includes(ch)) {
      break;
    } else {
      delimiter += ch;
    }
    found = true;
  }
  return found ? { delimiter, tabs } : null;
}

/**
 * Skips the bodies of `heredocs`, one after another, starting at the line
 * that begins at `start`. Each body ends after a line that is exactly its
 * delimiter (after leading tabs for `<<-`); an unterminated body runs to the
 * end. The last body can also end at its delimiter followed by `)` or a
 * backtick, which closes a command substitution around the heredoc
 * (`x=$(cat <<EOF … EOF)`); reading then resumes at that character. Returns
 * the index just before where reading resumes: the line break that ends the
 * last delimiter line, the delimiter's last character, or the body length.
 * Each line is looked at once.
 */
function skipHeredocBodies(
  body: string,
  start: number,
  heredocs: readonly Heredoc[],
): number {
  let line = start;
  for (const [index, { delimiter, tabs }] of heredocs.entries()) {
    const last = index === heredocs.length - 1;
    for (;;) {
      if (line > body.length) return body.length;
      const found = body.indexOf('\n', line);
      const end = found < 0 ? body.length : found;
      let text = line;
      if (tabs) while (text < end && body[text] === '\t') text++;
      line = end + 1;
      if (!body.startsWith(delimiter, text)) continue;
      const after = text + delimiter.length;
      if (after === end) break;
      if (last && (body[after] === ')' || body[after] === '`')) {
        return after - 1;
      }
    }
  }
  return Math.min(line - 1, body.length);
}

/** Options that take a value, so the value is not read as a command or script. */
const VALUE_OPTIONS: Record<string, ReadonlySet<string>> = {
  env: new Set(['-u', '--unset', '-C', '--chdir']),
  dotenv: new Set(['-e', '-v', '-p']),
  nice: new Set(['-n']),
  exec: new Set(['-a']),
  // npx, bunx, pnpm dlx, npm exec, yarn dlx, and bun x: the package to
  // install first, npm's command string, and npm's workspace.
  run: new Set(['-p', '--package', '-c', '--call', '-w', '--workspace']),
  node: new Set(['-r', '--require', '--import', '--loader']),
  npm: new Set([
    '-w',
    '--workspace',
    '--prefix',
    '--script-shell',
    '--loglevel',
    '--userconfig',
    '--cache',
    '--registry',
  ]),
  pnpm: new Set([
    '-F',
    '--filter',
    '--filter-prod',
    '-C',
    '--dir',
    '--workspace-concurrency',
    '--reporter',
    '--resume-from',
    '--loglevel',
    '--test-pattern',
    '--changed-files-ignore-pattern',
  ]),
  yarn: new Set(['--cwd', '--from', '--include', '--exclude', '-j', '--jobs']),
  bun: new Set(['-F', '--filter', '--cwd', '--shell']),
};

const NO_OPTIONS: ReadonlySet<string> = new Set();

/** Index of the first word at or after `i` that is not an option or its value. */
function skipOptions(
  words: readonly string[],
  i: number,
  withValue: ReadonlySet<string> = NO_OPTIONS,
): number {
  while (i < words.length && words[i].startsWith('-')) {
    i += withValue.has(words[i]) ? 2 : 1;
  }
  return i;
}

/**
 * Index just past a redirection at `words[i]` (`2>/dev/null`, `>`, `&>`
 * followed by its file), or `i` when the word is not one.
 */
function skipRedirection(words: readonly string[], i: number): number {
  const word = words[i];
  if (word === undefined) return i;
  let k = 0;
  while (k < word.length && word[k] >= '0' && word[k] <= '9') k++;
  const starts =
    word[k] === '>' ||
    word[k] === '<' ||
    (word[k] === '&' && word[k + 1] === '>');
  if (!starts) return i;
  while (k < word.length && '<>&|'.includes(word[k])) k++;
  // `>` alone takes the next word as its file; `2>/dev/null` does not.
  return k === word.length ? i + 2 : i + 1;
}

/** Shell keywords that run the command after them. */
const SHELL_KEYWORDS = new Set([
  '!',
  '{',
  'if',
  'then',
  'else',
  'elif',
  'while',
  'until',
  'do',
]);

/**
 * Index of the command word at or after `i`, past environment assignments,
 * leading redirections, shell keywords (`if`, `then`, `!`, `{`), and
 * wrappers that run the rest of the words as given: `env`, `cross-env`,
 * `dotenv [--]`, `time`, `nice`, `exec`, and `command`. `command -v`, which
 * only prints where a program is, runs nothing, so it gives the end of the
 * words.
 */
function afterPrefixes(words: readonly string[], i: number): number {
  for (;;) {
    const start = i;
    while (i < words.length && ENV_ASSIGNMENT.test(words[i])) i++;
    i = skipRedirection(words, i);
    const word = words[i];
    if (word === undefined) return i;
    if (SHELL_KEYWORDS.has(word) || word === 'time') {
      i = skipOptions(words, i + 1);
    } else if (word === 'env' || word === 'dotenv' || word === 'nice') {
      i = skipOptions(words, i + 1, VALUE_OPTIONS[word]);
    } else if (word === 'exec') {
      i = skipOptions(words, i + 1, VALUE_OPTIONS.exec);
    } else if (word === 'command') {
      if (words[i + 1] === '-v' || words[i + 1] === '-V') return words.length;
      i = skipOptions(words, i + 1);
    } else if (word === 'cross-env' || word === 'cross-env-shell') {
      i++;
    }
    if (i === start) return i;
  }
}

const PYTHON_RUNNERS = new Set(['uv', 'poetry', 'pipenv', 'pdm', 'hatch']);
const PYTHON = /^python(?:3(?:\.\d+)?)?$/;

/**
 * Index of the program that the wrapper at `words[i]` runs, or -1 when the
 * word is not a wrapper: `npx`, `bunx`, `pnpx`, `npm exec` (also after npm's
 * own options, `npm --prefix web exec`), `pnpm exec`, `pnpm dlx`,
 * `pnpm <bin>`, `yarn <bin>`, `yarn run`, `yarn exec`, `yarn dlx` (also
 * after `yarn workspace <name>` or `yarn workspaces foreach`), `bun <bin>`,
 * `bun run`, `bun x`, `node <file>`, `uv run`, `poetry run`, `pipenv run`,
 * `pdm run`, `hatch run`, and `python -m`. Options are skipped. The result
 * is always past `i`.
 */
function wrappedProgram(words: readonly string[], i: number): number {
  const first = words[i];
  const second = words[i + 1];
  if (first === 'npx' || first === 'bunx' || first === 'pnpx') {
    return skipOptions(words, i + 1, VALUE_OPTIONS.run);
  }
  if (first === 'npm') {
    const j = skipOptions(words, i + 1, VALUE_OPTIONS.npm);
    return words[j] === 'exec' || words[j] === 'x'
      ? skipOptions(words, j + 1, VALUE_OPTIONS.run)
      : -1;
  }
  if (first === 'pnpm') {
    const j = skipOptions(words, i + 1, VALUE_OPTIONS.pnpm);
    return words[j] === 'exec' || words[j] === 'dlx'
      ? skipOptions(words, j + 1, VALUE_OPTIONS.run)
      : j;
  }
  if (first === 'yarn') {
    let j = skipOptions(words, i + 1, VALUE_OPTIONS.yarn);
    for (;;) {
      const word = words[j];
      if (word === 'workspace') {
        j = skipOptions(words, j + 2, VALUE_OPTIONS.yarn);
      } else if (word === 'workspaces' || word === 'foreach') {
        j = skipOptions(words, j + 1, VALUE_OPTIONS.yarn);
      } else if (word === 'run' || word === 'exec' || word === 'dlx') {
        return skipOptions(words, j + 1, VALUE_OPTIONS.run);
      } else {
        return j;
      }
    }
  }
  if (first === 'bun') {
    const j = skipOptions(words, i + 1, VALUE_OPTIONS.bun);
    if (words[j] === 'x') return skipOptions(words, j + 1, VALUE_OPTIONS.run);
    if (words[j] === 'run') return skipOptions(words, j + 1, VALUE_OPTIONS.bun);
    return j;
  }
  if (first === 'node') return skipOptions(words, i + 1, VALUE_OPTIONS.node);
  if (
    (PYTHON_RUNNERS.has(first) && second === 'run') ||
    (PYTHON.test(first ?? '') && second === '-m')
  ) {
    return skipOptions(words, i + 2);
  }
  return -1;
}

/**
 * Where each program of a script segment starts: the first after prefixes
 * (see `afterPrefixes`), then each program a wrapper runs (see
 * `wrappedProgram`). The last one is the command the segment runs, so
 * `npx tsc --noEmit` ends at `tsc`. Each word is passed over once.
 */
function programStarts(words: readonly string[]): number[] {
  const starts: number[] = [];
  let i = 0;
  for (;;) {
    i = afterPrefixes(words, i);
    starts.push(i);
    const next = wrappedProgram(words, i);
    if (next < 0) return starts;
    i = next;
  }
}

/** The command a script segment runs and its arguments. */
function commandWords(words: readonly string[]): string[] {
  const starts = programStarts(words);
  return words.slice(starts[starts.length - 1]);
}

/**
 * True when an npm script body runs a type checker without emitting files:
 * `tsc` or `vue-tsc` with `--noEmit` (and not `--emitDeclarationOnly`),
 * `svelte-check`, or a Python checker (`mypy`, `pyright`, `basedpyright`,
 * `pyre check`), each as the command a segment runs, directly or through a
 * wrapper that runs it (see `programStarts`). Each `&&`, `||`, `;`, or `|`
 * segment is checked on its own, so `tsc --emitDeclarationOnly && tsc
 * --noEmit` counts, `tsc -p . && eslint --noEmit` does not, and neither do
 * `pip install mypy` or `echo tsc --noEmit`.
 */
export function runsTypecheck(
  body: string,
  isNoEmitProject?: (project: string) => boolean,
): boolean {
  for (const words of scriptCommands(body)) {
    const starts = programStarts(words);
    if (runsTypecheckScript(words, starts)) return true;
    const command = words.slice(starts[starts.length - 1]);
    const name = command.length > 0 ? tool(command[0]) : '';
    if (name === 'svelte-check' || PYTHON_CHECKERS.has(name)) return true;
    if (name === 'pyre' && command[1] === 'check') return true;
    if (!TSC_CHECKERS.has(name)) continue;
    const args = command.slice(1);
    const flags = args.map((w) => w.toLowerCase());
    if (flags.some((f) => f.startsWith('--emitdeclarationonly'))) continue;
    if (flags.some((f) => f === '--noemit' || f.startsWith('--noemit=true'))) {
      return true;
    }
    // `tsc`, `tsc -b`, or `tsc -p tsconfig.check.json` emit nothing when that
    // tsconfig sets `compilerOptions.noEmit`, as Next.js's default does.
    if (isNoEmitProject?.(tscProject(args))) return true;
  }
  return false;
}

/** The tsconfig of each `tsc` or `vue-tsc` command in a script body. */
function tscProjects(body: string): string[] {
  const projects: string[] = [];
  for (const words of scriptCommands(body)) {
    const command = commandWords(words);
    if (command.length > 0 && TSC_CHECKERS.has(tool(command[0]))) {
      projects.push(tscProject(command.slice(1)));
    }
  }
  return projects;
}

const TYPECHECK_TASK = /^type-?check(?::[A-Za-z0-9_:.-]+)?$/;

/** Package managers whose script name is the first argument after their options. */
const PACKAGE_MANAGERS = new Set(['npm', 'pnpm', 'yarn', 'bun']);

/** Task runners whose arguments before `--` are all task names. */
const TASK_RUNNERS = new Set(['turbo', 'nx', 'lerna']);

/**
 * The script a package manager command runs: the first argument after `run`
 * (or `run-script`), or for pnpm, yarn, and bun the first argument that is
 * not one of their own commands (`pnpm -r typecheck`). Options and their
 * values are skipped (`pnpm --filter web typecheck`), as are yarn's
 * `workspace <name>`, `workspaces`, and `foreach`, and pnpm's `recursive`.
 * A `--` before the script name only ends the options
 * (`npm run -- typecheck`). Arguments after the script name are passed to
 * the script, so `npm run build -- typecheck` runs `build`. The scan stops
 * at the first word that is not an option or one of those commands, which is
 * where `wrappedProgram` stops too, so later program starts do not read the
 * same words again.
 */
function selectedScript(
  manager: string,
  words: readonly string[],
  start: number,
): string | null {
  const withValue = VALUE_OPTIONS[manager] ?? NO_OPTIONS;
  let afterRun = false;
  let optionsEnded = false;
  for (let i = start; i < words.length; i++) {
    const word = words[i];
    if (!optionsEnded && word === '--') {
      optionsEnded = true;
      continue;
    }
    if (!optionsEnded && word.startsWith('-')) {
      if (withValue.has(word)) i++;
      continue;
    }
    if (afterRun) return word;
    if (word === 'run' || word === 'run-script') {
      afterRun = true;
    } else if (manager === 'npm') {
      return null;
    } else if (manager === 'yarn' && word === 'workspace') {
      i++;
    } else if (
      !(manager === 'yarn' && (word === 'workspaces' || word === 'foreach')) &&
      !(manager === 'pnpm' && word === 'recursive')
    ) {
      return word;
    }
  }
  return null;
}

/**
 * True when a segment runs a script or task named `typecheck` or
 * `type-check` (`turbo run typecheck`, `pnpm -r typecheck`,
 * `npm run typecheck`, `yarn typecheck`, `nx run-many -t typecheck`), also
 * through a wrapper (`npx turbo run typecheck`,
 * `npm exec -- npm run -w web typecheck`). Only the script a package manager
 * selects counts, not arguments passed on to it.
 */
function runsTypecheckScript(
  words: readonly string[],
  starts: readonly number[],
): boolean {
  for (const at of starts) {
    const manager = words[at];
    if (!PACKAGE_MANAGERS.has(manager)) continue;
    const script = selectedScript(manager, words, at + 1);
    if (script !== null && TYPECHECK_TASK.test(script)) return true;
  }
  const command = words.slice(starts[starts.length - 1]);
  if (command.length === 0 || !TASK_RUNNERS.has(tool(command[0]))) {
    return false;
  }
  for (let i = 1; i < command.length && command[i] !== '--'; i++) {
    if (TYPECHECK_TASK.test(command[i])) return true;
  }
  return false;
}

/**
 * The tsconfig a `tsc` invocation uses: the `-p`/`--project` value, the
 * `-b`/`--build` target, or `tsconfig.json`. A directory means its
 * `tsconfig.json`.
 */
function tscProject(args: string[]): string {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    const eq = /^(?:-p|--project)=(.+)$/.exec(arg);
    if (eq) return eq[1];
    if (arg === '-p' || arg === '--project')
      return args[i + 1] ?? 'tsconfig.json';
    if (arg === '-b' || arg === '--build') {
      const next = args[i + 1];
      return next && !next.startsWith('-') ? next : 'tsconfig.json';
    }
  }
  return 'tsconfig.json';
}

/** Repository-relative tsconfig path for a project argument of a script. */
function resolveProject(source: string, project: string): string | null {
  const base = path.posix.dirname(source);
  const target = project.endsWith('.json')
    ? project
    : path.posix.join(project, 'tsconfig.json');
  const rel = path.posix.normalize(path.posix.join(base, target));
  if (rel.startsWith('..') || path.posix.isAbsolute(rel)) return null;
  return rel;
}

/**
 * tsconfig files named by `tsc` in package.json scripts that set
 * `compilerOptions.noEmit: true`. Read as JSONC; a file that does not parse
 * is ignored. `extends` is not followed.
 */
async function noEmitProjects(
  repoPath: string,
  sources: TaskSource[],
): Promise<Set<string>> {
  const wanted = new Set<string>();
  for (const { source, bodies } of sources) {
    if (!bodies) continue;
    for (const body of Object.values(bodies)) {
      for (const project of tscProjects(body)) {
        const rel = resolveProject(source, project);
        if (rel) wanted.add(rel);
      }
    }
  }
  const noEmit = new Set<string>();
  for (const rel of [...wanted].slice(0, MAX_TSCONFIGS_READ)) {
    const config = parseJsonc<{ compilerOptions?: { noEmit?: unknown } }>(
      await readRoot(repoPath, rel),
    );
    if (config?.compilerOptions?.noEmit === true) noEmit.add(rel);
  }
  return noEmit;
}

/** Bounds the tsconfig files read for one audit. */
const MAX_TSCONFIGS_READ = 20;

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
  noEmitConfigs?: ReadonlySet<string>,
): { source: string; name: string } | null {
  for (const { source, names, bodies } of sources) {
    const name = names.find((n) =>
      commandFillsRole(source, n, role, bodies?.[n], noEmitConfigs),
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

  const noEmitConfigs = await noEmitProjects(repoPath, sources);
  const found = new Map<Role, { source: string; name: string }>();
  for (const role of ALL_SCRIPTS) {
    const hit = findRoleCommand(sources, role, noEmitConfigs);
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
