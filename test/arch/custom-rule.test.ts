import { beforeAll, describe, expect, test } from 'bun:test';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { loadArchProject, type ArchFinding, type ArchProject, type ArchRule } from '../../lib/arch';

const FIXTURE = path.join(import.meta.dir, 'fixtures', 'violating-app');
const TX_KEY = Symbol.for('arch.violating.tx');

const load = (baselineDir?: string): Promise<ArchProject> =>
  loadArchProject({ root: FIXTURE, sourceFolder: 'src', rootFile: 'src/index.ts', baselineDir });

const packageRules = (app: ArchProject): ArchRule[] => [
  app.rule('transactions start in services', app.methods().withMetadata(TX_KEY), (method) =>
    method.component.kind === 'service'
      ? null
      : { message: `${method.component.name}.${method.name} starts a transaction`, help: 'move it to a service' },
  ),
];

let app: ArchProject;

beforeAll(async () => {
  app = await load();
});

describe('app.rule', () => {
  test('a package can ship a rule that reads its own metadata and points at the source', () => {
    const [violation, ...rest] = packageRules(app).flatMap((rule) => rule.check());
    const source = fs.readFileSync(path.join(FIXTURE, 'src/controllers/UserController.ts'), 'utf-8').split('\n');

    expect(rest).toEqual([]);
    expect(violation.rule).toBe('transactions start in services');
    expect(violation.file).toBe('src/controllers/UserController.ts');
    expect(violation.help).toBe('move it to a service');
    expect(source[(violation.line ?? 0) - 1]).toContain(`${violation.subject.split('.')[1]}(`);
    expect(() => app.verify(packageRules(app))).toThrow('transactions start in services');
  });

  test('every kind of subject is located', () => {
    const fail = (): ArchFinding => ({ message: 'no' });
    const rules = [
      app.rule('components', app.components().named('UserController'), fail),
      app.rule('files', app.files().named('UserController.ts'), fail),
      app.rule('routes', app.routes().method('POST'), fail),
    ];

    expect(rules.flatMap((rule) => rule.check()).map((v) => [v.subject, v.file, typeof v.line])).toEqual([
      ['UserController', 'src/controllers/UserController.ts', 'number'],
      ['src/controllers/UserController.ts', 'src/controllers/UserController.ts', 'number'],
      [expect.stringMatching(/^POST \/admin\/users \(UserController\./), 'src/controllers/UserController.ts', 'number'],
    ]);
  });

  test("another file's finding does not borrow the subject's line", () => {
    const [violation] = app
      .rule('elsewhere', app.components().named('UserController'), () => ({ message: 'no', file: 'src/index.ts' }))
      .check();

    expect([violation.file, violation.line]).toEqual(['src/index.ts', null]);
  });

  test('an empty selection fails unless it is allowed', () => {
    const rule = app.rule('never runs', app.components().named('Typo'), () => null);

    expect(rule.check().map((v) => v.message)).toEqual([expect.stringContaining('matched no items')]);
    expect(rule.allowEmpty().check()).toEqual([]);
  });

  test('a check that returns something else throws instead of passing', () => {
    const asyncCheck = (async () => ({ message: 'lost' })) as unknown as () => ArchFinding;
    const booleanCheck = (() => false) as unknown as () => ArchFinding;

    for (const check of [asyncCheck, booleanCheck]) {
      expect(() => app.rule('broken', app.components(), check).check()).toThrow("Rule 'broken' returned an invalid");
    }
  });

  test('ignoring() works on custom rules', () => {
    const rule = app.rule('named', app.components().named('Cycle?'), (component) => [{ message: component.name }]);

    expect(
      rule
        .ignoring('CycleA', 'known')
        .check()
        .map((v) => v.subject),
    ).toEqual(['CycleB']);
  });

  test('freeze() keeps known findings and reports a new one on the same subject', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'asena-arch-custom-'));
    const saved = { ci: process.env.CI, update: process.env.ASENA_ARCH_UPDATE_BASELINE };

    try {
      const frozen = await load(path.relative(FIXTURE, dir));
      const withFindings = (findings: ArchFinding[]): ArchRule =>
        frozen.rule('frozen', frozen.components().named('CycleA'), () => findings).freeze('custom');

      delete process.env.CI;
      process.env.ASENA_ARCH_UPDATE_BASELINE = '1';
      expect(withFindings([{ message: 'has 3 problems', key: 'count' }]).check()).toEqual([]);
      delete process.env.ASENA_ARCH_UPDATE_BASELINE;

      const later = withFindings([{ message: 'has 4 problems', key: 'count' }, { message: 'new problem' }]).check();

      expect(later.map((v) => v.message)).toEqual(['new problem']);
    } finally {
      if (saved.ci !== undefined) process.env.CI = saved.ci;

      if (saved.update !== undefined) process.env.ASENA_ARCH_UPDATE_BASELINE = saved.update;
      else delete process.env.ASENA_ARCH_UPDATE_BASELINE;

      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
