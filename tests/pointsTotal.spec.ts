import { describe, it, expect } from 'vitest';
import { finalizeAuditResult } from '../src/audit/scoring.js';
import { toAuditJson } from '../src/report/jsonReport.js';
import { formatTerminalReport } from '../src/report/terminalReport.js';
import { formatMarkdownReport } from '../src/report/markdownReport.js';
import { formatHtmlReport } from '../src/report/htmlReport.js';
import { formatSarifReport } from '../src/report/sarifReport.js';
import type { AuditResult, CategoryResult } from '../src/types.js';

// #61: category maxima add up to 150, so a repository with real gaps can
// reach the capped score of 100. The uncapped totals must stay visible.

function cat(id: string, label: string, score: number, maxScore: number) {
  return { id, label, score, maxScore, findings: [] } as CategoryResult;
}

const saturated = [
  cat('agent-instructions', 'Agent instructions', 20, 20),
  cat('architecture', 'Project architecture clarity', 15, 15),
  cat('workflow', 'Developer workflow clarity', 15, 15),
  cat('testing', 'Testing and validation', 15, 15),
  cat('safety', 'Safety boundaries', 15, 15),
  cat('navigability', 'Codebase navigability', 10, 10),
  cat('prompt-assets', 'Prompt assets', 0, 10),
  cat('dependencies', 'Dependency hygiene', 10, 10),
  cat('code-style', 'Code style tooling', 10, 10),
  cat('documentation', 'Documentation coverage', 2, 10),
  cat('git-hygiene', 'Git hygiene', 10, 10),
  cat('containerization', 'Containerization', 3, 5),
  cat('ide-config', 'IDE configuration', 3, 5),
];

describe('uncapped point totals (#61)', () => {
  it('keeps score capped at 100 and reports points and maxPoints', () => {
    const result = finalizeAuditResult('/repo', saturated);
    expect(result.score).toBe(100);
    expect(result.points).toBe(128);
    expect(result.maxPoints).toBe(150);
  });

  it('adds points and maxPoints to JSON and SARIF without changing score', () => {
    const result = finalizeAuditResult('/repo', saturated);
    const json = toAuditJson(result);
    expect(json).toMatchObject({ score: 100, points: 128, maxPoints: 150 });
    const sarif = JSON.parse(formatSarifReport(result));
    expect(sarif.runs[0].properties).toMatchObject({
      score: 100,
      points: 128,
      maxPoints: 150,
    });
  });

  it('omits the new fields for results built without them', () => {
    const legacy: AuditResult = {
      repoPath: '/repo',
      score: 100,
      categories: saturated,
      missing: [],
      recommendations: [],
    };
    expect('points' in toAuditJson(legacy)).toBe(false);
    expect(formatTerminalReport(legacy)).not.toContain('Points:');
  });

  it('lists categories below maximum in terminal and Markdown at 100', () => {
    const result = finalizeAuditResult('/repo', saturated);
    const terminal = formatTerminalReport(result);
    expect(terminal).toContain(
      'Points: 128 / 150 (the score is this total capped at 100)',
    );
    expect(terminal).toContain(
      'Below maximum: Prompt assets 0/10, Documentation coverage 2/10, Containerization 3/5, IDE configuration 3/5',
    );
    const markdown = formatMarkdownReport(result);
    expect(markdown).toContain('**Points:** 128 / 150');
    expect(markdown).toContain(
      '**Below maximum:** Prompt assets 0/10, Documentation coverage 2/10',
    );
    const html = formatHtmlReport(result);
    expect(html).toContain('128 / 150 points');
    expect(html).toContain('Below maximum: Prompt assets 0/10');
  });

  it('shows points but no gap list below 100, where the score already shows gaps', () => {
    const low = saturated.map((c) => ({ ...c, score: 0 }));
    const result = finalizeAuditResult('/repo', low);
    const terminal = formatTerminalReport(result);
    expect(terminal).toContain('Points: 0 / 150');
    expect(terminal).not.toContain('Below maximum');
  });
});
