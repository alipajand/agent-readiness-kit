import type { AuditResult, CategoryResult } from '../types.js';

/** The headline score: the sum of category scores, capped at 100. */
export function sumCategoryScores(categories: CategoryResult[]): number {
  return Math.min(100, sumCategoryPoints(categories).points);
}

/**
 * Uncapped totals. Category maxima add up to more than 100, so the capped
 * score cannot show gaps once the sum passes 100; these totals can.
 */
export function sumCategoryPoints(categories: CategoryResult[]): {
  points: number;
  maxPoints: number;
} {
  let points = 0;
  let maxPoints = 0;
  for (const cat of categories) {
    points += cat.score;
    maxPoints += cat.maxScore;
  }
  return { points, maxPoints };
}

/** Categories below their maximum, in report order. */
export function categoriesWithGaps(
  categories: readonly CategoryResult[],
): CategoryResult[] {
  return categories.filter((c) => c.score < c.maxScore);
}

export function buildMissingAndRecommendations(
  categories: CategoryResult[],
  repoPath: string,
  ecosystems?: readonly string[],
): { missing: string[]; recommendations: string[] } {
  // Recommend package.json changes only where Node.js is (or may be) in use.
  const usesNode =
    ecosystems === undefined ||
    ecosystems.length === 0 ||
    ecosystems.includes('node');
  const missing: string[] = [];
  const recommendations: string[] = [];

  const add = (item: string, rec?: string) => {
    if (!missing.includes(item)) missing.push(item);
    if (rec && !recommendations.includes(rec)) recommendations.push(rec);
  };

  for (const cat of categories) {
    for (const f of cat.findings) {
      if (f.status === 'fail') {
        if (f.message.includes('AGENTS.md')) {
          add(
            'AGENTS.md',
            'Add AGENTS.md with project overview, commands, and agent boundaries',
          );
        }
        if (
          f.message.includes('ARCHITECTURE') ||
          f.message.includes('architecture doc')
        ) {
          add(
            'docs/ARCHITECTURE.md',
            'Add docs/ARCHITECTURE.md describing system boundaries',
          );
        }
        if (f.message.includes('.env.example')) {
          add(
            '.env.example',
            'Add .env.example listing required environment variables',
          );
        }
        if (f.message.includes('README')) {
          add('README.md', 'Add README.md with setup and project overview');
        }
        if (f.message.includes('QA prompt')) {
          add('reusable QA prompt', 'Add docs/prompts/QA_AUDIT_PROMPT.md');
        }
        if (f.message.includes('test')) {
          add(
            usesNode
              ? 'test script or test files'
              : 'test command or test files',
            usesNode
              ? 'Add tests and a package.json test script'
              : 'Add tests and a test command (Makefile, justfile, Taskfile, or pyproject.toml task)',
          );
        }
      }
    }
  }

  const agentCat = categories.find((c) => c.id === 'agent-instructions');
  if (agentCat && agentCat.score < agentCat.maxScore) {
    const agentsMissing = agentCat.findings.some(
      (f) => f.status === 'fail' && f.message === 'AGENTS.md not found',
    );
    const toolSpecificMissing = agentCat.findings.some((f) =>
      f.message.includes('add tool-specific instructions'),
    );
    if (agentsMissing) {
      add('AGENTS.md', 'Add AGENTS.md');
    } else if (toolSpecificMissing) {
      add(
        'tool-specific agent instructions',
        'Add tool-specific instructions (CLAUDE.md, .cursor/rules/, or .github/copilot-instructions.md) alongside AGENTS.md',
      );
    }
  }

  const archCat = categories.find((c) => c.id === 'architecture');
  if (archCat && archCat.score < 10) {
    if (!missing.some((m) => m.includes('ARCHITECTURE'))) {
      add('docs/ARCHITECTURE.md', 'Add docs/ARCHITECTURE.md');
    }
  }

  const promptCat = categories.find((c) => c.id === 'prompt-assets');
  if (promptCat && promptCat.score < 5) {
    add(
      'docs/prompts/',
      'Add docs/prompts/ with QA_AUDIT_PROMPT.md and task templates',
    );
  }

  const workflowCat = categories.find((c) => c.id === 'workflow');
  if (workflowCat) {
    const testFail = workflowCat.findings.some((f) =>
      f.message.includes('Missing test script'),
    );
    if (testFail) {
      add('package.json test script', 'Add a test script to package.json');
    }
    const testCommandFail = workflowCat.findings.some((f) =>
      f.message.includes('Missing test command'),
    );
    if (testCommandFail) {
      add(
        'test command',
        usesNode
          ? 'Add a test script to package.json or a test target to your task runner'
          : 'Add a test target to your task runner (Makefile, justfile, Taskfile, or pyproject.toml)',
      );
    }
    const tcWarn = workflowCat.findings.some(
      (f) =>
        f.message.includes('Missing typecheck script') ||
        f.message.includes('Missing typecheck command'),
    );
    if (tcWarn) {
      add('typecheck script', 'Add typecheck script for agent validation');
    }
  }

  if (recommendations.length === 0 && missing.length > 0) {
    missing.slice(0, 5).forEach((m, i) => {
      recommendations.push(`${i + 1}. Address: ${m}`);
    });
  }

  void repoPath;
  return { missing, recommendations };
}

export function finalizeAuditResult(
  repoPath: string,
  categories: CategoryResult[],
  ecosystems?: readonly string[],
): AuditResult {
  const score = sumCategoryScores(categories);
  const { points, maxPoints } = sumCategoryPoints(categories);
  const { missing, recommendations } = buildMissingAndRecommendations(
    categories,
    repoPath,
    ecosystems,
  );

  return {
    repoPath,
    score,
    points,
    maxPoints,
    ...(ecosystems ? { ecosystems: [...ecosystems] } : {}),
    categories,
    missing,
    recommendations,
  };
}
