import * as fs from 'node:fs';
import * as path from 'node:path';
import { registerBaselineEvaluator } from './rule';
import type { ArchViolation } from './types';

const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const isTruthyEnv = (value: string | undefined): boolean => Boolean(value) && value !== 'false' && value !== '0';

const writeBaselineFile = (filePath: string, keys: readonly string[]): void => {
  const sortedUnique = [...new Set(keys)].sort(byText);

  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `${JSON.stringify(sortedUnique, null, 2)}\n`, 'utf-8');
};

const readBaselineFile = (filePath: string): string[] => {
  const raw = fs.readFileSync(filePath, 'utf-8');
  const parsed: unknown = JSON.parse(raw);

  if (!Array.isArray(parsed) || !parsed.every((item) => typeof item === 'string')) {
    throw new Error(`Invalid baseline file '${filePath}': expected a JSON array of strings`);
  }

  return parsed;
};

/**
 * Applies baseline freezing logic for `rule.freeze(id)`:
 * - Never writes to disk when `CI` is set.
 * - With `ASENA_ARCH_UPDATE_BASELINE=1` outside CI, creates or updates the baseline file and passes.
 * - Fails on missing baseline file or new violations with an update hint.
 * - Shrinks the baseline automatically outside CI when stored violations disappear; fails as stale in CI.
 *
 * @param root - Project root directory
 * @param baselineDir - Baseline directory relative to `root`
 * @param baselineId - Baseline identifier matching `[a-z0-9-]+`
 * @param ruleDescription - Rule display description
 * @param violations - Current rule violations
 * @returns Effective violations after applying baseline policy
 */
export const evaluateBaseline = (
  root: string,
  baselineDir: string,
  baselineId: string,
  ruleDescription: string,
  violations: readonly ArchViolation[],
): readonly ArchViolation[] => {
  const isCI = isTruthyEnv(process.env['CI']);
  const updateRequested = isTruthyEnv(process.env['ASENA_ARCH_UPDATE_BASELINE']);
  const relPath = path.posix.join(baselineDir.split(path.sep).join('/'), `${baselineId}.json`);
  const absPath = path.resolve(root, baselineDir, `${baselineId}.json`);

  if (updateRequested && !isCI) {
    writeBaselineFile(
      absPath,
      violations.map((v) => v.key),
    );
    return [];
  }

  if (!fs.existsSync(absPath)) {
    const hint = `run with ASENA_ARCH_UPDATE_BASELINE=1 to create '${relPath}'`;

    if (violations.length === 0) {
      return [
        {
          rule: ruleDescription,
          subject: relPath,
          message: `baseline file '${relPath}' does not exist`,
          file: relPath,
          line: null,
          key: `baseline-missing:${baselineId}`,
          help: hint,
        },
      ];
    }

    return violations.map((v) => ({
      ...v,
      help: v.help ? `${v.help}; ${hint}` : hint,
    }));
  }

  const storedKeys = readBaselineFile(absPath);
  const storedSet = new Set(storedKeys);
  const currentKeys = [...new Set(violations.map((v) => v.key))].sort(byText);
  const currentSet = new Set(currentKeys);

  const newViolations = violations.filter((v) => !storedSet.has(v.key));

  if (newViolations.length > 0) {
    const hint = `run with ASENA_ARCH_UPDATE_BASELINE=1 to extend '${relPath}'`;

    return newViolations.map((v) => ({
      ...v,
      help: v.help ? `${v.help}; ${hint}` : hint,
    }));
  }

  const resolvedKeys = storedKeys.filter((key) => !currentSet.has(key));

  if (resolvedKeys.length > 0) {
    if (isCI) {
      return [
        {
          rule: ruleDescription,
          subject: relPath,
          message: `baseline '${relPath}' is stale (${resolvedKeys.length} stored ${resolvedKeys.length === 1 ? 'violation is' : 'violations are'} resolved)`,
          file: relPath,
          line: null,
          key: `baseline-stale:${baselineId}`,
          help: 'run the tests locally outside CI and commit the shrunk baseline file',
        },
      ];
    }

    writeBaselineFile(absPath, currentKeys);
  }

  return [];
};

registerBaselineEvaluator(evaluateBaseline);
