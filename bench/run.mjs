#!/usr/bin/env node
// Detection accuracy benchmark for ark.
//
// Clones each repository in bench/corpus.json at its pinned commit (shallow,
// hooks disabled, no submodules, no LFS), runs the built CLI with
// `audit --json --no-history`, and compares every warn/fail finding with the
// manually verified labels in bench/labels.json. Nothing from the cloned
// repositories is executed.
//
// Usage:
//   pnpm build && node bench/run.mjs [options]
//
// Options:
//   --cli <path>      CLI entry to run (default: dist/cli.js)
//   --cache <dir>     Where clones are kept (default: $XDG_CACHE_HOME or
//                     ~/.cache, then ark-bench-repos; a per-user folder)
//   --only <repo>     Run a single corpus entry (owner/name)
//   --json <file>     Also write the per-repo findings and metrics as JSON
//   --unlabelled      List findings that have no label
//
// Precision = TP / (TP + FP) over the warn/fail findings the CLI reported
// that carry a TP or FP label. Recall = reported TP / all TP labels, so it is
// measured over known gaps only (gaps found by manual review or by any ark
// version), not over every gap a repository might have. UNCERTAIN labels and
// unlabelled findings are excluded from both.

import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const benchDir = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.dirname(benchDir);

function parseArgs(argv) {
  const opts = {
    cli: path.join(rootDir, 'dist', 'cli.js'),
    // Per-user, not the shared temp directory: another local user could
    // otherwise plant clones or a .git/config there first.
    cache: path.join(
      process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache'),
      'ark-bench-repos',
    ),
    only: null,
    json: null,
    unlabelled: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = () => {
      const value = argv[++i];
      if (value === undefined) throw new Error(`${arg} needs a value`);
      return value;
    };
    if (arg === '--cli') opts.cli = path.resolve(next());
    else if (arg === '--cache') opts.cache = path.resolve(next());
    else if (arg === '--only') opts.only = next();
    else if (arg === '--json') opts.json = path.resolve(next());
    else if (arg === '--unlabelled') opts.unlabelled = true;
    else throw new Error(`Unknown option: ${arg}`);
  }
  return opts;
}

const SHA = /^[0-9a-f]{40}$/;
const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

/** Hooks are never run: git reads them from a path that holds none. */
const NO_HOOKS = process.platform === 'win32' ? 'NUL' : '/dev/null';

function git(args, cwd) {
  execFileSync(
    'git',
    [
      '-c',
      `core.hooksPath=${NO_HOOKS}`,
      '-c',
      'protocol.file.allow=never',
      '-c',
      'submodule.recurse=false',
      ...args,
    ],
    {
      cwd,
      stdio: ['ignore', 'ignore', 'inherit'],
      env: {
        ...process.env,
        GIT_TERMINAL_PROMPT: '0',
        GIT_LFS_SKIP_SMUDGE: '1',
      },
    },
  );
}

/** Shallow checkout of `repo` at `sha`, reused when already present. */
function checkout(cache, repo, sha) {
  if (!REPO.test(repo) || !SHA.test(sha)) {
    throw new Error(`Invalid corpus entry: ${repo}@${sha}`);
  }
  const dir = path.join(
    cache,
    `${repo.replace('/', '__')}@${sha.slice(0, 12)}`,
  );
  const marker = path.join(dir, '.git', 'ark-bench-done');
  // Read the marker instead of checking that it exists, so there is no gap between check and use.
  try {
    if (readFileSync(marker, 'utf8') === sha) return dir;
  } catch {
    // Not checked out yet.
  }
  mkdirSync(dir, { recursive: true });
  // An empty template skips git's sample hooks.
  git(['init', '--quiet', '--template=', dir], cache);
  git(
    [
      'fetch',
      '--quiet',
      '--depth',
      '1',
      '--no-tags',
      `https://github.com/${repo}.git`,
      sha,
    ],
    dir,
  );
  git(['checkout', '--quiet', '--detach', 'FETCH_HEAD'], dir);
  writeFileSync(marker, sha);
  return dir;
}

