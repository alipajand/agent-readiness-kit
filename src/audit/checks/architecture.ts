import path from 'node:path';
import { dirExists } from '../../fs/fileExists.js';
import {
  containsPlaceholderContent,
  PLACEHOLDER_WARNING,
} from '../placeholderDetection.js';
import { readRoot, readRootJson } from '../projectFiles.js';
import { findWorkspaceConfig } from './dependencies.js';
import { detectEcosystems, type DetectedEcosystems } from '../ecosystems.js';
import {
  describeReadme,
  findArchitectureDocs,
  findDecisionRecords,
  findReadme,
  projectRoots,
} from '../projectLayout.js';
import type { CategoryResult, Finding } from '../../types.js';

const MAX_SCORE = 15;

type PackageJson = {
  workspaces?: string[] | { packages?: string[] };
};

export async function checkArchitecture(
  repoPath: string,
  detected?: DetectedEcosystems,
): Promise<CategoryResult> {
  const findings: Finding[] = [];
  let score = 0;
  const ecosystems = detected ?? (await detectEcosystems(repoPath));
  const roots = projectRoots(ecosystems);

  const readme = await findReadme(repoPath, ecosystems);
  if (readme) {
    score += 5;
    findings.push({
      status: 'pass',
      message: describeReadme(readme),
      files: [readme.rel],
    });
  } else {
    findings.push({
      status: 'fail',
      message: 'README.md not found (required for >5 points)',
    });
  }

  let hasArchDoc = false;
  const archDocs = await findArchitectureDocs(repoPath, roots);
  const archDocRel = archDocs[0] ?? null;
  if (archDocRel) {
    hasArchDoc = true;
    findings.push({
      status: 'pass',
      message: `Architecture doc: ${archDocRel}`,
      files: archDocs.slice(0, 5),
    });
  }

  if (
    archDocRel &&
    containsPlaceholderContent((await readRoot(repoPath, archDocRel)) ?? '')
  ) {
    findings.push({
      status: 'warn',
      message: `${PLACEHOLDER_WARNING} (${archDocRel})`,
      files: [archDocRel],
    });
  }

  // An empty docs/adr or docs/decisions folder still counts, as before.
  const decisions = await findDecisionRecords(repoPath, roots);
  for (const rel of ['docs/adr', 'docs/decisions']) {
    if (
      !decisions.includes(rel) &&
      (await dirExists(path.join(repoPath, rel)))
    ) {
      decisions.unshift(rel);
    }
  }
  if (decisions.length > 0) {
    hasArchDoc = true;
    findings.push({
      status: 'pass',
      message: /\.(?:md|mdx|rst)$/.test(decisions[0])
        ? `Decision record: ${decisions[0]}`
        : `ADR/decisions directory: ${decisions[0]}`,
      files: decisions.slice(0, 5),
    });
  }

  if (hasArchDoc) {
    score += 7;
  } else {
    findings.push({
      status: 'fail',
      message: 'No architecture doc or ADR directory (required for >10 points)',
    });
  }

  const appsDir = path.join(repoPath, 'apps');
  const packagesDir = path.join(repoPath, 'packages');
  const hasApps = await dirExists(appsDir);
  const hasPackages = await dirExists(packagesDir);

  const pkg = await readRootJson<PackageJson>(repoPath, 'package.json');
  const hasWorkspaces =
    pkg?.workspaces !== undefined &&
    (Array.isArray(pkg.workspaces) ? pkg.workspaces.length > 0 : true);

  if (hasApps && hasPackages) {
    score = Math.min(MAX_SCORE, score + 3);
    findings.push({
      status: 'pass',
      message: 'Monorepo layout: apps/ and packages/ directories',
      files: ['apps/', 'packages/'],
    });
  } else if (hasWorkspaces) {
    score = Math.min(MAX_SCORE, score + 2);
    findings.push({
      status: 'pass',
      message: 'pnpm/npm workspace configured in package.json',
    });
  } else {
    const workspace = await findWorkspaceConfig(repoPath);
    if (workspace) {
      score = Math.min(MAX_SCORE, score + 2);
      findings.push({
        status: 'pass',
        message: `Workspace configured: ${workspace}`,
        files: [workspace.split(' ')[0]],
      });
    }
  }

  score = Math.min(MAX_SCORE, score);

  if (score >= 12) {
    findings.push({
      status: 'pass',
      message: `Architecture clarity score: ${score}/${MAX_SCORE}`,
    });
  } else if (score > 0) {
    findings.push({
      status: 'warn',
      message: `Partial architecture clarity: ${score}/${MAX_SCORE}`,
    });
  }

  return {
    id: 'architecture',
    label: 'Project architecture clarity',
    score,
    maxScore: MAX_SCORE,
    findings,
  };
}
