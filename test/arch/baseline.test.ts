import { afterAll, describe, expect, test } from 'bun:test';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ArchRuleError, loadArchProject } from '../../lib/arch';

const REPO_ROOT = path.resolve(import.meta.dir, '../..');
const tempDirs: string[] = [];

const makeTempDir = (name: string): string => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `asena-arch-base-${name}-`));

  tempDirs.push(dir);
  return dir;
};

const withEnv = <T>(
  env: { CI?: string | undefined; ASENA_ARCH_UPDATE_BASELINE?: string | undefined },
  fn: () => T,
): T => {
  const savedCi = process.env.CI;
  const savedUpdate = process.env.ASENA_ARCH_UPDATE_BASELINE;

  if (env.CI === undefined) {
    delete process.env.CI;
  } else {
    process.env.CI = env.CI;
  }

  if (env.ASENA_ARCH_UPDATE_BASELINE === undefined) {
    delete process.env.ASENA_ARCH_UPDATE_BASELINE;
  } else {
    process.env.ASENA_ARCH_UPDATE_BASELINE = env.ASENA_ARCH_UPDATE_BASELINE;
  }

  try {
    return fn();
  } finally {
    if (savedCi === undefined) {
      delete process.env.CI;
    } else {
      process.env.CI = savedCi;
    }

    if (savedUpdate === undefined) {
      delete process.env.ASENA_ARCH_UPDATE_BASELINE;
    } else {
      process.env.ASENA_ARCH_UPDATE_BASELINE = savedUpdate;
    }
  }
};

afterAll(() => {
  for (const dir of tempDirs) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('baseline freezing (section 5.8)', () => {
  test('validates baseline id format', async () => {
    const dir = makeTempDir('id-check');

    fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'src', 'Svc.ts'),
      `import { Service } from '${REPO_ROOT}/lib/server/decorators';\n@Service()\nexport class IdCheckSvc {}\n`,
    );

    const app = await loadArchProject({ root: dir, sourceFolder: 'src' });

    expect(() => app.components().should().beExported().freeze('Bad_Id!')).toThrow(/Invalid baseline id/);
  });

  test('covers all states: missing file, update, known-only, new violation, shrink outside CI, stale failure in CI', async () => {
    const dir = makeTempDir('lifecycle');

    fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'src', 'Alpha.ts'),
      `import { Service } from '${REPO_ROOT}/lib/server/decorators';\n@Service()\nexport class BadNameA {}\n@Service()\nexport class BadNameB {}\n`,
    );

    const app = await loadArchProject({ root: dir, sourceFolder: 'src', baselineDir: 'arch-baseline' });
    const baselineFile = path.join(dir, 'arch-baseline', 'naming-rule.json');
    const rule = app.services().should().haveNameMatching('*Service').freeze('naming-rule');

    withEnv({ CI: undefined, ASENA_ARCH_UPDATE_BASELINE: undefined }, () => {
      const violations = rule.check();

      expect(violations).toHaveLength(2);
      expect(violations[0].help).toContain('ASENA_ARCH_UPDATE_BASELINE=1');
      expect(fs.existsSync(baselineFile)).toBe(false);
    });

    withEnv({ CI: 'true', ASENA_ARCH_UPDATE_BASELINE: '1' }, () => {
      expect(() => rule.verify()).toThrow(ArchRuleError);
      expect(fs.existsSync(baselineFile)).toBe(false);
    });

    withEnv({ CI: undefined, ASENA_ARCH_UPDATE_BASELINE: '1' }, () => {
      expect(() => rule.verify()).not.toThrow();
      expect(fs.existsSync(baselineFile)).toBe(true);
      const stored = JSON.parse(fs.readFileSync(baselineFile, 'utf-8')) as string[];

      expect(stored).toEqual(["BadNameA:name:'*Service'", "BadNameB:name:'*Service'"]);
    });

    withEnv({ CI: undefined, ASENA_ARCH_UPDATE_BASELINE: undefined }, () => {
      expect(() => rule.verify()).not.toThrow();
    });

    withEnv({ CI: 'true', ASENA_ARCH_UPDATE_BASELINE: undefined }, () => {
      expect(() => rule.verify()).not.toThrow();
    });

    fs.writeFileSync(baselineFile, `${JSON.stringify(["BadNameA:name:'*Service'"], null, 2)}\n`, 'utf-8');

    withEnv({ CI: undefined, ASENA_ARCH_UPDATE_BASELINE: undefined }, () => {
      const violations = rule.check();

      expect(violations).toHaveLength(1);
      expect(violations[0].subject).toBe('BadNameB');
      expect(violations[0].help).toContain('ASENA_ARCH_UPDATE_BASELINE=1');
    });

    withEnv({ CI: 'true', ASENA_ARCH_UPDATE_BASELINE: undefined }, () => {
      const violations = rule.check();

      expect(violations).toHaveLength(1);
      expect(violations[0].subject).toBe('BadNameB');
    });

    const staleKeys = ["BadNameA:name:'*Service'", "BadNameB:name:'*Service'", "BadNameGone:name:'*Service'"];

    fs.writeFileSync(baselineFile, `${JSON.stringify(staleKeys, null, 2)}\n`, 'utf-8');

    withEnv({ CI: 'true', ASENA_ARCH_UPDATE_BASELINE: undefined }, () => {
      const violations = rule.check();

      expect(violations).toHaveLength(1);
      expect(violations[0].message).toContain('stale');
      const unchanged = JSON.parse(fs.readFileSync(baselineFile, 'utf-8')) as string[];

      expect(unchanged).toEqual(staleKeys);
    });

    withEnv({ CI: undefined, ASENA_ARCH_UPDATE_BASELINE: undefined }, () => {
      expect(() => rule.verify()).not.toThrow();
      const shrunk = JSON.parse(fs.readFileSync(baselineFile, 'utf-8')) as string[];

      expect(shrunk).toEqual(["BadNameA:name:'*Service'", "BadNameB:name:'*Service'"]);
    });
  });
});
