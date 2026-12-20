import { ArchRuleError } from './errors';
import type { ArchRule, ArchViolation } from './types';

/** Ignore clause registered via `rule.ignoring(subject, reason)`. */
export interface RuleIgnoreEntry {
  matcher: string | RegExp;
  reason: string;
}

/** Raw evaluation result returned by a rule's internal evaluator. */
export interface RuleEvaluation {
  emptySelection: boolean;
  selectionDescription: string;
  violations: readonly ArchViolation[];
}

/** Hook invoked when a rule has `.freeze(id)` applied (wired in WP5 baseline module). */
export type BaselineEvaluator = (
  root: string,
  baselineDir: string,
  baselineId: string,
  ruleDescription: string,
  violations: readonly ArchViolation[],
) => readonly ArchViolation[];

let baselineEvaluator: BaselineEvaluator | null = null;

/**
 * Registers the baseline evaluator used by `rule.freeze(id)`.
 * @internal
 */
export const registerBaselineEvaluator = (evaluator: BaselineEvaluator): void => {
  baselineEvaluator = evaluator;
};

const VALID_BASELINE_ID = /^[a-z0-9-]+$/;

const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const sortViolations = (violations: readonly ArchViolation[]): ArchViolation[] =>
  [...violations].sort(
    (a, b) =>
      byText(a.rule, b.rule) ||
      byText(a.file ?? '', b.file ?? '') ||
      (a.line ?? 0) - (b.line ?? 0) ||
      byText(a.subject, b.subject) ||
      byText(a.key, b.key),
  );

const matchesIgnoreSubject = (subject: string, matcher: string | RegExp): boolean => {
  if (matcher instanceof RegExp) {
    return subject.search(matcher) !== -1;
  }

  if (matcher.includes('*') || matcher.includes('?') || matcher.includes('{')) {
    return new Bun.Glob(matcher).match(subject);
  }

  return subject === matcher;
};

/**
 * Formats violations for a single rule into stable plain-text output.
 *
 * @param ruleDescription - Rule title
 * @param reason - Optional `.because(...)` rationale
 * @param violations - Violations belonging to this rule
 * @returns Plain-text diagnostic report
 */
export const formatRuleFailure = (
  ruleDescription: string,
  reason: string | undefined,
  violations: readonly ArchViolation[],
): string => {
  const lines: string[] = [`Architecture rule violated: ${ruleDescription}`];

  if (reason) {
    lines.push(`  because ${reason}`);
  }

  lines.push('');

  for (const violation of violations) {
    lines.push(`  ${violation.message}`);

    if (violation.file !== null) {
      const loc = violation.line !== null ? `${violation.file}:${violation.line}` : violation.file;

      lines.push(`    ${loc}`);
    }

    if (violation.help) {
      lines.push(`    help: ${violation.help}`);
    }
  }

  lines.push('');
  lines.push(`${violations.length} ${violations.length === 1 ? 'violation' : 'violations'}`);

  return lines.join('\n');
};

interface RuleConfig {
  root: string;
  baselineDir: string;
  description: string;
  reason?: string;
  allowEmptySelection: boolean;
  ignores: readonly RuleIgnoreEntry[];
  baselineId?: string;
  evaluate: (ruleDescription: string) => RuleEvaluation;
}

/** Internal rule extension carrying metadata used by `project.verify(rules)`. */
export interface InternalArchRule extends ArchRule {
  readonly description: string;
  readonly reason: string | undefined;
}

/**
 * Constructs an immutable synchronous {@link ArchRule}.
 *
 * @param config - Rule evaluation configuration
 * @returns Immutable architecture rule
 */
