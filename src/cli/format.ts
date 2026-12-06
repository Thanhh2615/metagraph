import type { ValidationIssue } from '../registry/validator.js';
import type { ManifestDiffReport } from './manifest-diff.js';

function appendDocIdLines(lines: string[], report: ManifestDiffReport): void {
  if (report.changedDocIds.length === 0) return;
  lines.push('', 'Changed docIds:');
  for (const item of report.changedDocIds) {
    lines.push(`  - ${item.key} (${item.friendlyName}): ${item.before ?? '<none>'} -> ${item.after}`);
  }
}

function appendFlagLines(lines: string[], report: ManifestDiffReport): void {
  if (report.changedFlags.length === 0) return;
  lines.push('', 'Changed flags:');
  for (const entry of report.changedFlags) {
    lines.push(`  - ${entry.key}:`);
    for (const change of entry.changes) {
      lines.push(`      ${change.flag}: ${String(change.before)} -> ${String(change.after)}`);
    }
  }
}

function appendArgLines(lines: string[], report: ManifestDiffReport): void {
  if (report.changedArgs.length === 0) return;
  lines.push('', 'Changed arguments:');
  for (const item of report.changedArgs) {
    const added = item.added.length > 0 ? ` +[${item.added.join(', ')}]` : '';
    const removed = item.removed.length > 0 ? ` -[${item.removed.join(', ')}]` : '';
    lines.push(`  - ${item.key}:${added}${removed}`);
  }
}

function appendUnmappedLines(lines: string[], report: ManifestDiffReport): void {
  if (report.unmappedOperations.length === 0) return;
  lines.push('', 'Unmapped operations:');
  for (const key of report.unmappedOperations) {
    lines.push(`  - ${key}`);
  }
}

/** Formats a `ManifestDiffReport` as indented JSON or human-readable summary text. */
export function formatDiffReport(report: ManifestDiffReport, asJson = false): string {
  if (asJson) return JSON.stringify(report, null, 2);
  const lines = [
    'Manifest Diff Summary:',
    `  Changed docIds: ${report.changedDocIds.length}`,
    `  Changed flags: ${report.changedFlags.length}`,
    `  Changed arguments: ${report.changedArgs.length}`,
    `  Unmapped operations: ${report.unmappedOperations.length}`,
    `  Unchanged operations: ${report.unchangedCount}`,
  ];
  appendDocIdLines(lines, report);
  appendFlagLines(lines, report);
  appendArgLines(lines, report);
  appendUnmappedLines(lines, report);
  return lines.join('\n');
}

/** Formats a registry validation summary and issue diagnostics. */
export function formatValidationReport(
  dirPath: string,
  operationCount: number,
  issues: readonly ValidationIssue[],
): string {
  const errorCount = issues.filter((issue) => issue.severity === 'error').length;
  const warningCount = issues.filter((issue) => issue.severity === 'warning').length;
  const lines = [
    `Validated ${dirPath}: ${operationCount} operations, ${errorCount} error(s), ${warningCount} warning(s)`,
  ];
  for (const issue of issues) {
    lines.push(`  [${issue.severity.toUpperCase()}] ${issue.path}: ${issue.message}`);
  }
  return lines.join('\n');
}

/** Returns CLI command usage instructions. */
export function formatUsage(): string {
  return [
    'Usage:',
    '  metagraph harvest --har <file> [--base <registryDir>] --out <file>',
    '  metagraph harvest --bundle <dir> [--base <registryDir>] --out <file>',
    '  metagraph diff --base <registryDir> --candidate <file> [--json]',
    '  metagraph validate <registryDir>',
    '  metagraph --help',
  ].join('\n');
}
