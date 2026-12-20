import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ArchLoadError, loadArchProject, presets, type ArchComponent, type ArchProject } from '../../lib/arch';
import { findNewExpressions, findTokenSequenceLines, tokenize } from '../../lib/arch/source';

const REPO_ROOT = path.resolve(import.meta.dir, '../..');
const DECORATORS = path.join(REPO_ROOT, 'lib/server/decorators');
const HTTP_DECORATORS = path.join(REPO_ROOT, 'lib/server/web/decorators');
const IOC = path.join(REPO_ROOT, 'lib/ioc/component');

let root: string;
let app: ArchProject;

const write = (relPath: string, lines: string[]): void => {
  const target = path.join(root, relPath);

  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, `${lines.join('\n')}\n`);
};

const referenceLines = (name: string, lines: string[]): number[] =>
  findTokenSequenceLines(tokenize(lines.join('\n')), name);

const component = (name: string): ArchComponent => app.components().named(name).toArray()[0];

const importTargets = (name: string): string[] =>
  component(name)
    .dependencies.filter((dep) => dep.kind === 'import')
    .map((dep) => dep.targetName)
    .sort();

beforeAll(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'asena-arch-regressions-'));

  write('tsconfig.json', ['{ "compilerOptions": { "experimentalDecorators": true, "emitDecoratorMetadata": true } }']);
  for (const name of ['jsx-runtime', 'jsx-dev-runtime']) {
    write(`node_modules/react/${name}.js`, ['export const jsx = () => null;', 'export const jsxDEV = jsx;']);
  }

  write('src/stores.ts', [
    `import { Service } from '${DECORATORS}';`,
    '@Service()',
    'export class AlphaStore {}',
    '@Service()',
    'export class BetaStore {}',
  ]);
  write('src/lazy.ts', [
    `import { Service } from '${DECORATORS}';`,
    '@Service()',
    'export class NamedLazy {',
    "  public async run() { return new (await import('./stores')).AlphaStore(); }",
    '}',
    '@Service()',
    'export class OpaqueLazy {',
    "  public run() { return import('./stores'); }",
    '}',
    '@Service()',
    'export class Bystander {}',
  ]);
  write('src/view.tsx', [
    `import { Service } from '${DECORATORS}';`,
    "import { AlphaStore, BetaStore } from './stores';",
    '@Service()',
    'export class ViewService {',
    '  public beta?: BetaStore;',
    '  public render() { return <div>{String(new AlphaStore())}</div>; }',
    '}',
  ]);
  write('src/base.ts', [
    `import { Get } from '${HTTP_DECORATORS}';`,
    `import { Inject } from '${IOC}';`,
    "import { AlphaStore } from './stores';",
    '',
    '',
    '',
    'export abstract class BaseController {',
    '  @Inject(AlphaStore)',
    '  protected store: AlphaStore;',
    "  @Get('/')",
    '  public list() { return this.store; }',
    '}',
  ]);
  write('src/ItemController.ts', [
    `import { Controller } from '${DECORATORS}';`,
    "import { BaseController } from './base';",
    "@Controller('/items')",
    'export class ItemController extends BaseController {}',
  ]);
  write('src/chain.ts', [
    `import { Service } from '${DECORATORS}';`,
    `import { Inject } from '${IOC}';`,
    "import { AlphaStore, BetaStore } from './stores';",
    '@Service()',
    'export class Middle {',
    '  @Inject(AlphaStore) private alpha: AlphaStore;',
    '  @Inject(BetaStore) private beta: BetaStore;',
    '  public run() { return [this.alpha, this.beta, Bun.env.HOME]; }',
    '}',
    '@Service()',
    'export class Outer {',
    '  @Inject(Middle) private middle: Middle;',
    '  public run() { return this.middle; }',
    '}',
  ]);

  app = await loadArchProject({ root, sourceFolder: 'src' });
});

