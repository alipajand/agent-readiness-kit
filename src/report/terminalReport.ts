import pc from 'picocolors';
import type { AuditResult } from '../types.js';
import { toSafeText } from './safeText.js';
import { describeEcosystems } from '../audit/ecosystems.js';
import { categoriesWithGaps } from '../audit/scoring.js';

export function formatTerminalReport(
  result: AuditResult,
  scoreDelta?: number | null,
): string {
  const lines: string[] = [];

  lines.push(pc.bold(`Repository: ${toSafeText(result.repoPath)}`));
  lines.push('');

  let deltaStr = '';
  if (scoreDelta != null && scoreDelta !== 0) {
    const sign = scoreDelta > 0 ? '+' : '';
    const col = scoreDelta > 0 ? pc.green : pc.red;
    deltaStr = `  ${col(`(${sign}${scoreDelta} since last run)`)}`;
  } else if (scoreDelta === 0) {
    deltaStr = `  ${pc.dim('(no change since last run)')}`;
  }

  lines.push(
    pc.bold(
      `Agent Readiness Score: ${pc.cyan(String(result.score))} / 100${deltaStr}`,
    ),
  );
  for (const line of pointsSummary(result)) lines.push(pc.dim(line));
  if (result.ecosystems) {
    lines.push(
      pc.dim(
        `Ecosystems: ${toSafeText(describeEcosystems(result.ecosystems))}`,
      ),
    );
  }

  lines.push('');
  lines.push(pc.bold('Category scores:'));
  for (const cat of result.categories) {
    lines.push(`  ${toSafeText(cat.label)}: ${cat.score}/${cat.maxScore}`);
  }

  const strong: string[] = [];
  const missingDisplay: string[] = [];

  for (const cat of result.categories) {
    for (const f of cat.findings) {
      if (f.status === 'pass') {
        strong.push(f.message);
      }
      if (f.status === 'fail') {
        missingDisplay.push(f.message);
      }
    }
  }

  for (const m of result.missing) {
    if (!missingDisplay.some((d) => d.includes(m))) {
      missingDisplay.push(m);
    }
  }

  lines.push('');
  lines.push(pc.bold('Strong:'));
  const uniqueStrong = [...new Set(strong)].slice(0, 8);
  if (uniqueStrong.length === 0) {
    lines.push(`  ${pc.dim('(none yet)')}`);
  } else {
    for (const s of uniqueStrong) {
      lines.push(`  ${pc.green('✓')} ${toSafeText(s)}`);
    }
  }

  lines.push('');
  lines.push(pc.bold('Missing:'));
  if (result.missing.length === 0 && missingDisplay.length === 0) {
    lines.push(`  ${pc.dim('(none flagged)')}`);
  } else {
    for (const m of result.missing) {
      lines.push(`  ${pc.red('✗')} ${toSafeText(m)}`);
    }
    for (const d of missingDisplay.slice(0, 5)) {
      if (!result.missing.includes(d)) {
        lines.push(`  ${pc.red('✗')} ${toSafeText(d)}`);
      }
    }
  }

  lines.push('');
  lines.push(pc.bold('Recommended next actions:'));
  if (result.recommendations.length === 0) {
    lines.push(
      `  ${pc.dim('1. Continue refining agent docs and safety boundaries')}`,
    );
  } else {
    result.recommendations.forEach((rec, i) => {
      const text = rec.match(/^\d+\./) ? rec : `${i + 1}. ${rec}`;
      lines.push(`  ${toSafeText(text)}`);
    });
  }

  return lines.join('\n');
}

/**
 * Lines under the headline score: the uncapped point total, and when the
 * capped score is 100 the categories that still have gaps (#61).
 */
export function pointsSummary(result: AuditResult): string[] {
  if (result.points === undefined || result.maxPoints === undefined) return [];
  const lines = [
    `Points: ${result.points} / ${result.maxPoints} (the score is this total capped at 100)`,
  ];
  if (result.score === 100) {
    const gaps = categoriesWithGaps(result.categories);
    if (gaps.length > 0) {
      lines.push(
        `Below maximum: ${gaps
          .map((c) => `${toSafeText(c.label)} ${c.score}/${c.maxScore}`)
          .join(', ')}`,
      );
    }
  }
  return lines;
}
