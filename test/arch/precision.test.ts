import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ArchLoadError, loadArchProject, type ArchProject } from '../../lib/arch';
import { extractClassOutlines, extractImports, findNewExpressions, tokenize } from '../../lib/arch/source';

const REPO_ROOT = path.resolve(import.meta.dir, '../..');
const DECORATORS = path.join(REPO_ROOT, 'lib/server/decorators');
const IOC = path.join(REPO_ROOT, 'lib/ioc/component');
const SERVICE = `import { Service } from '${DECORATORS}';`;
const INJECT = `import { Inject } from '${IOC}';`;

let root: string;
let app: ArchProject;

const write = (relPath: string, lines: string[]): void => {
  const target = path.join(root, relPath);

  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, `${lines.join('\n')}\n`);
};

const load = (sourceFolder: string, rootFile?: string): Promise<ArchProject> =>
  loadArchProject({ root, sourceFolder, rootFile });

const loadError = async (sourceFolder: string, rootFile?: string): Promise<string> => {
  try {
    await load(sourceFolder, rootFile);
  } catch (error) {
    expect(error).toBeInstanceOf(ArchLoadError);

    return (error as ArchLoadError).message;
  }

  throw new Error('the project loaded');
};

const importTargets = (name: string): string[] =>
  app
    .components()
    .named(name)
    .toArray()[0]
    .dependencies.filter((dep) => dep.kind === 'import')
    .map((dep) => dep.targetName);

const unusedInjections = (name: string): string[] =>
  app
    .components()
    .named(name)
    .should()
    .useEveryInjection()
    .check()
    .map((v) => v.key);

beforeAll(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'asena-arch-precision-'));

  write('tsconfig.json', ['{ "compilerOptions": { "experimentalDecorators": true, "emitDecoratorMetadata": true } }']);
  for (const name of ['jsx-runtime', 'jsx-dev-runtime']) {
    write(`node_modules/react/${name}.js`, ['export const jsx = () => null;', 'export const jsxDEV = jsx;']);
  }

  write('src/stores.ts', [
    SERVICE,
    INJECT,
    '@Service()',
    'export class BetaStore {}',
    '@Service()',
    'export class AlphaStore {',
    '  @Inject(BetaStore) private beta: BetaStore;',
    '  public run() { return this.beta; }',
    '}',
    '@Service()',
    'class HiddenStore {}',
    'export { HiddenStore as PublicStore };',
  ]);
  write('src/namespaces.ts', [
    SERVICE,
    "import * as stores from './stores';",
    '@Service()',
    "export class BracketUser { public run() { return stores['AlphaStore']; } }",
    "export const direct = () => new stores['AlphaStore']();",
  ]);
  write('src/alias.ts', [
    "import { PublicStore } from './stores';",
    'export const a = () => new PublicStore();',
    'export const b = () => new PublicStore();',
  ]);
  write('src/unused.ts', [
    SERVICE,
    INJECT,
    "import { AlphaStore } from './stores';",
    '@Service()',
    'export class ShadowedUse {',
    '  @Inject(AlphaStore) protected store: AlphaStore;',
    '  public run(store: number) { return store; }',
    '}',
    '@Service()',
    'export class ShadowedUseChild extends ShadowedUse {}',
    '@Service()',
    'export class DestructuredUse {',
    '  @Inject(AlphaStore) private store: AlphaStore;',
    '  public run() { const { store } = this; return store; }',
    '}',
    'export abstract class BracketBase {',
    '  @Inject(AlphaStore) protected store: AlphaStore;',
    "  public run() { return this['store']; }",
    '}',
    '@Service()',
    'export class BracketChild extends BracketBase {}',
  ]);
  write('src/outer.ts', [
    SERVICE,
    INJECT,
    "import { AlphaStore } from './stores';",
    '@Service()',
    'export class Outer {',
    '  @Inject(AlphaStore) private alpha: AlphaStore;',
    '  public run() { return this.alpha; }',
    '}',
  ]);
  write('src/views.tsx', [
    SERVICE,
    "import { AlphaStore, BetaStore } from './stores';",
    '@Service()',
    'export class AlphaView { public render() { return <i>{String(new AlphaStore())}</i>; } }',
    '@Service()',
    'export class BetaView { public render() { return <i>{String(new BetaStore())}</i>; } }',
    '@Service()',
    "export class LazyView { public render() { return import('./stores'); } }",
  ]);

  app = await load('src');
});

