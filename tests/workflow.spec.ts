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

  it('does not join tokens across a tsconfig block comment (#73)', async () => {
    await writePackageJson(repoPath, { types: 'tsc' });
    await writeFile(
      path.join(repoPath, 'tsconfig.json'),
      '{"compilerOptions":{"noEmit":tr/* x */ue}}',
    );
    expect(await missingTypecheck()).toBe(true);
    await writeFile(
      path.join(repoPath, 'tsconfig.json'),
      '{"compilerOptions":{"noEmit":true}} /* unclosed',
    );
    expect(await missingTypecheck()).toBe(true);
  });

  it('strips shell quotes from the tsconfig a tsc script names (#73)', async () => {
    await writeFile(
      path.join(repoPath, 'tsconfig.json'),
      '{ "compilerOptions": {} }',
    );
    await writeFile(path.join(repoPath, 'tsconfig.check.json'), NEXT_TSCONFIG);
    for (const body of [
      'tsc -p "tsconfig.check.json"',
      "tsc -p 'tsconfig.check.json'",
      'tsc --project="tsconfig.check.json"',
    ]) {
      await writePackageJson(repoPath, { 'tsc:check': body });
      expect((await checkWorkflow(repoPath)).score, body).toBe(3);
    }
  });

  it('requires the type checker to be the command a script runs (#73)', async () => {
    for (const body of [
      'echo tsc --noEmit',
      'echo svelte-check is not installed',
      'echo vue-tsc --noEmit && exit 1',
      'node scripts/check.js tsc --noEmit',
    ]) {
      await writePackageJson(repoPath, { verify: body });
      expect(await missingTypecheck(), body).toBe(true);
    }
    for (const body of [
      'npx tsc --noEmit',
      'pnpm exec tsc --noEmit',
      'pnpm tsc --noEmit',
      'yarn tsc --noEmit',
      'bunx tsc --noEmit',
      'bun x vue-tsc --noEmit',
      'npm exec -- tsc --noEmit',
      'npx -p typescript tsc --noEmit',
      'env NODE_OPTIONS=--max-old-space-size=4096 tsc --noEmit',
      'cross-env NODE_ENV=test tsc --noEmit',
      'node --max-old-space-size=4096 node_modules/typescript/bin/tsc --noEmit',
      './node_modules/.bin/tsc --noEmit',
      'eslint . && tsc --noEmit',
      'prettier --check . ; vue-tsc --noEmit',
      '(cd web && tsc --noEmit)',
      'pnpm svelte-check',
      'svelte-kit sync && svelte-check --tsconfig "./tsconfig.json"',
    ]) {
      await writePackageJson(repoPath, { verify: body });
      expect((await checkWorkflow(repoPath)).score, body).toBe(3);
    }
  });

  it('matches the script a runner selects, not forwarded arguments (#73)', async () => {
    for (const body of [
      'npm run build -- typecheck',
      'npm run build typecheck',
      'pnpm run build -- typecheck',
      'pnpm build typecheck',
      'yarn build -- typecheck',
      'yarn run build typecheck',
      'bun run build -- typecheck',
      'turbo run build -- typecheck',
      'echo npm run typecheck',
    ]) {
      await writePackageJson(repoPath, { verify: body });
      expect(await missingTypecheck(), body).toBe(true);
    }
    for (const body of [
      'npm run typecheck -- --pretty',
      'npm run -w packages/web typecheck',
      'npm --workspace=web run typecheck',
      'npm run typecheck --workspaces --if-present',
      'pnpm --filter web typecheck',
      'pnpm -F "./packages/**" run typecheck',
      'pnpm -r --parallel type-check',
      'pnpm recursive run typecheck',
      'yarn workspace web typecheck',
      'yarn workspaces foreach -A run typecheck',
      'yarn workspaces run typecheck',
      'bun run --filter "*" typecheck',
      'bun typecheck',
      'npx turbo run typecheck',
      'pnpm turbo typecheck',
      'turbo typecheck lint',
      'lerna run typecheck',
      'NODE_ENV=ci npm run typecheck',
    ]) {
      await writePackageJson(repoPath, { verify: body });
      expect((await checkWorkflow(repoPath)).score, body).toBe(3);
    }
  });

  it('counts package manager forms that run the checker binary (#73)', async () => {
    for (const body of [
      'yarn run tsc --noEmit',
      'yarn run -T tsc --noEmit',
      'yarn run vue-tsc --noEmit',
      'yarn workspace web tsc --noEmit',
      'yarn workspace web run tsc --noEmit',
      'yarn workspace web exec tsc --noEmit',
      'yarn workspaces foreach -A exec tsc --noEmit',
      'yarn workspaces foreach -A run tsc --noEmit',
      'bun run tsc --noEmit',
      'bun run --bun tsc --noEmit',
      'bun run --filter web tsc --noEmit',
      'bun --bun tsc --noEmit',
      'bun tsc --noEmit',
      'npm exec -w web tsc --noEmit',
      'npm exec -w web -- tsc --noEmit',
      'npm exec --workspace web -- tsc --noEmit',
      'npm --prefix web exec -- tsc --noEmit',
      'npm --offline exec -- tsc --noEmit',
      'pnpm --filter web exec tsc --noEmit',
      'npm exec -- npm run -w web typecheck',
      'pnpm exec pnpm --filter web typecheck',
    ]) {
      await writePackageJson(repoPath, { verify: body });
      expect((await checkWorkflow(repoPath)).score, body).toBe(3);
    }
  });

  it('reads package manager options and a leading -- before the script name (#73)', async () => {
    for (const body of [
      'npm run -- typecheck',
      'npm run -w web -- typecheck',
      'npm --loglevel silent run typecheck',
      'pnpm -r --workspace-concurrency 1 typecheck',
      'pnpm -r --reporter append-only typecheck',
    ]) {
      await writePackageJson(repoPath, { verify: body });
      expect((await checkWorkflow(repoPath)).score, body).toBe(3);
    }
    for (const body of ['npm run build -- -- typecheck', 'npm typecheck']) {
      await writePackageJson(repoPath, { verify: body });
      expect(await missingTypecheck(), body).toBe(true);
    }
  });

  it('looks through shell prefixes, keywords, and redirections (#73)', async () => {
    for (const body of [
      'time tsc --noEmit',
      'time -p tsc --noEmit',
      'nice tsc --noEmit',
      'nice -n 10 tsc --noEmit',
      'exec tsc --noEmit',
      'command tsc --noEmit',
      '! tsc --noEmit',
      'dotenv -- tsc --noEmit',
      'dotenv -e .env.test -- tsc --noEmit',
      'if true; then tsc --noEmit; fi',
      '{ tsc --noEmit; }',
      '2>/dev/null tsc --noEmit',
      '> log.txt tsc --noEmit',
      'tsc --noEmit # check types',
    ]) {
      await writePackageJson(repoPath, { verify: body });
      expect((await checkWorkflow(repoPath)).score, body).toBe(3);
    }
    for (const body of [
      'command -v tsc',
      'echo skipped # (svelte-check)',
      'echo hi # ; tsc --noEmit',
      'echo "# not a comment" && echo tsc --noEmit',
    ]) {
      await writePackageJson(repoPath, { verify: body });
      expect(await missingTypecheck(), body).toBe(true);
    }
    await writePackageJson(repoPath, { verify: 'echo a#b && tsc --noEmit' });
    expect((await checkWorkflow(repoPath)).score).toBe(3);
  });

  it('does not read heredoc bodies or here-strings as commands (#80)', async () => {
    for (const body of [
      'cat <<EOF\ntsc --noEmit\nEOF',
      "cat <<'EOF'\ntsc --noEmit\nEOF",
      'cat <<"EOF"\ntsc --noEmit\nEOF',
      'cat <<\\EOF\ntsc --noEmit\nEOF',
      'cat << EOF\ntsc --noEmit\nEOF',
      'cat <<-EOF\n\ttsc --noEmit\n\tEOF',
      'cat <<EOF; echo done\ntsc --noEmit\nEOF',
      '0<<EOF cat\ntsc --noEmit\nEOF',
      'x=$(cat <<EOF\ntsc --noEmit\nEOF\n)',
      'x=$(cat <<EOF\ntsc --noEmit\nEOF)',
      'x=`cat <<EOF\ntsc --noEmit\nEOF`',
      // Unterminated: the body runs to the end of the script.
      'cat <<EOF\ntsc --noEmit',
      // Only a line that is exactly the delimiter ends the body; `<<-`
      // strips leading tabs, not spaces, and `<<` strips nothing.
      'cat <<EOF\nEOF \ntsc --noEmit',
      'cat <<EOF\n\tEOF\ntsc --noEmit',
      'cat <<-EOF\n  EOF\ntsc --noEmit',
      'cat <<EOF\nEOFX\ntsc --noEmit\nEOF',
      // Bodies follow one another in the order of their operators.
      'cat <<A <<B\na\nA\ntsc --noEmit\nB',
      'cat <<EOF\nEOF\ncat <<EOF\ntsc --noEmit\nEOF',
      // A here-string's word is a string.
      'cat <<< "tsc --noEmit"',
      "cat <<<'tsc --noEmit'",
      'cat <<< tsc --noEmit',
    ]) {
      await writePackageJson(repoPath, { types: body });
      expect(await missingTypecheck(), JSON.stringify(body)).toBe(true);
    }
    for (const body of [
      'cat <<EOF\nx\nEOF\ntsc --noEmit',
      'tsc --noEmit <<EOF\nx\nEOF',
      // The rest of the operator's line is still a command line.
      'cat <<EOF && tsc --noEmit\nx\nEOF',
      'cat <<-EOF\n\tx\n\t\tEOF\ntsc --noEmit',
      "cat <<'E O F'\nx\nE O F\ntsc --noEmit",
      'cat <<E"O"F\nx\nEOF\ntsc --noEmit',
      'cat <<A <<B\na\nA\nb\nB\ntsc --noEmit',
      'cat <<EOF\r\nx\r\nEOF\r\ntsc --noEmit',
      // A quote in a body does not open a string that runs past it.
      "cat <<EOF\nit's\nEOF\ntsc --noEmit",
      'x=$(cat <<EOF\nx\nEOF\n) && tsc --noEmit',
      // A command substitution can close on the delimiter line.
      'x=$(cat <<EOF\nx\nEOF)\ntsc --noEmit',
      'x=$(cat <<EOF\nx\nEOF) && tsc --noEmit',
      'x=`cat <<EOF\nx\nEOF`\ntsc --noEmit',
      // Not heredocs: quoted, escaped, commented, shifts, here-strings.
      'echo "<<EOF"\ntsc --noEmit',
      "echo '<<EOF'\ntsc --noEmit",
      'echo \\<<EOF\ntsc --noEmit',
      'echo hi # <<EOF\ntsc --noEmit',
      'echo $((1<<2))\ntsc --noEmit',
      'echo $(( (1 << 2) + 1 ))\ntsc --noEmit',
      'echo ${x:-a<<b}\ntsc --noEmit',
      'echo $[1<<2]\ntsc --noEmit',
      '((x <<= 1)); tsc --noEmit',
      'cat <<< x\ntsc --noEmit',
      'cat <<<EOF\ntsc --noEmit',
    ]) {
      await writePackageJson(repoPath, { types: body });
      expect((await checkWorkflow(repoPath)).score, JSON.stringify(body)).toBe(
        3,
      );
    }
  });

  it('does not read a heredoc body as the tsc project (#80)', async () => {
    await writeFile(path.join(repoPath, 'tsconfig.json'), NEXT_TSCONFIG);
    await writePackageJson(repoPath, { types: 'cat <<EOF\ntsc\nEOF' });
    expect(await missingTypecheck()).toBe(true);
    await writePackageJson(repoPath, { types: 'cat <<EOF\nx\nEOF\ntsc' });
    expect((await checkWorkflow(repoPath)).score).toBe(3);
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
