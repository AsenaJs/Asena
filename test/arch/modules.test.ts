import { afterAll, describe, expect, test } from 'bun:test';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ArchRuleError, loadArchProject } from '../../lib/arch';
import { Service } from '../../lib/server/decorators';

const REPO_ROOT = path.resolve(import.meta.dir, '../..');
const MODULAR_FIXTURE = path.join(import.meta.dir, 'fixtures', 'modular-app');
const tempDirs: string[] = [];

const makeTempDir = (name: string): string => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `asena-arch-mod-${name}-`));

  tempDirs.push(dir);
  return dir;
};

afterAll(() => {
  for (const dir of tempDirs) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

@Service()
class DogfoodMarkerService {}

describe('modules API and metrics', () => {
  test('verifies publicApi, allowed dependencies, metrics, independence, and mermaid on modular fixture', async () => {
    const app = await loadArchProject({ root: MODULAR_FIXTURE, sourceFolder: 'src', rootFile: 'src/index.ts' });
    const modules = app.modules('src/modules/*', {
      publicApi: ['index.ts'],
      allow: { orders: ['billing'] },
    });

    expect(modules.rules()).toHaveLength(3);
    expect(() => app.verify(modules.rules())).not.toThrow();

    const withoutAllow = app.modules('src/modules/*', { publicApi: ['index.ts'] });

    expect(withoutAllow.rules()).toHaveLength(2);
    expect(() => modules.beIndependent().verify()).toThrow(ArchRuleError);

    const metrics = modules.metrics();

    expect(metrics).toEqual([
      { name: 'billing', afferent: 1, efferent: 0, instability: 0 },
      { name: 'orders', afferent: 0, efferent: 1, instability: 1 },
      { name: 'shipping', afferent: 0, efferent: 0, instability: 0 },
    ]);

    const mermaid = modules.toMermaid();

    expect(mermaid).toContain('flowchart LR');
    expect(mermaid).toContain('orders --> billing');
  });

  test('detects string-name injection into another module internals, type-only imports, and module cycles', async () => {
    const dir = makeTempDir('violations');

    fs.mkdirSync(path.join(dir, 'src', 'modules', 'orders'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'src', 'modules', 'billing', 'internal'), { recursive: true });

    fs.writeFileSync(
      path.join(dir, 'src', 'modules', 'billing', 'internal', 'SecretHelper.ts'),
      `import { Service } from '${REPO_ROOT}/lib/server/decorators';\nexport interface SecretType { id: string }\n@Service('BillingSecret')\nexport class BillingSecret {}\n`,
    );
    fs.writeFileSync(
      path.join(dir, 'src', 'modules', 'billing', 'index.ts'),
      `import { Service } from '${REPO_ROOT}/lib/server/decorators';\nimport { Inject } from '${REPO_ROOT}/lib/ioc/component';\n@Service('CycleBilling')\nexport class CycleBilling {\n  @Inject('CycleOrder')\n  private order!: unknown;\n}\n`,
    );
    fs.writeFileSync(
      path.join(dir, 'src', 'modules', 'orders', 'index.ts'),
      `import type { SecretType } from '../billing/internal/SecretHelper';\nimport { Service } from '${REPO_ROOT}/lib/server/decorators';\nimport { Inject } from '${REPO_ROOT}/lib/ioc/component';\n@Service('CycleOrder')\nexport class CycleOrder {\n  @Inject('BillingSecret')\n  private secret!: unknown;\n  public ref?: SecretType;\n}\n`,
    );

    const app = await loadArchProject({ root: dir, sourceFolder: 'src' });
    const modules = app.modules('src/modules/*', {
      publicApi: ['index.ts'],
      allow: { orders: [] },
    });

    const cycleViolations = modules.beFreeOfCycles().check();

    expect(cycleViolations).toHaveLength(1);
    expect(cycleViolations[0].message).toContain('billing → orders → billing');

    const publicViolations = modules.onlyUsePublicApi().check();

    expect(publicViolations.length).toBe(2);
    expect(publicViolations.some((v) => v.file === 'src/modules/orders/index.ts' && v.line === 1)).toBe(true);
    expect(publicViolations.some((v) => v.file === 'src/modules/orders/index.ts' && v.line === 7)).toBe(true);

    const allowedViolations = modules.onlyUseAllowed().check();

    expect(allowedViolations.length).toBeGreaterThanOrEqual(2);
  });

  test('dogfood: Asena core runtime modules never import lib/arch or lib/test', async () => {
    const core = await loadArchProject({
      root: REPO_ROOT,
      sourceFolder: 'lib',
      include: [DogfoodMarkerService],
    });

    const runtimeModules = ['adapter', 'auth', 'devtools', 'ioc', 'logger', 'server', 'utils'];
    const allModules = [...runtimeModules, 'arch', 'test'];
    const allow: Record<string, readonly string[]> = {};

    for (const mod of runtimeModules) {
      allow[mod] = runtimeModules.filter((m) => m !== mod);
    }

    allow['arch'] = allModules.filter((m) => m !== 'arch');
    allow['test'] = allModules.filter((m) => m !== 'test');

    const coreModules = core.modules('lib/*', { allow });

    expect(() => coreModules.onlyUseAllowed().verify()).not.toThrow();
    expect(() =>
      core
        .files()
        .inFolder('lib/{adapter,auth,devtools,ioc,logger,server,utils}/**')
        .shouldNot()
        .dependOn(core.files().inFolder('lib/{arch,test}/**'))
        .verify(),
    ).not.toThrow();
  });
});