afterAll(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

describe('entry file', () => {
  test('is never executed through an import of a scanned file', async () => {
    const marker = path.join(root, 'started');

    write('booting/index.ts', [
      "import { writeFileSync } from 'node:fs';",
      `writeFileSync('${marker}', '');`,
      'export const PORT = 1;',
      'export type Port = number;',
    ]);
    write('booting/port.ts', [
      SERVICE,
      "import { PORT } from './index';",
      '@Service()',
      'export class PortService { public port = PORT; }',
    ]);

    expect(await loadError('booting', 'booting/index.ts')).toMatch(/booting\/port\.ts:2.*imports the entry file/);
    expect(fs.existsSync(marker)).toBe(false);
  });

  test('may be imported for its types', async () => {
    write('typed/index.ts', ["throw new Error('started');", 'export type Port = number;']);
    write('typed/port.ts', [
      SERVICE,
      "import { Port } from './index';",
      '@Service()',
      'export class TypedPortService { public run(port: Port) { return port; } }',
    ]);

    const typed = await load('typed', 'typed/index.ts');

    expect(typed.components().toArray()).toHaveLength(1);
  });

  test('an empty rootFile is rejected instead of importing everything', async () => {
    expect(await loadError('src', '')).toContain('does not exist');
  });

  test('overlapping loads give process.exit back', async () => {
    const original = process.exit;

    write('quick/a.ts', [SERVICE, '@Service()', 'export class QuickService {}']);
    write('slow/a.ts', [SERVICE, 'await Bun.sleep(50);', '@Service()', 'export class SlowService {}']);
    write('slower/a.ts', [SERVICE, 'await Bun.sleep(100);', '@Service()', 'export class SlowerService {}']);

    await Promise.all([load('slow'), load('slower'), load('quick')]);

    expect(process.exit).toBe(original);
  });
});

describe('component edges', () => {
  test('a namespace member read with brackets is a dependency', () => {
    expect(importTargets('BracketUser')).toEqual(['AlphaStore']);
  });

  test('.tsx imports belong to the class that uses them', () => {
    expect(importTargets('AlphaView')).toEqual(['AlphaStore']);
    expect(importTargets('BetaView')).toEqual(['BetaStore']);
    expect(importTargets('LazyView').sort()).toEqual(['AlphaStore', 'BetaStore', 'HiddenStore']);
  });

  test('a transitive rule looks behind a forbidden component', () => {
    const violations = app
      .components()
      .named('Outer')
      .shouldNot()
      .dependOn(app.components().named('*Store'), { transitive: true })
      .check();

    expect(violations.map((v) => v.key)).toEqual(['Outer:transitive:AlphaStore', 'Outer:transitive:BetaStore']);
    expect(violations[1].message).toContain('Outer → AlphaStore → BetaStore');
  });
});

describe('construction and reference rules', () => {
  const constructed = (file: string) => app.files().named(file).shouldNot().constructComponents().check();

  test('see through export aliases and bracket access', () => {
    expect(constructed('alias.ts')[0].message).toContain("'HiddenStore'");
    expect(constructed('namespaces.ts')[0].message).toContain("'AlphaStore'");
  });

  test('a frozen occurrence does not cover the next one in the same file', async () => {
    expect(new Set(constructed('alias.ts').map((v) => v.key)).size).toBe(2);

    const violations = async (calls: string[]) => {
      write('frozen/log.ts', [SERVICE, '@Service()', 'export class LogService {}', ...calls]);

      const project = await load('frozen');

      return project.files().shouldNot().reference('console').freeze('console').check();
    };
    const one = "export const one = () => console.log('1');";

    write('arch-baseline/console.json', [JSON.stringify((await violations([one])).map((v) => v.key))]);

    expect(await violations(['', one])).toEqual([]);
    expect(await violations([one, "export const two = () => console.log('2');"])).toHaveLength(1);
  });
});

describe('useEveryInjection', () => {
  test('a parameter with the name of the field is not a use', () => {
    expect(unusedInjections('ShadowedUse')).toEqual(['ShadowedUse:unused-injection:store']);
    expect(unusedInjections('ShadowedUseChild')).toEqual(['ShadowedUseChild:unused-injection:store']);
  });

  test('destructuring and inherited bracket access are uses', () => {
    expect(unusedInjections('DestructuredUse')).toEqual([]);
    expect(unusedInjections('BracketChild')).toEqual([]);
  });
});

describe('empty target selections', () => {
  test('an allowlist that matches nothing is an error, also without any edge', () => {
    const nothing = app.components().named('Missing*');
    const noFiles = app.files().named('missing-*.ts');
    const leaf = app.components().named('BetaStore');
    const rules = [
      leaf.should().onlyDependOn(nothing),
      app.components().named('Outer').should().onlyBeDependedOnBy(nothing),
      app.files().named('outer.ts').should().onlyDependOn(noFiles),
      app.methods().should().beDeclaredIn(nothing),
    ];

    for (const rule of rules) {
      expect(() => rule.verify()).toThrow(/Missing|missing/);
      expect(rule.allowEmpty().check()).toEqual([]);
    }
  });
});

describe('layers and modules', () => {
  test('a layer may be called like an Object member', () => {
    const constructorLayer = app.layered({
      layers: { constructor: app.components().named('Outer'), stores: app.components().named('*Store') },
      access: {} as Record<'constructor' | 'stores', never[]>,
    });

    expect(constructorLayer.check()).toHaveLength(1);
    expect(() => app.adhereToDiagram('graph TD\n  toString-->stores\n', { stores: app.components() })).toThrow(
      /toString/,
    );
  });

  test('modules are found at any depth and keep their identity', async () => {
    write('deep/modules/order-api/index.ts', ["export * from './internal';", "export { Renamed } from './barrel';"]);
    write('deep/modules/order-api/internal.ts', [SERVICE, '@Service()', 'export default class PrivateOrders {}']);
    write('deep/modules/order-api/barrel.ts', ["export { PublicOrders as Renamed } from './public';"]);
    write('deep/modules/order-api/public.ts', [SERVICE, '@Service()', 'export class PublicOrders {}']);
    write('deep/modules/order_api/index.ts', ["export { Renamed } from '../order-api';"]);
    write('deep/a/b/modules/users/index.ts', [
      SERVICE,
      INJECT,
      '@Service()',
      'export class Users {',
      "  @Inject('PrivateOrders') private hidden: unknown;",
      "  @Inject('PublicOrders') private open: unknown;",
      '  public run() { return [this.hidden, this.open]; }',
      '}',
    ]);
    write('deep/c/modules/users/index.ts', ["export { Users } from '../../../a/b/modules/users';"]);

    const modules = (await load('deep')).modules('deep/**/modules/*');

    expect(modules.metrics().map(({ name }) => name)).toEqual([
      'deep/a/b/modules/users',
      'deep/c/modules/users',
      'order-api',
      'order_api',
    ]);
    expect(modules.beFreeOfCycles().check()).toEqual([]);
    expect(
      modules
        .onlyUsePublicApi()
        .check()
        .map((v) => v.key),
    ).toEqual([expect.stringContaining('PrivateOrders')]);
    expect(modules.toMermaid()).toContain('  order_api_2 --> order_api\n');
  });

  test('DOT labels break the line between name and kind', () => {
    expect(app.toDot()).toContain('"Outer" [label="Outer\\n(service)"];');
  });
});

describe('source scanning', () => {
  const methods = (source: string) => extractClassOutlines(source)[0].members.map((m) => m.name);

  test('type arguments and return types are not class or method bodies', () => {
    expect(methods('class A extends Base<{ id: string }> implements B<{ x: 1 }> { run() {} }')).toEqual(['run']);
    expect(methods('class A { read(): { x: number } { return { x: 1 }; } next() {} }')).toEqual(['read', 'next']);
    expect(methods('class A { read(): Promise<{ x: 1 }> | { y: 2 } { return f(); } next() {} }')).toEqual([
      'read',
      'next',
    ]);
  });

  test('a trailing comma does not hide a require call', () => {
    const source = "const a = require('a',);\nimport b = require('b',);";

    expect(extractImports(source).map((i) => i.specifier)).toEqual(['a', 'b']);
  });

  test('a bracket member after new is the constructed class', () => {
    expect(findNewExpressions(tokenize("new ns['A'](); new (ns['B'])();")).map((e) => [e.qualifier, e.name])).toEqual([
      ['ns', 'A'],
      ['ns', 'B'],
    ]);
  });

  test('Unicode whitespace separates tokens', () => {
    expect(extractImports("import\u00a0{ a }\u00a0from\u00a0'pkg';").map((i) => i.specifier)).toEqual(['pkg']);
  });

  test('.tsx files list every import once and no type alias', () => {
    const source = [
      "import 'a'; import 'b';",
      "export type Mode = 'production';",
      'import type {',
      '  Props,',
      "} from './props';",
      "export type * from './all';",
      'export const view = <i />;',
    ].join('\n');

    expect(extractImports(source, 'view.tsx').map((i) => [i.specifier, i.line, i.typeOnly])).toEqual([
      ['a', 1, false],
      ['b', 1, false],
      ['./props', 3, true],
      ['./all', 6, true],
    ]);
  });
});
