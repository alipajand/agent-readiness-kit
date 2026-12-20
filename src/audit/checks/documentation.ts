import path from 'node:path';
import { fileExists } from '../../fs/fileExists.js';
import { readRoot } from '../projectFiles.js';
import { detectEcosystems, type DetectedEcosystems } from '../ecosystems.js';
import {
  docsFolderOf,
  findChangelogs,
  findDocsFiles,
  findFileIgnoringCase,
  findReadme,
  projectRoots,
  withContent,
} from '../projectLayout.js';
import type { CategoryResult, Finding } from '../../types.js';

const MAX_SCORE = 10;

const README_QUALITY_KEYWORDS = [
  'install',
  'usage',
  'getting started',
  'setup',
  'development',
  'contributing',
  'license',
  'overview',
];

/** A docs/ tree with at least this many pages counts as documentation. */
const MIN_DOCS_PAGES = 3;
const DOCS_DIR_POINTS = 2;

export async function checkDocumentation(
  repoPath: string,
  detected?: DetectedEcosystems,
): Promise<CategoryResult> {
  const findings: Finding[] = [];
  let score = 0;
  const ecosystems = detected ?? (await detectEcosystems(repoPath));
  const roots = projectRoots(ecosystems);

  // README quality
  const readme = await findReadme(repoPath, ecosystems);
  const readmeRel = readme?.rel ?? 'README.md';
  const readmeContent = readme ? await readRoot(repoPath, readme.rel) : null;
  if (readmeContent) {
    const lower = readmeContent.toLowerCase();
    const keywordsFound = README_QUALITY_KEYWORDS.filter((kw) =>
      lower.includes(kw),
    );
    const lineCount = readmeContent.split('\n').length;

    if (keywordsFound.length >= 4 && lineCount >= 20) {
      score += 4;
      findings.push({
        status: 'pass',
        message: `${readmeRel} is well-structured (${lineCount} lines, ${keywordsFound.length} quality sections)`,
        files: [readmeRel],
      });
    } else if (keywordsFound.length >= 2 || lineCount >= 15) {
      score += 2;
      findings.push({
        status: 'warn',
        message: `${readmeRel} exists but could be more complete (${lineCount} lines, ${keywordsFound.length}/${README_QUALITY_KEYWORDS.length} quality sections)`,
        files: [readmeRel],
      });
    } else {
      score += 1;
      findings.push({
        status: 'warn',
        message: `${readmeRel} is minimal — add setup, usage, and development sections`,
        files: [readmeRel],
      });
    }
  } else {
    findings.push({ status: 'fail', message: 'README.md not found' });
  }

  // CHANGELOG or release notes
  const changelogs = await findChangelogs(repoPath);
  if (changelogs.length > 0) {
    score += 3;
    findings.push({
      status: 'pass',
      message: `CHANGELOG found: ${changelogs[0]}`,
      files: changelogs.slice(0, 5),
    });
  } else {
    findings.push({ status: 'warn', message: 'No CHANGELOG.md found' });
  }

  // CONTRIBUTING
  // Matched in any case (`Contributing.md`), on every platform.
  const foundContributing = await findFileIgnoringCase(repoPath, [
    'CONTRIBUTING.md',
    'CONTRIBUTING.rst',
    'docs/CONTRIBUTING.md',
    '.github/CONTRIBUTING.md',
  ]);
  if (foundContributing) {
    score += 2;
    findings.push({
      status: 'pass',
      message: `CONTRIBUTING guide found: ${foundContributing}`,
      files: [foundContributing],
    });
  } else {
    findings.push({ status: 'warn', message: 'No CONTRIBUTING.md found' });
  }

  // CODE_OF_CONDUCT
  const cocPaths = ['CODE_OF_CONDUCT.md', '.github/CODE_OF_CONDUCT.md'];
  for (const rel of cocPaths) {
    if (await fileExists(path.join(repoPath, rel))) {
      score += 1;
      findings.push({
        status: 'pass',
        message: `Code of conduct found: ${rel}`,
        files: [rel],
      });
      break;
    }
  }

  // Pages under docs/ (or a project folder's docs/)
  // Only pages with content count, so empty placeholder files earn nothing.
  const { files: docsPages, truncated } = await withContent(
    repoPath,
    await findDocsFiles(repoPath, roots),
  );
  // The threshold applies to each docs tree, so one page in each of three
  // project folders does not count as documentation.
  const pagesPerTree = new Map<string, number>();
  for (const page of docsPages) {
    const tree = docsFolderOf(page);
    pagesPerTree.set(tree, (pagesPerTree.get(tree) ?? 0) + 1);
  }
  if ([...pagesPerTree.values()].some((n) => n >= MIN_DOCS_PAGES)) {
    score += DOCS_DIR_POINTS;
    const dirs = [...pagesPerTree.keys()];
    findings.push({
      status: 'pass',
      message: `Documentation pages: ${docsPages.length}${truncated ? '+' : ''} in ${dirs.map((d) => `${d}/`).join(', ')}`,
      files: dirs.slice(0, 5),
    });
  }

  score = Math.min(MAX_SCORE, score);

  if (score === 0) {
    findings.push({
      status: 'fail',
      message: 'No documentation files detected',
    });
  }

  return {
    id: 'documentation',
    label: 'Documentation coverage',
    score,
    maxScore: MAX_SCORE,
    findings,
  };
}
