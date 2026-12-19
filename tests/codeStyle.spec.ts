import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { checkCodeStyle } from '../src/audit/checks/codeStyle.js';

describe('checkCodeStyle', () => {
  let repoPath: string;

  async function write(rel: string, content: string): Promise<void> {
    await mkdir(path.dirname(path.join(repoPath, rel)), { recursive: true });
    await writeFile(path.join(repoPath, rel), content);
  }

  beforeEach(async () => {
    repoPath = await mkdtemp(path.join(tmpdir(), 'ark-style-'));
  });

  afterEach(async () => {
    await rm(repoPath, { recursive: true, force: true });
  });

  it('scores 0 and fails when no style tooling exists', async () => {
    const result = await checkCodeStyle(repoPath);
    expect(result.score).toBe(0);
    expect(result.findings.some((f) => f.status === 'fail')).toBe(true);
  });

  it('awards points for eslint.config.js', async () => {
    await writeFile(
      path.join(repoPath, 'eslint.config.js'),
      'export default [];\n',
    );
    const result = await checkCodeStyle(repoPath);
    expect(result.score).toBeGreaterThanOrEqual(3);
    expect(result.findings.some((f) => f.message.includes('ESLint'))).toBe(
      true,
    );
  });

  it('awards points for .prettierrc', async () => {
    await writeFile(path.join(repoPath, '.prettierrc'), '{"semi":false}\n');
    const result = await checkCodeStyle(repoPath);
    expect(result.score).toBeGreaterThanOrEqual(3);
    expect(result.findings.some((f) => f.message.includes('Prettier'))).toBe(
      true,
    );
  });

  it('awards points for .editorconfig', async () => {
    await writeFile(
      path.join(repoPath, '.editorconfig'),
      '[*]\nindent_style = space\n',
    );
    const result = await checkCodeStyle(repoPath);
    expect(result.score).toBeGreaterThanOrEqual(2);
    expect(
      result.findings.some((f) => f.message.includes('.editorconfig')),
    ).toBe(true);
  });

  it('full score with eslint + prettier + editorconfig', async () => {
    await writeFile(path.join(repoPath, 'eslint.config.js'), '');
    await writeFile(path.join(repoPath, '.prettierrc'), '{}');
    await writeFile(path.join(repoPath, '.editorconfig'), '');
    const result = await checkCodeStyle(repoPath);
    expect(result.score).toBeGreaterThanOrEqual(8);
    expect(result.score).toBeLessThanOrEqual(result.maxScore);
  });

  it('biome config counts as lint + format', async () => {
    await writeFile(path.join(repoPath, 'biome.json'), '{}');
    const result = await checkCodeStyle(repoPath);
    expect(result.findings.some((f) => f.message.includes('Biome'))).toBe(true);
  });

  it('reads Python formatter and linter config from a nested pyproject.toml', async () => {
    await write(
      'apps/worker/pyproject.toml',
      '[project]\nname = "worker"\n\n[tool.ruff]\nline-length = 100\n',
    );
    const result = await checkCodeStyle(repoPath);
    expect(result.findings).toContainEqual({
      status: 'pass',
      message:
        'Python formatter config found: apps/worker/pyproject.toml [tool.ruff]',
      files: ['apps/worker/pyproject.toml'],
    });
    expect(result.findings).toContainEqual({
      status: 'pass',
      message:
        'Python linter config found: apps/worker/pyproject.toml [tool.ruff]',
      files: ['apps/worker/pyproject.toml'],
    });
    expect(
      result.findings.some((f) => f.message.startsWith('No Python formatter')),
    ).toBe(false);
    // linter 3 + formatter 3
    expect(result.score).toBe(6);
  });

  it('scores the nested Python formatter in a Node.js and Python repository', async () => {
    await write(
      'package.json',
      JSON.stringify({ scripts: { 'type-check': 'tsc --noEmit' } }),
    );
    await write(
      'apps/worker/pyproject.toml',
      '[project]\nname = "worker"\n\n[tool.ruff]\nline-length = 100\n',
    );
    const result = await checkCodeStyle(repoPath);
    expect(result.findings.map((f) => f.message)).toEqual([
      'No ESLint config detected',
      'Python linter config found: apps/worker/pyproject.toml [tool.ruff]',
      'No Prettier config detected',
      'Python formatter config found: apps/worker/pyproject.toml [tool.ruff]',
      'No .editorconfig found',
    ]);
    // linter floor(3 * 1/2) + formatter floor(3 * 1/2)
    expect(result.score).toBe(2);
  });

  it('reads ruff.toml and [tool.black] beside nested Python manifests', async () => {
    await write('svc/setup.py', 'from setuptools import setup\nsetup()\n');
    await write('svc/.ruff.toml', 'line-length = 100\n');
    let result = await checkCodeStyle(repoPath);
    expect(result.findings).toContainEqual({
      status: 'pass',
      message: 'Python formatter config found: svc/.ruff.toml',
      files: ['svc/.ruff.toml'],
    });

    await write('lib/pyproject.toml', '[tool.black]\nline-length = 100\n');
    result = await checkCodeStyle(repoPath);
    expect(result.findings).toContainEqual({
      status: 'pass',
      message: 'Python formatter config found: lib/pyproject.toml [tool.black]',
      files: ['lib/pyproject.toml'],
    });
  });

  it('ignores Python formatter config outside detected Python projects', async () => {
    await write('pyproject.toml', '[project]\nname = "x"\n');
    await write('examples/demo/pyproject.toml', '[tool.ruff]\n');
    await write('scripts/ruff.toml', '[format]\n');
    const result = await checkCodeStyle(repoPath);
    expect(result.findings).toContainEqual({
      status: 'warn',
      message: 'No Python formatter detected (ruff format or black)',
    });
  });
});
