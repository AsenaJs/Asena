import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ArchRuleError, loadArchProject, type ArchProject } from '../../lib/arch';

const REPO_ROOT = path.resolve(import.meta.dir, '../..');
const CLEAN_FIXTURE = path.join(import.meta.dir, 'fixtures', 'clean-app');
const VIOLATING_FIXTURE = path.join(import.meta.dir, 'fixtures', 'violating-app');
const tempDirs: string[] = [];

const makeTempDir = (name: string): string => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `asena-arch-${name}-`));

  tempDirs.push(dir);
  return dir;
};

let cleanApp: ArchProject;
let badApp: ArchProject;

beforeAll(async () => {
  cleanApp = await loadArchProject({ root: CLEAN_FIXTURE, sourceFolder: 'src', rootFile: 'src/index.ts' });
  badApp = await loadArchProject({ root: VIOLATING_FIXTURE, sourceFolder: 'src', rootFile: 'src/index.ts' });
});

afterAll(() => {
  for (const dir of tempDirs) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('layered, onion, and diagram architectures', () => {
  test('layered passes on clean app, fails on violations and exhaustive unassigned components', () => {
    const cleanRule = cleanApp.layered({
      layers: {
        web: cleanApp.entrypoints(),
        service: cleanApp.services().except(cleanApp.repositories()),
        data: cleanApp.repositories(),
      },
      access: {
        web: ['service'],
        service: ['data'],
        data: [],
      },
    });

    expect(() => cleanRule.verify()).not.toThrow();

    const exhaustiveRule = cleanApp.layered({
      layers: {
        web: cleanApp.entrypoints(),
        service: cleanApp.services().except(cleanApp.repositories()),
        data: cleanApp.repositories(),
      },
      access: {
        web: ['service'],
        service: ['data'],
        data: [],
      },
      exhaustive: true,
    });

    const unassigned = exhaustiveRule.check();

    expect(
      unassigned.some((v) => v.subject === 'AppConfig' && v.message.includes('does not belong to any layer')),
    ).toBe(true);

    const badRule = badApp.layered({
      layers: {
        web: badApp.entrypoints(),
        service: badApp.services().except(badApp.repositories()),
        data: badApp.repositories(),
      },
      access: {
        web: ['service'],
        service: ['data'],
        data: [],
      },
    });

    const violations = badRule.check();

    expect(violations).toHaveLength(1);
    expect(violations[0].subject).toBe('UserController');
    expect(violations[0].file).toBe('src/controllers/UserController.ts');
    expect(violations[0].line).toBe(10);
    expect(violations[0].message).toContain("layer 'web' may not access layer 'data'");
  });

  test('layered rejects mixed component/file selections and overlapping layers', () => {
    expect(() =>
      cleanApp.layered({
        layers: {
          web: cleanApp.controllers(),
          files: cleanApp.files().inFolder('src/services/**'),
        },
        access: { web: ['files'] },
      }),
    ).toThrow(/mix component selections and file selections/);

    expect(() =>
      cleanApp.layered({
        layers: {
          allServices: cleanApp.services(),
          repos: cleanApp.repositories(),
        },
        access: { allServices: ['repos'] },
      }),
    ).toThrow(/belongs to two layers/);
  });

  test('layered on files catches string-name injections even without file imports', async () => {
    const dir = makeTempDir('file-layer-inject');

    fs.mkdirSync(path.join(dir, 'src', 'domain'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'src', 'infra'), { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'src', 'infra', 'SecretStore.ts'),
      `import { Service } from '${REPO_ROOT}/lib/server/decorators';\n@Service('SecretStore')\nexport class SecretStore {}\n`,
    );
    fs.writeFileSync(
      path.join(dir, 'src', 'domain', 'DomainService.ts'),
      `import { Service } from '${REPO_ROOT}/lib/server/decorators';\nimport { Inject } from '${REPO_ROOT}/lib/ioc/component';\n@Service()\nexport class DomainService {\n  @Inject('SecretStore')\n  private store!: unknown;\n}\n`,
    );

    const project = await loadArchProject({ root: dir, sourceFolder: 'src' });
    const rule = project.layered({
      layers: {
        domain: project.files().inFolder('src/domain/**'),
        infra: project.files().inFolder('src/infra/**'),
      },
      access: {
        domain: [],
        infra: ['domain'],
      },
    });

    const violations = rule.check();

    expect(violations).toHaveLength(1);
    expect(violations[0].subject).toBe('src/domain/DomainService.ts');
    expect(violations[0].file).toBe('src/domain/DomainService.ts');
    expect(violations[0].line).toBe(6);
  });

  test('onion enforces domain isolation, application-to-domain only, and adapter-to-adapter isolation', async () => {
    const dir = makeTempDir('onion');

    fs.mkdirSync(path.join(dir, 'src', 'domain'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'src', 'application'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'src', 'adapters', 'web'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'src', 'adapters', 'persistence'), { recursive: true });

    fs.writeFileSync(
      path.join(dir, 'src', 'domain', 'Order.ts'),
      `import { Service } from '${REPO_ROOT}/lib/server/decorators';\n@Service()\nexport class OrderDomain {}\n`,
    );
    fs.writeFileSync(
      path.join(dir, 'src', 'application', 'OrderUseCase.ts'),
      `import { Service } from '${REPO_ROOT}/lib/server/decorators';\nimport { Inject } from '${REPO_ROOT}/lib/ioc/component';\nimport { OrderDomain } from '../domain/Order';\n@Service()\nexport class OrderUseCase { @Inject(OrderDomain) private domain!: OrderDomain; }\n`,
    );
    fs.writeFileSync(
      path.join(dir, 'src', 'adapters', 'persistence', 'OrderRepo.ts'),
      `import { Service } from '${REPO_ROOT}/lib/server/decorators';\nimport { Inject } from '${REPO_ROOT}/lib/ioc/component';\nimport { OrderDomain } from '../../domain/Order';\n@Service()\nexport class OrderRepo { @Inject(OrderDomain) private domain!: OrderDomain; }\n`,
    );
    fs.writeFileSync(
      path.join(dir, 'src', 'adapters', 'web', 'OrderWeb.ts'),
      `import { Controller } from '${REPO_ROOT}/lib/server/decorators';\nimport { Inject } from '${REPO_ROOT}/lib/ioc/component';\nimport { OrderUseCase } from '../../application/OrderUseCase';\n@Controller('/orders')\nexport class OrderWeb { @Inject(OrderUseCase) private useCase!: OrderUseCase; }\n`,
    );

    const cleanOnion = await loadArchProject({ root: dir, sourceFolder: 'src' });

    expect(() =>
      cleanOnion
        .onion({
          domain: cleanOnion.files().inFolder('src/domain/**'),
          application: cleanOnion.files().inFolder('src/application/**'),
          adapters: {
            web: cleanOnion.files().inFolder('src/adapters/web/**'),
            persistence: cleanOnion.files().inFolder('src/adapters/persistence/**'),
          },
        })
        .verify(),
    ).not.toThrow();

    const badDir = makeTempDir('onion-bad');

    fs.mkdirSync(path.join(badDir, 'src', 'domain'), { recursive: true });
    fs.mkdirSync(path.join(badDir, 'src', 'application'), { recursive: true });
    fs.mkdirSync(path.join(badDir, 'src', 'adapters', 'web'), { recursive: true });
    fs.mkdirSync(path.join(badDir, 'src', 'adapters', 'persistence'), { recursive: true });

    fs.writeFileSync(
      path.join(badDir, 'src', 'domain', 'Order.ts'),
      `import { Service } from '${REPO_ROOT}/lib/server/decorators';\n@Service()\nexport class BadOrderDomain {}\n`,
    );
    fs.writeFileSync(
      path.join(badDir, 'src', 'application', 'OrderUseCase.ts'),
      `import { Service } from '${REPO_ROOT}/lib/server/decorators';\n@Service()\nexport class BadOrderUseCase {}\n`,
    );
    fs.writeFileSync(
      path.join(badDir, 'src', 'adapters', 'persistence', 'OrderRepo.ts'),
      `import { Service } from '${REPO_ROOT}/lib/server/decorators';\n@Service()\nexport class BadOrderRepo {}\n`,
    );
    fs.writeFileSync(
      path.join(badDir, 'src', 'adapters', 'web', 'OrderWeb.ts'),
      `import { Controller } from '${REPO_ROOT}/lib/server/decorators';\nimport { Inject } from '${REPO_ROOT}/lib/ioc/component';\nimport { BadOrderRepo } from '../persistence/OrderRepo';\n@Controller('/orders')\nexport class BadOrderWeb { @Inject(BadOrderRepo) private repo!: BadOrderRepo; }\n`,
    );

    const badOnion = await loadArchProject({ root: badDir, sourceFolder: 'src' });
    const violations = badOnion
      .onion({
        domain: badOnion.files().inFolder('src/domain/**'),
        application: badOnion.files().inFolder('src/application/**'),
        adapters: {
          web: badOnion.files().inFolder('src/adapters/web/**'),
          persistence: badOnion.files().inFolder('src/adapters/persistence/**'),
        },
      })
      .check();

    expect(violations.length).toBeGreaterThanOrEqual(1);
    expect(violations[0].subject).toBe('src/adapters/web/OrderWeb.ts');
    expect(violations[0].message).toContain("layer 'web' may not access layer 'persistence'");
  });

  test('adhereToDiagram enforces Mermaid graph edges and throws on unreadable lines', () => {
    const diagram = `
      flowchart LR
        Web[HTTP Entrypoints] -->|calls| Service(Domain Services)
        Service --> Data[(Repositories)]
    `;

    expect(() =>
      cleanApp
        .adhereToDiagram(diagram, {
          Web: cleanApp.controllers(),
          Service: cleanApp.services().except(cleanApp.repositories()),
          Data: cleanApp.repositories(),
        })
        .verify(),
    ).not.toThrow();

    expect(() =>
      badApp
        .adhereToDiagram(diagram, {
          Web: badApp.controllers(),
          Service: badApp.services().except(badApp.repositories()),
          Data: badApp.repositories(),
        })
        .verify(),
    ).toThrow(ArchRuleError);

    expect(() =>
      cleanApp.adhereToDiagram('flowchart LR\n  this is not a valid line !!!', {
        Web: cleanApp.controllers(),
      }),
    ).toThrow(/Cannot parse Mermaid diagram line 2/);
  });
});
