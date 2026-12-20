import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ArchLoadError, loadArchProject, type ArchProject } from '../../lib/arch';

const REPO_ROOT = path.resolve(import.meta.dir, '../..');
const DECORATORS = path.join(REPO_ROOT, 'lib/server/decorators');
const IOC = path.join(REPO_ROOT, 'lib/ioc/component');
const BOOT_MARKER = '__asenaArchEntryBooted';

let root: string;
let app: ArchProject;

const write = (relPath: string, lines: string[]): void => {
  const target = path.join(root, relPath);

  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, `${lines.join('\n')}\n`);
};

beforeAll(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'asena-arch-false-clean-'));

  write('tsconfig.json', ['{ "compilerOptions": { "experimentalDecorators": true, "emitDecoratorMetadata": true } }']);
  for (const name of ['jsx-runtime', 'jsx-dev-runtime']) {
    write(`node_modules/react/${name}.js`, [
      'export const jsx = () => null;',
      'export const jsxs = jsx;',
      'export const jsxDEV = jsx;',
    ]);
  }

  write('vendor/node_modules/vendor-kit/index.ts', [
    `import { Inject } from '${IOC}';`,
    'export class VendorBase {',
    "  @Inject('Container')",
    '  protected container: unknown;',
    '}',
  ]);
  write('src/index.ts', [`(globalThis as Record<string, unknown>)['${BOOT_MARKER}'] = true;`]);
  write('src/UserService.ts', [
    `import { Service } from '${DECORATORS}';`,
    '@Service()',
    'export class UserService {}',
  ]);
  write('src/Derived.ts', [
    `import { Service } from '${DECORATORS}';`,
    `import { Inject } from '${IOC}';`,
    "import { VendorBase } from '../vendor/node_modules/vendor-kit/index';",
    "import { UserService } from './UserService';",
    'export class ProjectBase {',
    '  @Inject(UserService)',
    '  protected usedInBase: UserService;',
    '  @Inject(UserService)',
    '  protected idle: UserService;',
    '  public run() { return this.usedInBase; }',
    '}',
    '@Service()',
    'export class VendorChild extends VendorBase {}',
    '@Service()',
    'export class ProjectChild extends ProjectBase {}',
  ]);
  write('src/view.tsx', [
    "import { UserService as Users } from './UserService';",
    'declare const React: unknown;',
    '// console is only named here',
    'export const label = "new Users()";',
    'export const view = () => {',
    '  if (process.env.NODE_ENV === "test") return null;',
    '  return <div title="x" onClick={() => new Users()}>text</div>;',
    '};',
  ]);
  write('src/log.tsx', ['export const log = (a: string) => {', '  console.log(<b>{a}</b>);', '};']);

  app = await loadArchProject({ root, sourceFolder: 'src', rootFile: 'src/index.ts' });
});

afterAll(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

describe('rules never pass because nothing was checked', () => {
  test('global and sticky regular expressions match every subject', () => {
    const names = ['ProjectChild', 'UserService', 'VendorChild'];

    expect(
      app
        .components()
        .named(/[A-Z]/g)
        .toArray()
        .map((c) => c.name),
    ).toEqual(names);
    expect(app.components().shouldNot().haveNameMatching(/[A-Z]/g).check()).toHaveLength(names.length);
    expect(app.components().shouldNot().haveNameMatching(/[A-Z]/y).check()).toHaveLength(names.length);
    expect(app.components().shouldNot().haveScope('singleton').ignoring(/[A-Z]/g, 'all').check()).toEqual([]);
  });

  test('an empty dependency target fails unless allowEmpty() is called', () => {
    const rules = [
      app.components().shouldNot().dependOn(app.components().named('*Repostory')),
      app.files().shouldNot().dependOn(app.files().inFolder('src/databse')),
      app.methods().shouldNot().beDeclaredIn(app.components().named('*Repostory')),
    ];

    for (const rule of rules) {
      expect(rule.check().map((v) => v.message)).toEqual([expect.stringContaining('matched no items')]);
      expect(rule.allowEmpty().check()).toEqual([]);
    }
  });

  test('one empty layer fails by name and does not hide other violations', () => {
    const layers = {
      typo: app.components().inFolder('src/nowhere'),
      service: app.components().named('UserService'),
      child: app.components().named('ProjectChild'),
    };
    const rule = app.layered({ layers, access: { child: [] } });
    const messages = rule.check().map((v) => v.message);

    expect(messages.some((m) => m.includes("'layers: typo' matched no items"))).toBe(true);
    expect(messages.some((m) => m.includes("layer 'child' may not access layer 'service'"))).toBe(true);
    expect(
      rule
        .allowEmpty()
        .check()
        .every((v) => !v.message.includes('matched no items')),
    ).toBe(true);
    expect(rule.allowEmpty().check().length).toBeGreaterThan(0);
  });

  test('.tsx files are checked for references and constructions', () => {
    const tsx = app.files().named('*.tsx');

    expect(
      tsx
        .shouldNot()
        .reference('console')
        .check()
        .map((v) => [v.file, v.line]),
    ).toEqual([['src/log.tsx', 2]]);
    expect(
      tsx
        .shouldNot()
        .reference('process.env')
        .check()
        .map((v) => [v.file, v.line]),
    ).toEqual([['src/view.tsx', 6]]);

    const constructed = tsx.shouldNot().constructComponents().check();

    expect(constructed.map((v) => v.key)).toEqual(['src/view.tsx:construct:UserService']);
    expect(constructed[0].line).toBeNull();
  });

  test('freeze() never stores or hides selection problems', () => {
    const saved = { ci: process.env.CI, update: process.env.ASENA_ARCH_UPDATE_BASELINE };
    const baseline = path.join(root, 'arch-baseline', 'typo.json');
    const empty = app.components().named('*Repostory').should().beExported().freeze('typo');
    const stale = app.components().should().beExported().ignoring('Ghost', 'gone').freeze('typo');

    delete process.env.CI;

    try {
      process.env.ASENA_ARCH_UPDATE_BASELINE = '1';
      expect(empty.check()).toHaveLength(1);
      expect(stale.check()).toHaveLength(1);
      expect(fs.existsSync(baseline)).toBe(false);

      delete process.env.ASENA_ARCH_UPDATE_BASELINE;
      fs.mkdirSync(path.dirname(baseline), { recursive: true });
      fs.writeFileSync(baseline, '["Old:exported"]\n');
      expect(empty.check()).toHaveLength(1);
      expect(fs.readFileSync(baseline, 'utf-8')).toBe('["Old:exported"]\n');
    } finally {
      if (saved.ci !== undefined) process.env.CI = saved.ci;

      if (saved.update !== undefined) process.env.ASENA_ARCH_UPDATE_BASELINE = saved.update;
      else delete process.env.ASENA_ARCH_UPDATE_BASELINE;
    }
  });

  test('a missing rootFile fails before any project file is imported', async () => {
    let caught: unknown;

    try {
      await loadArchProject({ root, sourceFolder: 'src', rootFile: 'src/indx.ts' });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(ArchLoadError);
    expect((caught as ArchLoadError).message).toContain("rootFile 'src/indx.ts' does not exist");
    expect((globalThis as Record<string, unknown>)[BOOT_MARKER]).toBeUndefined();
  });
});

test('useEveryInjection follows project base classes and leaves package base classes alone', () => {
  const unused = app.components().should().useEveryInjection().check();

  expect(unused.map((v) => v.key)).toEqual(['ProjectChild:unused-injection:idle']);
});
