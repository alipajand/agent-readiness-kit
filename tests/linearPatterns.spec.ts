import { describe, it, expect } from 'vitest';
import { declaresRuffHook } from '../src/audit/checks/codeStyle.js';
import { runsTypecheck } from '../src/audit/checks/workflow.js';
import {
  noxSessions,
  parseJsonc,
  withoutComment,
  withoutStrings,
} from '../src/audit/projectFiles.js';

// Each function is compared with the expression it replaced, kept only here:
// those expressions take quadratic or cubic time on hostile input.
const OLD = {
  ruffHook: /^\s*-?\s*id:\s*["']?ruff(?:-check)?["']?\s*(?:#.*)?$/m,
  strings: /"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g,
  comment: /#.*$/,
};

// mulberry32: a small seeded generator, so a failure can be replayed.
function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const CASES = 20_000;
const SPACES = [' ', '\t', '\n', '\r', '\u2028', '\u00a0'];

function strings(
  seed: number,
  pieces: readonly string[],
  maxPieces = 16,
): string[] {
  const next = random(seed);
  return Array.from({ length: CASES }, () => {
    let text = '';
    const length = Math.floor(next() * maxPieces);
    for (let i = 0; i < length; i++)
      text += pieces[Math.floor(next() * pieces.length)];
    return text;
  });
}

describe('linear rewrites match the expressions they replace', () => {
  it(`declaresRuffHook on ${CASES} pre-commit configs`, () => {
    const pieces = [
      'id:',
      'id',
      ':',
      '-',
      '- ',
      'ruff',
      'ruff-check',
      '-check',
      'ruff-format',
      '"',
      "'",
      '#',
      '# x',
      'x',
      'repo:',
      '\n  - id: ',
      'id: ruff',
      ' ruff\n',
      ...SPACES,
    ];
    let matched = 0;
    for (const text of strings(1, pieces)) {
      const expected = OLD.ruffHook.test(text);
      if (expected) matched++;
      expect(declaresRuffHook(text), JSON.stringify(text)).toBe(expected);
    }
    expect(matched).toBeGreaterThan(CASES / 50);
  });

  it(`withoutStrings on ${CASES} lines`, () => {
    for (const text of strings(
      2,
      ['"', "'", '\\', '\\"', "\\'", 'a', '(', ')', '#', ...SPACES],
      20,
    )) {
      expect(withoutStrings(text), JSON.stringify(text)).toBe(
        text.replace(OLD.strings, ''),
      );
    }
  });

  it(`withoutComment on ${CASES} lines`, () => {
    for (const text of strings(3, ['#', 'a', '"', '(', ...SPACES])) {
      expect(withoutComment(text), JSON.stringify(text)).toBe(
        text.replace(OLD.comment, ''),
      );
    }
  });
});

// Each input is 1 MiB, the read cap. The replaced expressions took 25 seconds
// on 5 KB of blank lines, and 5 to 12 seconds on 100 KB of the others. The
// package.json script reader copied the rest of the word list for each
// environment assignment or option it skipped: 80,000 of them took 12 seconds.
// The budget leaves room for a heavily loaded machine.
const MIB = 1024 * 1024;
const run = (text: string) => text.repeat(Math.ceil(MIB / text.length));

describe('hostile input stays linear', () => {
  it.each<[string, () => unknown]>([
    ['a pre-commit config of blank lines', () => declaresRuffHook(run('\n'))],
    ['a pre-commit config of spaces', () => declaresRuffHook(`${run(' ')}x`)],
    [
      'a pre-commit config of id: lines',
      () => declaresRuffHook(run(' - id: ruffx\n')),
    ],
    [
      'a nox decorator with an unclosed string',
      () => noxSessions(`@nox.session("${run('\\"')}\n`),
    ],
    [
      'a nox decorator with both quotes escaped',
      () => noxSessions(`@nox.session(${run('\\"\\\'')}\n`),
    ],
    [
      'a nox decorator of comments before a carriage return',
      () => noxSessions(`@nox.session(${run('#')}\rx\n`),
    ],
    ['a tsconfig of unclosed block comments', () => parseJsonc(run('/*'))],
    ['a tsconfig of escaped quotes', () => parseJsonc(`"${run('\\"')}`)],
    [
      'a tsconfig of commas and blank space',
      () => parseJsonc(`[${run(',   \n')}`),
    ],
    ['a script of environment assignments', () => runsTypecheck(run('A=1 '))],
    ['a script of runner flags', () => runsTypecheck(`npx ${run('-y ')}`)],
    [
      'a script of runner options with values',
      () => runsTypecheck(`npm run ${run('-w x ')}`),
    ],
    ['a script of unclosed quotes', () => runsTypecheck(run(`"'\\`))],
    [
      'a script of nested wrappers',
      () => runsTypecheck(run('npx pnpm exec env cross-env A=1 node ')),
    ],
    [
      'a script of yarn workspace selectors',
      () => runsTypecheck(`yarn ${run('workspaces foreach --from x ')}`),
    ],
    ['a script of separators', () => runsTypecheck(run('tsc&&|;()'))],
    [
      'a script of shell prefixes and keywords',
      () => runsTypecheck(run('time -p nice -n 1 if then ! { dotenv -e x -- ')),
    ],
    ['a script of redirections', () => runsTypecheck(run('> x 2>/dev/null '))],
    ['a script of comments', () => runsTypecheck(run('# x\n'))],
    [
      'a script of package manager options',
      () => runsTypecheck(`npm ${run('--loglevel x -- ')}`),
    ],
    [
      'a script of package manager wrappers',
      () =>
        runsTypecheck(
          run(
            'npm --prefix x exec -w x -- yarn workspace x run bun run --bun ',
          ),
        ),
    ],
    [
      'a script of heredoc openers on one line, then body lines',
      () => runsTypecheck(`${run('<<A ')}\n${run('x\n')}`),
    ],
    ['a script of unterminated heredocs', () => runsTypecheck(run('<<A\n'))],
    ['a script of short heredocs', () => runsTypecheck(run('cat <<A\nA\n'))],
    ['a long heredoc body', () => runsTypecheck(`cat <<A\n${run('x')}`)],
    [
      'a heredoc body of tabs',
      () => runsTypecheck(`cat <<-A\n${run('\t')}\n${run('\t\n')}`),
    ],
    [
      'a long heredoc delimiter',
      () => runsTypecheck(`cat <<${run('x')}\n${run('x')}y\n${run('x')}\n`),
    ],
    [
      'a script of quoted heredoc delimiters',
      () => runsTypecheck(run(`<<"'<<\\`)),
    ],
    ['a script of shifts', () => runsTypecheck(run('$((1<<2)) <<< '))],
  ])('%s', (_name, check) => {
    const started = performance.now();
    check();
    expect(performance.now() - started).toBeLessThan(5_000);
  });
});