export const createRule = (config: RuleConfig): InternalArchRule => {
  const check = (): readonly ArchViolation[] => {
    const evaluated = config.evaluate(config.description);
    const selectionProblems: ArchViolation[] = [];
    let raw: ArchViolation[] = evaluated.violations.map((v) => ({ ...v, rule: config.description }));

    if (evaluated.emptySelection && !config.allowEmptySelection) {
      selectionProblems.push({
        rule: config.description,
        subject: '<empty selection>',
        message: `selection '${evaluated.selectionDescription}' matched no items (call .allowEmpty() if an empty selection is expected)`,
        file: null,
        line: null,
        key: `empty-selection:${config.description}`,
      });
    }

    if (config.ignores.length > 0) {
      const matchedIgnoreIndices = new Set<number>();
      const kept: ArchViolation[] = [];

      for (const violation of raw) {
        let suppressed = false;

        for (let idx = 0; idx < config.ignores.length; idx += 1) {
          if (matchesIgnoreSubject(violation.subject, config.ignores[idx].matcher)) {
            matchedIgnoreIndices.add(idx);
            suppressed = true;
          }
        }

        if (!suppressed) {
          kept.push(violation);
        }
      }

      for (let idx = 0; idx < config.ignores.length; idx += 1) {
        if (!matchedIgnoreIndices.has(idx)) {
          const entry = config.ignores[idx];
          const label = entry.matcher instanceof RegExp ? entry.matcher.toString() : `'${entry.matcher}'`;

          selectionProblems.push({
            rule: config.description,
            subject: entry.matcher instanceof RegExp ? entry.matcher.toString() : entry.matcher,
            message: `unmatched ignoring(${label}) entry (reason: ${entry.reason})`,
            file: null,
            line: null,
            key: `unmatched-ignore:${label}`,
            help: 'remove the stale .ignoring(...) entry or update its subject pattern',
          });
        }
      }

      raw = kept;
    }

    const sorted = sortViolations([...selectionProblems, ...raw]);

    if (config.baselineId !== undefined && selectionProblems.length === 0) {
      if (!baselineEvaluator) {
        throw new Error('Baseline evaluator is not initialized');
      }

      return sortViolations(
        baselineEvaluator(config.root, config.baselineDir, config.baselineId, config.description, sorted),
      );
    }

    return sorted;
  };

  const rule: InternalArchRule = {
    description: config.description,
    reason: config.reason,
    because: (reason: string) => createRule({ ...config, reason }),
    as: (description: string) => createRule({ ...config, description }),
    ignoring: (subject: string | RegExp, reason: string) =>
      createRule({
        ...config,
        ignores: [...config.ignores, { matcher: subject, reason }],
      }),
    allowEmpty: () => createRule({ ...config, allowEmptySelection: true }),
    freeze: (id: string) => {
      if (!VALID_BASELINE_ID.test(id)) {
        throw new Error(`Invalid baseline id '${id}': must match /^[a-z0-9-]+$/`);
      }

      return createRule({ ...config, baselineId: id });
    },
    check,
    verify: () => {
      const violations = check();

      if (violations.length > 0) {
        throw new ArchRuleError(formatRuleFailure(config.description, config.reason, violations), violations);
      }
    },
  };

  return rule;
};

/**
 * Evaluates all given rules and throws a single {@link ArchRuleError} aggregating
 * every failing rule if any rule produces violations.
 *
 * @param rules - Rules to verify
 */
export const verifyRules = (rules: readonly ArchRule[]): void => {
  const sections: string[] = [];
  const allViolations: ArchViolation[] = [];

  for (const rule of rules) {
    const violations = rule.check();

    if (violations.length > 0) {
      const internal = rule as Partial<InternalArchRule>;
      const description = internal.description ?? violations[0].rule;

      sections.push(formatRuleFailure(description, internal.reason, violations));
      allViolations.push(...violations);
    }
  }

  if (allViolations.length > 0) {
    const message =
      sections.length === 1
        ? sections[0]
        : `${sections.join('\n\n')}\n\nTotal: ${allViolations.length} ${allViolations.length === 1 ? 'violation' : 'violations'} across ${sections.length} rules`;

    throw new ArchRuleError(message, allViolations);
  }
};