afterAll(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

describe('loading', () => {
  test('two classes with one component name fail with both files', async () => {
    write('twins/a.ts', [`import { Service } from '${DECORATORS}';`, "@Service('Twin')", 'export class FirstTwin {}']);
    write('twins/b.ts', [`import { Service } from '${DECORATORS}';`, "@Service('Twin')", 'export class SecondTwin {}']);

    let caught: unknown;

    try {
      await loadArchProject({ root, sourceFolder: 'twins' });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(ArchLoadError);
    expect((caught as ArchLoadError).message).toContain("component name 'Twin' is already used by FirstTwin");
    expect((caught as ArchLoadError).message).toContain('twins/a.ts');
    expect((caught as ArchLoadError).message).toContain('twins/b.ts');
  });

  test('members inherited from another file point at the component, not at a foreign line', () => {
    const item = component('ItemController');

    expect(item.dependencies.find((dep) => dep.field === 'store')?.line).toBeNull();
    expect(
      app
        .routes()
        .toArray()
        .map((route) => route.line),
    ).toEqual([null]);

    const [violation] = app
      .components()
      .named('ItemController')
      .shouldNot()
      .dependOn(app.components().named('AlphaStore'))
      .check();

    expect([violation.file, violation.line]).toEqual(['src/ItemController.ts', item.line]);
  });

  test('dynamic imports become dependencies of the class that contains them', () => {
    expect(importTargets('NamedLazy')).toEqual(['AlphaStore']);
    expect(importTargets('OpaqueLazy')).toEqual(['AlphaStore', 'BetaStore']);
    expect(importTargets('Bystander')).toEqual([]);
  });

  test('.tsx components depend on what they use as a value', () => {
    expect(importTargets('ViewService')).toEqual(['AlphaStore']);
  });
});

describe('rules', () => {
  test('a transitive rule reports every reachable target', () => {
    const keys = app
      .components()
      .named('Outer')
      .shouldNot()
      .dependOn(app.components().named('*Store'), { transitive: true })
      .check()
      .map((v) => v.key);

    expect(keys.sort()).toEqual(['Outer:transitive:AlphaStore', 'Outer:transitive:BetaStore']);
  });

  test('a trailing slash does not change which routes match', () => {
    for (const glob of ['/items', '/items/']) {
      expect(app.routes().path(glob).toArray()).toHaveLength(1);
    }
  });

  test('the strict preset covers Bun.env', () => {
    const violations = presets.strict(app).flatMap((rule) => rule.check());

    expect(violations.filter((v) => v.message.includes('Bun.env')).map((v) => v.file)).toEqual(['src/chain.ts']);
  });

  test('a Mermaid arrow may touch the node names', () => {
    const rule = app.adhereToDiagram('graph TD\n  Outer-->Middle\n', {
      Outer: app.components().named('Outer'),
      Middle: app.components().named('Middle'),
    });

    expect(rule.check()).toEqual([]);
  });
});

describe('source scanning', () => {
  test('every spelling of a dotted name counts as a reference', () => {
    const spellings = [
      'process.env.A;',
      'process?.env;',
      "process['env'];",
      "process?.['env'];",
      'globalThis.process.env;',
      'const { env } = process;',
      'const { argv, env: e = {} } = process;',
    ];

    expect(referenceLines('process.env', spellings)).toEqual(spellings.map((_, index) => index + 1));
  });

  test('look-alikes are not references', () => {
    const lookAlikes = [
      'process.envs;',
      'other.process.env;',
      'a.globalThis.process.env;',
      'const { argv } = process;',
      'const { argv: { env } } = process;',
      'const { env } = process.report;',
      "'process.env';",
    ];

    expect(referenceLines('process.env', lookAlikes)).toEqual([]);
    expect(referenceLines('console', ['class console {}', 'f({ console: 1 });', 'x.console;'])).toEqual([]);
  });

  test('other expressions are matched token by token', () => {
    expect(referenceLines('new Date', ['const a = new Date();', 'Date.now();'])).toEqual([1]);
  });

  test('a parenthesized constructor is still a construction', () => {
    const found = findNewExpressions(tokenize('new (Foo)(); new (ns.Bar)(); new (make())();'));

    expect(found.map(({ qualifier, name }) => [qualifier ?? null, name])).toEqual([
      [null, 'Foo'],
      ['ns', 'Bar'],
    ]);
  });

  test('U+2028 inside a string does not end it', () => {
    expect(referenceLines('console', ["const a = 'x\u2028console';", 'console;'])).toHaveLength(1);
  });
});
