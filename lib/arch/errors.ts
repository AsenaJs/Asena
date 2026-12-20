import type { ArchViolation } from './types';

/** A single problem discovered while loading an architecture project. */
export interface ArchLoadIssue {
  file: string | null;
  line?: number | null;
  message: string;
}

const formatLoadIssues = (issues: readonly ArchLoadIssue[]): string => {
  const header = `Failed to load architecture project (${issues.length} ${issues.length === 1 ? 'problem' : 'problems'}):`;
  const lines = issues.map((issue) => {
    const location =
      issue.file !== null ? (issue.line != null ? `${issue.file}:${issue.line}` : issue.file) : '<project>';

    return `  - ${location}: ${issue.message}`;
  });

  return `${header}\n${lines.join('\n')}`;
};

/** Error thrown by {@link loadArchProject} when one or more project loading problems occur. */
export class ArchLoadError extends Error {
  public readonly issues: readonly ArchLoadIssue[];

  public constructor(issues: readonly ArchLoadIssue[]) {
    super(formatLoadIssues(issues));
    this.name = 'ArchLoadError';
    this.issues = issues;
  }
}

/** Error thrown by `rule.verify()` or `project.verify(rules)` when one or more architecture rules fail. */
export class ArchRuleError extends Error {
  public readonly violations: readonly ArchViolation[];

  public constructor(message: string, violations: readonly ArchViolation[]) {
    super(message);
    this.name = 'ArchRuleError';
    this.violations = violations;
  }
}
