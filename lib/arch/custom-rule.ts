import type { ArchProjectData } from './internal';
import { createRule } from './rule';
import { getSelectionDescription, methodSubject, routeSubject } from './selections';
import type { ArchFinding, ArchRule, ArchSubject, ArchViolation, BaseSelection } from './types';

type SubjectLocation = Pick<ArchViolation, 'subject' | 'file' | 'line'>;

const locateSubject = (item: ArchSubject): SubjectLocation => {
  if ('httpMethod' in item) {
    return { subject: routeSubject(item), file: item.controller.file, line: item.line ?? item.controller.line };
  }

  if ('component' in item) {
    return { subject: methodSubject(item), file: item.component.file, line: item.line ?? item.component.line };
  }

  if ('path' in item) {
    return { subject: item.path, file: item.path, line: 1 };
  }

  return { subject: item.name, file: item.file, line: item.line };
};

const toViolation = (description: string, location: SubjectLocation, finding: ArchFinding): ArchViolation => {
  if (typeof finding?.message !== 'string') {
    throw new TypeError(
      `Rule '${description}' returned an invalid finding for '${location.subject}': a check must synchronously return nothing, a finding with a message, or an array of findings`,
    );
  }

  const inheritedLine = finding.file === undefined ? location.line : null;

  return {
    rule: description,
    subject: location.subject,
    message: finding.message,
    file: finding.file ?? location.file,
    line: finding.line ?? inheritedLine,
    key: `${location.subject}:${finding.key ?? finding.message}`,
    ...(finding.help ? { help: finding.help } : {}),
  };
};

/**
 * Creates a rule that runs `check` on every subject of `selection`.
 *
 * @param data - Project data
 * @param description - Rule title
 * @param selection - Subjects to check
 * @param check - Returns what is wrong with one subject
 * @returns Immutable architecture rule
 */
export const createCustomRule = <T extends ArchSubject>(
  data: ArchProjectData,
  description: string,
  selection: BaseSelection<T, unknown>,
  check: (subject: T) => ArchFinding | readonly ArchFinding[] | null | undefined,
): ArchRule =>
  createRule({
    root: data.root,
    baselineDir: data.baselineDir,
    description,
    allowEmptySelection: false,
    ignores: [],
    evaluate: (ruleDescription) => {
      const subjects = selection.toArray();

      return {
        emptySelection: subjects.length === 0,
        selectionDescription: getSelectionDescription(selection, 'selection'),
        violations: subjects.flatMap((subject) => {
          const location = locateSubject(subject);

          return [check(subject) ?? []]
            .flat()
            .map((finding: ArchFinding) => toViolation(ruleDescription, location, finding));
        }),
      };
    },
  });