function audit(cli, dir) {
  // ark exits 0 unless --min-score is set; a non-zero exit is an error.
  const out = execFileSync(
    process.execPath,
    [cli, 'audit', dir, '--json', '--no-history'],
    { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
  );
  return JSON.parse(out);
}

/** Numbers vary with repository size; labels match the message shape. */
export function normalizeMessage(message) {
  return message.replace(/\d+/g, '#').trim();
}

function labelKey(repo, category, message) {
  return `${repo}|${category}|${normalizeMessage(message)}`;
}

function pct(n, d) {
  return d === 0 ? '   n/a' : `${((100 * n) / d).toFixed(1).padStart(5)}%`;
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const corpus = JSON.parse(
    readFileSync(path.join(benchDir, 'corpus.json'), 'utf8'),
  );
  const labelsFile = JSON.parse(
    readFileSync(path.join(benchDir, 'labels.json'), 'utf8'),
  );
  const repos = corpus.repos.filter((r) => !opts.only || r.repo === opts.only);
  if (repos.length === 0) throw new Error(`No corpus entry ${opts.only}`);
  const inCorpus = new Set(repos.map((r) => r.repo));

  const labels = new Map();
  for (const l of labelsFile.labels) {
    if (!['TP', 'FP', 'UNCERTAIN'].includes(l.label)) {
      throw new Error(`Bad label ${l.label} for ${l.repo} ${l.message}`);
    }
    const key = labelKey(l.repo, l.category, l.message);
    if (labels.has(key)) throw new Error(`Duplicate label ${key}`);
    labels.set(key, l);
  }

  mkdirSync(opts.cache, { recursive: true });
  const perCategory = new Map();
  const cat = (id) => {
    if (!perCategory.has(id)) {
      perCategory.set(id, { tp: 0, fp: 0, uncertain: 0, unlabelled: 0 });
    }
    return perCategory.get(id);
  };
  const reported = new Set();
  const unlabelled = [];
  const results = [];

  for (const { repo, sha } of repos) {
    process.stderr.write(`${repo}@${sha.slice(0, 12)} ... `);
    const dir = checkout(opts.cache, repo, sha);
    const result = audit(opts.cli, dir);
    // `points` and `maxPoints` are in the JSON since the fix for #61; older
    // builds (for a before/after run) only have category scores.
    const points =
      result.points ?? result.categories.reduce((s, c) => s + c.score, 0);
    const maxPoints =
      result.maxPoints ?? result.categories.reduce((s, c) => s + c.maxScore, 0);
    process.stderr.write(`score ${result.score} (${points}/${maxPoints})\n`);
    const findings = [];
    for (const c of result.categories) {
      for (const f of c.findings) {
        if (f.status === 'pass') continue;
        const key = labelKey(repo, c.id, f.message);
        const label = labels.get(key);
        reported.add(key);
        findings.push({
          category: c.id,
          status: f.status,
          message: f.message,
          label: label?.label ?? null,
        });
        const counts = cat(c.id);
        if (!label) {
          counts.unlabelled++;
          unlabelled.push({ repo, category: c.id, message: f.message });
        } else if (label.label === 'TP') counts.tp++;
        else if (label.label === 'FP') counts.fp++;
        else counts.uncertain++;
      }
    }
    results.push({
      repo,
      sha,
      score: result.score,
      points,
      maxPoints,
      categories: Object.fromEntries(
        result.categories.map((c) => [c.id, c.score]),
      ),
      findings,
    });
  }

  // Known gaps: TP labels for repositories in this run.
  const knownTp = new Map();
  for (const [key, l] of labels) {
    if (l.label !== 'TP' || !inCorpus.has(l.repo)) continue;
    knownTp.set(l.category, (knownTp.get(l.category) ?? 0) + 1);
    cat(l.category);
    void key;
  }

  const rows = [...perCategory.entries()].sort(([a], [b]) =>
    a.localeCompare(b),
  );
  const total = { tp: 0, fp: 0, uncertain: 0, unlabelled: 0, known: 0 };
  console.log('');
  console.log(
    'category            TP   FP  UNC  unlab  known-TP  precision  recall*',
  );
  for (const [id, c] of rows) {
    const known = knownTp.get(id) ?? 0;
    total.tp += c.tp;
    total.fp += c.fp;
    total.uncertain += c.uncertain;
    total.unlabelled += c.unlabelled;
    total.known += known;
    console.log(
      `${id.padEnd(18)} ${String(c.tp).padStart(3)}  ${String(c.fp).padStart(3)}  ${String(c.uncertain).padStart(3)}  ${String(c.unlabelled).padStart(5)}  ${String(known).padStart(8)}  ${pct(c.tp, c.tp + c.fp).padStart(9)}  ${pct(c.tp, known).padStart(7)}`,
    );
  }
  console.log(
    `${'all'.padEnd(18)} ${String(total.tp).padStart(3)}  ${String(total.fp).padStart(3)}  ${String(total.uncertain).padStart(3)}  ${String(total.unlabelled).padStart(5)}  ${String(total.known).padStart(8)}  ${pct(total.tp, total.tp + total.fp).padStart(9)}  ${pct(total.tp, total.known).padStart(7)}`,
  );
  console.log(
    '* recall is measured over known true gaps only (TP labels), not every gap a repository has.',
  );
  console.log('');
  console.log('repo                                   score  points');
  for (const r of results) {
    console.log(
      `${r.repo.padEnd(38)} ${String(r.score).padStart(5)}  ${r.points}/${r.maxPoints}`,
    );
  }

  if (opts.unlabelled && unlabelled.length > 0) {
    console.log('\nUnlabelled findings:');
    for (const u of unlabelled) {
      console.log(`  ${u.repo} | ${u.category} | ${u.message}`);
    }
  } else if (unlabelled.length > 0) {
    console.log(
      `\n${unlabelled.length} finding(s) have no label; rerun with --unlabelled to list them.`,
    );
  }

  if (opts.json) {
    writeFileSync(
      opts.json,
      JSON.stringify(
        {
          cli: path.relative(rootDir, opts.cli),
          metrics: Object.fromEntries(
            rows.map(([id, c]) => [
              id,
              { ...c, knownTp: knownTp.get(id) ?? 0 },
            ]),
          ),
          results,
          unlabelled,
        },
        null,
        2,
      ),
    );
  }
}

main();
