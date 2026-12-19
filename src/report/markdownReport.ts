import type { AuditResult } from '../types.js';
import { describeEcosystems } from '../audit/ecosystems.js';
import { codeSpan, escapeMarkdown } from './safeText.js';
import { categoriesWithGaps } from '../audit/scoring.js';

export function formatMarkdownReport(result: AuditResult): string {
  const timestamp = new Date().toISOString();
  const lines: string[] = [];

  lines.push('# Agent Readiness Report');
  lines.push('');
  lines.push(`**Repository:** ${codeSpan(result.repoPath)}`);
  lines.push(`**Score:** ${result.score} / 100`);
  if (result.points !== undefined && result.maxPoints !== undefined) {
    lines.push(
      `**Points:** ${result.points} / ${result.maxPoints} (the score is this total capped at 100)`,
    );
    const gaps = categoriesWithGaps(result.categories);
    if (result.score === 100 && gaps.length > 0) {
      lines.push(
        `**Below maximum:** ${gaps
          .map((c) => `${escapeMarkdown(c.label)} ${c.score}/${c.maxScore}`)
          .join(', ')}`,
      );
    }
  }
  if (result.ecosystems) {
    lines.push(
      `**Ecosystems:** ${escapeMarkdown(describeEcosystems(result.ecosystems))}`,
    );
  }
  lines.push(`**Generated:** ${timestamp}`);
  lines.push('');

  lines.push('## Category scores');
  lines.push('');
  lines.push('| Category | Score | Max |');
  lines.push('| --- | ---: | ---: |');
  for (const cat of result.categories) {
    lines.push(
      `| ${escapeMarkdown(cat.label)} | ${cat.score} | ${cat.maxScore} |`,
    );
  }
  lines.push('');

  lines.push('## Findings');
  lines.push('');
  for (const cat of result.categories) {
    lines.push(
      `### ${escapeMarkdown(cat.label)} (${cat.score}/${cat.maxScore})`,
    );
    lines.push('');
    for (const f of cat.findings) {
      const icon =
        f.status === 'pass' ? '✅' : f.status === 'warn' ? '⚠️' : '❌';
      lines.push(`- ${icon} ${escapeMarkdown(f.message)}`);
      if (f.files?.length) {
        lines.push(`  - Files: ${f.files.map((x) => codeSpan(x)).join(', ')}`);
      }
    }
    lines.push('');
  }

  lines.push('## Missing items');
  lines.push('');
  if (result.missing.length === 0) {
    lines.push('_None flagged._');
  } else {
    for (const m of result.missing) {
      lines.push(`- ${escapeMarkdown(m)}`);
    }
  }
  lines.push('');

  lines.push('## Recommended next actions');
  lines.push('');
  if (result.recommendations.length === 0) {
    lines.push('1. Review category findings and tighten agent boundaries.');
  } else {
    result.recommendations.forEach((rec, i) => {
      const text = rec.replace(/^\d+\.\s*/, '').trim();
      lines.push(`${i + 1}. ${escapeMarkdown(text)}`);
    });
  }
  lines.push('');

  return lines.join('\n');
}
