import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { checkContainerization } from '../src/audit/checks/containerization.js';

describe('checkContainerization', () => {
  let repoPath: string;

  beforeEach(async () => {
    repoPath = await mkdtemp(path.join(tmpdir(), 'ark-container-'));
  });

  afterEach(async () => {
    await rm(repoPath, { recursive: true, force: true });
  });

  it('scores 0 and warns when no containerization signals exist', async () => {
    const result = await checkContainerization(repoPath);
    expect(result.score).toBe(0);
    expect(result.findings.some((f) => f.status === 'warn')).toBe(true);
  });

  it('awards points for Dockerfile', async () => {
    await writeFile(path.join(repoPath, 'Dockerfile'), 'FROM node:20\n');
    const result = await checkContainerization(repoPath);
    expect(result.score).toBeGreaterThanOrEqual(2);
    expect(result.findings.some((f) => f.message.includes('Dockerfile'))).toBe(
      true,
    );
  });

  it('awards points for docker-compose.yml', async () => {
    await writeFile(
      path.join(repoPath, 'docker-compose.yml'),
      'version: "3"\n',
    );
    const result = await checkContainerization(repoPath);
    expect(result.findings.some((f) => f.message.includes('Compose'))).toBe(
      true,
    );
  });

  it('awards points for .dockerignore', async () => {
    await writeFile(path.join(repoPath, 'Dockerfile'), 'FROM node:20\n');
    await writeFile(path.join(repoPath, '.dockerignore'), 'node_modules\n');
    const result = await checkContainerization(repoPath);
    expect(
      result.findings.some((f) => f.message.includes('.dockerignore')),
    ).toBe(true);
    expect(result.score).toBeGreaterThanOrEqual(3);
  });

  it('caps score at maxScore', async () => {
    await writeFile(path.join(repoPath, 'Dockerfile'), 'FROM node:20\n');
    await writeFile(
      path.join(repoPath, 'docker-compose.yml'),
      'version: "3"\n',
    );
    await writeFile(path.join(repoPath, '.dockerignore'), 'node_modules\n');
    const result = await checkContainerization(repoPath);
    expect(result.score).toBeLessThanOrEqual(result.maxScore);
    expect(result.maxScore).toBe(5);
  });

  it('does not count a per-Dockerfile .dockerignore as a Dockerfile', async () => {
    await mkdir(path.join(repoPath, 'ops/api'), { recursive: true });
    await writeFile(
      path.join(repoPath, 'ops/api/Dockerfile'),
      'FROM node:22\n',
    );
    await writeFile(
      path.join(repoPath, 'ops/api/Dockerfile.dockerignore'),
      'node_modules\n',
    );
    const result = await checkContainerization(repoPath);
    expect(result.findings).toContainEqual({
      status: 'pass',
      message: 'Dockerfile found (1)',
      files: [path.join('ops', 'api', 'Dockerfile')],
    });
    expect(result.findings).toContainEqual({
      status: 'pass',
      message: 'Per-Dockerfile .dockerignore found',
      files: [path.join('ops', 'api', 'Dockerfile.dockerignore')],
    });
    expect(
      result.findings.some((f) => f.message.includes('no .dockerignore')),
    ).toBe(false);
    // Dockerfile 2 + ignore 1
    expect(result.score).toBe(3);
  });

  it('needs an ignore file for every Dockerfile without a root .dockerignore', async () => {
    await writeFile(path.join(repoPath, 'Dockerfile'), 'FROM node:22\n');
    await writeFile(path.join(repoPath, 'Dockerfile.dev'), 'FROM node:22\n');
    await writeFile(
      path.join(repoPath, 'Dockerfile.dockerignore'),
      'node_modules\n',
    );
    const partial = await checkContainerization(repoPath);
    expect(partial.findings[0].message).toBe('Dockerfile found (2)');
    expect(partial.score).toBe(2);
    expect(partial.findings).toContainEqual({
      status: 'warn',
      message: 'Dockerfile present but no .dockerignore',
    });

    await writeFile(
      path.join(repoPath, 'Dockerfile.dev.dockerignore'),
      'node_modules\n',
    );
    const full = await checkContainerization(repoPath);
    expect(full.findings[0].message).toBe('Dockerfile found (2)');
    expect(full.score).toBe(3);
  });

  it('does not count a lone .dockerignore file as a Dockerfile', async () => {
    await writeFile(
      path.join(repoPath, 'Dockerfile.dockerignore'),
      'node_modules\n',
    );
    const result = await checkContainerization(repoPath);
    expect(result.score).toBe(0);
    expect(result.findings[0].message).toBe('No Dockerfile found');
  });
});
