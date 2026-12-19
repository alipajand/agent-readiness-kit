import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { checkWorkflow } from '../src/audit/checks/workflow.js';

async function writePackageJson(
  dir: string,
  scripts: Record<string, string>,
): Promise<void> {
  await writeFile(path.join(dir, 'package.json'), JSON.stringify({ scripts }));
}

describe('checkWorkflow', () => {
  let repoPath: string;

  beforeEach(async () => {
    repoPath = await mkdtemp(path.join(tmpdir(), 'ark-workflow-'));
  });

  afterEach(async () => {
    await rm(repoPath, { recursive: true, force: true });
  });

  it('scores 15/15 when all scripts are present', async () => {
    await writePackageJson(repoPath, {
      dev: 'tsx src/cli.ts',
      build: 'tsc',
      lint: 'tsc --noEmit',
      test: 'vitest run',
      typecheck: 'tsc --noEmit',
      format: 'prettier -w .',
      clean: 'rm -rf dist',
    });

    const result = await checkWorkflow(repoPath);
    expect(result.score).toBe(15);
    expect(result.maxScore).toBe(15);
  });

  it('scores less than full when only dev, build, and lint are present', async () => {
    await writePackageJson(repoPath, {
      dev: 'tsx src/cli.ts',
      build: 'tsc',
      lint: 'tsc --noEmit',
    });

    const result = await checkWorkflow(repoPath);
    expect(result.score).toBe(7);
    expect(result.score).toBeLessThan(15);
  });

  it('creates a fail finding when test script is missing', async () => {
    await writePackageJson(repoPath, {
      dev: 'tsx src/cli.ts',
      build: 'tsc',
      lint: 'tsc --noEmit',
      typecheck: 'tsc --noEmit',
    });

    const result = await checkWorkflow(repoPath);
    expect(
      result.findings.some(
        (f) => f.status === 'fail' && f.message.includes('test'),
      ),
    ).toBe(true);
  });

  it('creates a warn finding when typecheck script is missing', async () => {
    await writePackageJson(repoPath, {
      dev: 'tsx src/cli.ts',
      build: 'tsc',
      lint: 'tsc --noEmit',
      test: 'vitest run',
    });

    const result = await checkWorkflow(repoPath);
    expect(
      result.findings.some(
        (f) => f.status === 'warn' && f.message.includes('typecheck'),
      ),
    ).toBe(true);
  });

  it('accepts a type-check package.json script as the typecheck command', async () => {
    await writePackageJson(repoPath, {
      'type-check': 'tsc --noEmit',
      test: 'vitest',
      lint: 'eslint .',
    });

    const result = await checkWorkflow(repoPath);
    // lint 2 + test 3 + typecheck 3
    expect(result.score).toBe(8);
    expect(result.findings[0]).toMatchObject({
      status: 'pass',
      message: 'Scripts present: lint, test, typecheck (type-check)',
      files: [
        'package.json#scripts.lint',
        'package.json#scripts.test',
        'package.json#scripts.type-check',
      ],
    });
    expect(
      result.findings.some((f) => f.message.includes('Missing typecheck')),
    ).toBe(false);
  });

  it('accepts tsc and prefixed typecheck package.json scripts', async () => {
    await writePackageJson(repoPath, { tsc: 'tsc --noEmit' });
    expect((await checkWorkflow(repoPath)).score).toBe(3);

    await writePackageJson(repoPath, { 'typecheck:all': 'tsc -b' });
    expect((await checkWorkflow(repoPath)).score).toBe(3);
  });

  it('does not count declaration-generating package.json scripts as typecheck (#66)', async () => {
    await writePackageJson(repoPath, {
      test: 'vitest run',
      'types:generate': 'tsc --emitDeclarationOnly',
      types: 'tsc -p tsconfig.types.json',
      'types:build': 'rollup -c types.config.js',
    });

    const result = await checkWorkflow(repoPath);
    expect(result.score).toBe(3);
    expect(
      result.findings.some((f) =>
        f.message.startsWith('Missing typecheck script'),
      ),
    ).toBe(true);
  });

  it('counts a script whose command type-checks without emitting', async () => {
    for (const scripts of [
      { types: 'tsc --noEmit' },
      { 'tsc:check': 'tsc --noEmit -p .' },
      { 'tsc:noemit': 'npx tsc -p tsconfig.json --noEmit' },
      { 'check:vue': 'vue-tsc --noEmit' },
      {
        validate: 'svelte-kit sync && svelte-check --tsconfig ./tsconfig.json',
      },
    ]) {
      await writePackageJson(repoPath, scripts);
      expect((await checkWorkflow(repoPath)).score).toBe(3);
    }
  });

  it('counts package.json scripts that run a Python type checker', async () => {
    for (const scripts of [
      { pyright: 'pyright' },
      { mypy: 'mypy .' },
      { 'typecheck:py': 'uv run mypy src' },
      { 'check:py': 'poetry run --no-ansi pyright src' },
      { 'lint:types': 'python -m mypy pkg && echo done' },
      { 'types:py': 'npx --yes basedpyright' },
      { pyre: 'pyre check' },
    ]) {
      await writePackageJson(repoPath, scripts);
      expect((await checkWorkflow(repoPath)).score).toBe(3);
    }
  });

  it('does not count installing or mentioning a Python type checker', async () => {
    for (const scripts of [
      { 'mypy-install': 'pip install mypy' },
      { 'setup:types': 'uv pip install pyright' },
      { 'pyre-init': 'pyre init' },
    ]) {
      await writePackageJson(repoPath, scripts);
      expect((await checkWorkflow(repoPath)).score).toBe(0);
    }
  });

  const NEXT_TSCONFIG = `{
  // Next.js default
  "compilerOptions": {
    "noEmit": true, /* type-check only */
    "strict": true,
  },
}
`;

  const missingTypecheck = async () =>
    (await checkWorkflow(repoPath)).findings.some((f) =>
      f.message.startsWith('Missing typecheck script'),
    );

  it('counts tsc when the tsconfig it uses sets noEmit', async () => {
    await writeFile(path.join(repoPath, 'tsconfig.json'), NEXT_TSCONFIG);
    for (const scripts of [
      { types: 'tsc' },
      { types: 'npx tsc' },
      { types: 'tsc -b' },
      { 'tsc:check': 'tsc -p tsconfig.json' },
    ]) {
      await writePackageJson(repoPath, scripts);
      expect((await checkWorkflow(repoPath)).score).toBe(3);
    }
  });

  it('reads the -p tsconfig, and the tsconfig beside a nested package.json', async () => {
    await writeFile(
      path.join(repoPath, 'tsconfig.json'),
      '{ "compilerOptions": {} }',
    );
    await writeFile(path.join(repoPath, 'tsconfig.check.json'), NEXT_TSCONFIG);
    await writePackageJson(repoPath, { 'tsc:check': 'tsc -p tsconfig.json' });
    expect(await missingTypecheck()).toBe(true);
    await writePackageJson(repoPath, {
      'tsc:check': 'tsc -p tsconfig.check.json',
    });
    expect((await checkWorkflow(repoPath)).score).toBe(3);

    await rm(path.join(repoPath, 'package.json'));
    await mkdir(path.join(repoPath, 'web'));
    await writeFile(path.join(repoPath, 'web/tsconfig.json'), NEXT_TSCONFIG);
    await writeFile(
      path.join(repoPath, 'web/package.json'),
      JSON.stringify({ scripts: { types: 'tsc' } }),
    );
    expect((await checkWorkflow(repoPath)).score).toBe(3);
  });

  it('does not count tsc without noEmit, with a broken tsconfig, or under another role', async () => {
    await writePackageJson(repoPath, { types: 'tsc' });
    expect(await missingTypecheck()).toBe(true);
    await writeFile(
      path.join(repoPath, 'tsconfig.json'),
      '{ "compilerOptions": ',
    );
    expect(await missingTypecheck()).toBe(true);
    await writeFile(path.join(repoPath, 'tsconfig.json'), NEXT_TSCONFIG);
    await writePackageJson(repoPath, { types: 'tsc --emitDeclarationOnly' });
    expect(await missingTypecheck()).toBe(true);
    await writePackageJson(repoPath, { build: 'tsc' });
    expect(await missingTypecheck()).toBe(true);
  });

  it('counts a script that runs a typecheck script or task', async () => {
    for (const body of [
      'turbo run typecheck',
      'pnpm -r typecheck',
      'npm run typecheck',
      'yarn typecheck',
      'nx run-many -t type-check',
    ]) {
      await writePackageJson(repoPath, { types: body });
      expect((await checkWorkflow(repoPath)).score).toBe(3);
    }
    await writePackageJson(repoPath, { types: 'npm run types:generate' });
    expect(await missingTypecheck()).toBe(true);
  });

  it('does not count scripts that emit or generate types', async () => {
    for (const scripts of [
      { types: 'tsc --emitDeclarationOnly' },
      { types: 'tsc --noEmit false --emitDeclarationOnly' },
      { 'types:generate': 'openapi-typescript api.yaml -o src/api.d.ts' },
      { 'tsc:build': 'tsc -p tsconfig.build.json' },
      { lint: 'eslint . --noEmit' },
    ]) {
      await writePackageJson(repoPath, scripts);
      const result = await checkWorkflow(repoPath);
      expect(
        result.findings.some((f) =>
          f.message.startsWith('Missing typecheck script'),
        ),
      ).toBe(true);
    }
  });

  it('does not count tsc-alias as a typecheck script', async () => {
    await writePackageJson(repoPath, {
      'tsc-alias': 'tsc-alias -p tsconfig.json',
    });
    expect((await checkWorkflow(repoPath)).score).toBe(0);
  });

  it('accepts check:types forms of a package.json typecheck script', async () => {
    for (const name of ['check:types', 'check-types', 'types:check']) {
      await writePackageJson(repoPath, { [name]: 'tsc --noEmit' });
      expect((await checkWorkflow(repoPath)).score).toBe(3);
    }
  });

  it('keeps exact names for other package.json roles', async () => {
    await writePackageJson(repoPath, {
      start: 'node .',
      'test:unit': 'vitest',
      fmt: 'prettier -w .',
      compile: 'tsc',
    });

    const result = await checkWorkflow(repoPath);
    expect(result.score).toBe(0);
  });
});
