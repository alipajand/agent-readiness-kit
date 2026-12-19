import { describe, it, expect } from 'vitest';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { checkWorkflow } from '../src/audit/checks/workflow.js';
import { formatMarkdownReport } from '../src/report/markdownReport.js';
import { codeSpan } from '../src/report/safeText.js';
import type { AuditResult } from '../src/types.js';

const sampleResult: AuditResult = {
  repoPath: '/tmp/sample',
  score: 42,
  categories: [
    {
      id: 'agent-instructions',
      label: 'Agent instructions',
      score: 0,
      maxScore: 20,
      findings: [{ status: 'fail', message: 'AGENTS.md not found' }],
    },
  ],
  missing: ['AGENTS.md'],
  recommendations: ['Add AGENTS.md', 'Add docs/ARCHITECTURE.md'],
};

describe('markdownReport', () => {
  it('includes title, score, table, and timestamp', () => {
    const md = formatMarkdownReport(sampleResult);
    expect(md).toContain('# Agent Readiness Report');
    expect(md).toContain('42 / 100');
    expect(md).toContain('| Category | Score | Max |');
    expect(md).toContain('AGENTS.md not found');
    expect(md).toContain('## Recommended next actions');
    expect(md).toMatch(/Generated:\*\* \d{4}-\d{2}-\d{2}T/);
  });

  it('renders recommendations as an ordered list without bullet prefixes', () => {
    const md = formatMarkdownReport(sampleResult);
    const section = md.split('## Recommended next actions')[1] ?? '';
    expect(section).toContain('1. Add AGENTS.md');
    expect(section).toContain('2. Add docs/ARCHITECTURE.md');
    expect(section).not.toMatch(/^\s*-\s*1\./m);
  });

  it('renders a script name with 200000 backtick runs without overflowing the stack', async () => {
    const name = 'typecheck:' + '`x'.repeat(200000);
    const repoPath = await mkdtemp(path.join(tmpdir(), 'ark-md-backticks-'));
    try {
      await writeFile(
        path.join(repoPath, 'package.json'),
        JSON.stringify({ scripts: { [name]: 'tsc --noEmit' } }),
      );
      const workflow = await checkWorkflow(repoPath);
      // The finding keeps the actual script name.
      expect(workflow.findings[0].files).toEqual([
        `package.json#scripts.${name}`,
      ]);

      const md = formatMarkdownReport({
        ...sampleResult,
        categories: [workflow],
      });
      // Every run is one backtick long, so a two-backtick fence encloses it.
      expect(md).toContain(`\`\`package.json#scripts.${name}\`\``);
    } finally {
      await rm(repoPath, { recursive: true, force: true });
    }
  });

  it('fences a code span with one more backtick than its longest run', () => {
    expect(codeSpan('a``b`c')).toBe('```a``b`c```');
    expect(codeSpan('plain')).toBe('`plain`');
    expect(codeSpan('`x')).toBe('`` `x ``');
  });
});
