import { afterAll, describe, expect, test } from 'bun:test';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ArchLoadError, loadArchProject } from '../../lib/arch';
import { Service } from '../../lib/server/decorators';

const REPO_ROOT = path.resolve(import.meta.dir, '../..');
const TRAPS_FIXTURE = path.join(import.meta.dir, 'fixtures', 'traps');
const tempDirs: string[] = [];

const makeTempProject = (prefix: string): string => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `asena-arch-${prefix}-`));

  tempDirs.push(dir);
  return dir;
};

afterAll(() => {
  for (const dir of tempDirs) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

@Service()
class ExternalPackageService {}

describe('loadArchProject model and traps', () => {
  test('resolves all trap patterns: string/tuple/late/inherited/strategy/@Implements, barrels, wrapper repository, non-exported, two-in-one import blame', async () => {
    const project = await loadArchProject({
      root: TRAPS_FIXTURE,
      sourceFolder: 'src',
      rootFile: 'src/index.ts',
      include: [ExternalPackageService],
      tags: {
        'db-layer': { path: 'src/db/**' },
        'custom-early': { name: 'Early*' },
      },
    });

    const components = project.components().toArray();
    const byName = new Map(components.map((c) => [c.name, c]));

    const early = byName.get('EarlyConsumer');

    expect(early).toBeDefined();
    const earlyDeps = early!.dependencies;

    expect(earlyDeps.find((d) => d.field === 'late')?.targetName).toBe('CustomLateName');
    expect(earlyDeps.find((d) => d.field === 'late')?.targets.map((t) => t.name)).toEqual(['CustomLateName']);
    expect(earlyDeps.find((d) => d.field === 'byString')?.targets.map((t) => t.name)).toEqual(['StringTarget']);
    expect(earlyDeps.find((d) => d.field === 'byTuple')?.targets.map((t) => t.name)).toEqual(['TupleTarget']);
    expect(earlyDeps.find((d) => d.field === 'mailer')?.targets.map((t) => t.name)).toEqual(['SmtpMailer']);
    expect(
      earlyDeps
        .find((d) => d.field === 'notifiers')
        ?.targets.map((t) => t.name)
        .sort(),
    ).toEqual(['EmailNotifier', 'SmsNotifier']);
    expect(earlyDeps.find((d) => d.field === 'emptyStrategies')?.targets).toEqual([]);
    expect(earlyDeps.find((d) => d.field === 'late')?.line).toBeGreaterThan(0);

    const child = byName.get('ChildWorker');

    expect(child).toBeDefined();
    expect(child!.dependencies.find((d) => d.field === 'alpha')?.targetName).toBe('AlphaService');
    expect(child!.dependencies.find((d) => d.field === 'shared')?.targetName).toBe('GammaService');

    const barrel = byName.get('BarrelService');

    expect(barrel).toBeDefined();
    expect(barrel!.file).toBe('src/barrel/BarrelService.ts');

    const userRepo = byName.get('UserRepository');

    expect(userRepo).toBeDefined();
    expect(userRepo!.file).toBe('src/repositories/UserRepository.ts');
    expect(userRepo!.tags.has('repository')).toBe(true);
    expect(userRepo!.tags.has('service')).toBe(true);
    expect(userRepo!.dependencies.some((d) => d.targetName === 'PrimaryDb')).toBe(true);

    const stereotyped = byName.get('StereotypedRepository');

    expect(stereotyped).toBeDefined();
    expect(stereotyped!.tags.has('repository')).toBe(true);
    expect(stereotyped!.tags.has('audit-store')).toBe(true);

    const hidden = byName.get('HiddenInternalService');

    expect(hidden).toBeDefined();
    expect(hidden!.exported).toBe(false);
    expect(hidden!.file).toBe('src/services/HiddenService.ts');

    const first = byName.get('FirstController');
    const second = byName.get('SecondController');

    expect(first).toBeDefined();
    expect(second).toBeDefined();
    expect(first!.dependencies.filter((d) => d.kind === 'import').map((d) => d.targetName)).toEqual(['UserRepository']);
    expect(second!.dependencies.filter((d) => d.kind === 'import').map((d) => d.targetName)).toEqual(['BarrelService']);
    expect(first!.dependencies.some((d) => d.kind === 'middleware' && d.targetName === 'AuditMiddleware')).toBe(true);

    const routes = project.routes().toArray();
    const listRoute = routes.find((r) => r.controller.name === 'FirstController' && r.handler === 'list');
    const openRoute = routes.find((r) => r.controller.name === 'FirstController' && r.handler === 'open');

    expect(listRoute?.guard?.access).toBe('protected');
    expect(openRoute?.guard?.access).toBe('public');
    expect(listRoute?.line).toBeGreaterThan(0);

    const ext = byName.get('ExternalPackageService');

    expect(ext).toBeDefined();
    expect(ext!.external).toBe(true);
    expect(ext!.file).toBeNull();

    expect(byName.get('PrimaryDb')?.tags.has('db-layer')).toBe(true);
    expect(early!.tags.has('custom-early')).toBe(true);
  });

  test('resolves tsconfig path aliases to project files', async () => {
    const dir = makeTempProject('path-alias');

    fs.mkdirSync(path.join(dir, 'src', 'services'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'src', 'controllers'), { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'tsconfig.json'),
      JSON.stringify({
        compilerOptions: {
          experimentalDecorators: true,
          emitDecoratorMetadata: true,
          paths: { '@alias/*': ['./src/*'] },
        },
      }),
    );
    fs.writeFileSync(
      path.join(dir, 'src', 'services', 'AliasService.ts'),
      `import { Service } from '${REPO_ROOT}/lib/server/decorators';\n@Service()\nexport class AliasService { public ok() { return 1; } }\n`,
    );
    fs.writeFileSync(
      path.join(dir, 'src', 'controllers', 'AliasController.ts'),
      `import { Controller } from '${REPO_ROOT}/lib/server/decorators';\nimport { Inject } from '${REPO_ROOT}/lib/ioc/component';\nimport { AliasService } from '@alias/services/AliasService';\n@Controller('/alias')\nexport class AliasController { @Inject(AliasService) private svc!: AliasService; }\n`,
    );

    const project = await loadArchProject({ root: dir, sourceFolder: 'src' });
    const ctrlFile = project
      .files()
      .toArray()
      .find((f) => f.path === 'src/controllers/AliasController.ts');

    expect(ctrlFile).toBeDefined();
    const aliasImport = ctrlFile!.imports.find((i) => i.specifier === '@alias/services/AliasService');

    expect(aliasImport?.target).toBe('src/services/AliasService.ts');
    expect(aliasImport?.package).toBeNull();
  });

  test('supports explicit components mode without scanning files', async () => {
    const project = await loadArchProject({ components: [ExternalPackageService] });

    expect(
      project
        .components()
        .toArray()
        .map((c) => c.name),
    ).toEqual(['ExternalPackageService']);
    expect(project.files().toArray()).toEqual([]);
  });

  test('reads sourceFolder and rootFile from asena-config.ts when omitted', async () => {
    const dir = makeTempProject('asena-config');

    fs.mkdirSync(path.join(dir, 'app'), { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'asena-config.ts'),
      `export default { sourceFolder: 'app', rootFile: 'app/main.ts' };\n`,
    );
    fs.writeFileSync(path.join(dir, 'app', 'main.ts'), `export const boot = () => 'ok';\n`);
    fs.writeFileSync(
      path.join(dir, 'app', 'ConfiguredService.ts'),
      `import { Service } from '${REPO_ROOT}/lib/server/decorators';\n@Service()\nexport class ConfiguredService {}\n`,
    );

    const project = await loadArchProject({ root: dir });

    expect(
      project
        .components()
        .toArray()
        .map((c) => c.name),
    ).toEqual(['ConfiguredService']);
    expect(
      project
        .files()
        .toArray()
        .map((f) => f.path),
    ).toContain('app/main.ts');
  });
});

describe('loadArchProject loud failures', () => {
  test('fails with ArchLoadError when a file throws during import', async () => {
    const dir = makeTempProject('import-throws');

    fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'src', 'Broken.ts'), 'throw new Error("boom during import");\n');

    let caught: unknown;

    try {
      await loadArchProject({ root: dir, sourceFolder: 'src' });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(ArchLoadError);
    expect((caught as ArchLoadError).message).toContain('src/Broken.ts');
    expect((caught as ArchLoadError).message).toContain('boom during import');
  });

  test('catches process.exit during import and restores process.exit afterwards', async () => {
    const dir = makeTempProject('process-exit');

    fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'src', 'Exiter.ts'), 'process.exit(7);\nexport const x = 1;\n');

    const savedExit = process.exit;
    let caught: unknown;

    try {
      await loadArchProject({ root: dir, sourceFolder: 'src' });
    } catch (error) {
      caught = error;
    }

    expect(process.exit).toBe(savedExit);
    expect(caught).toBeInstanceOf(ArchLoadError);
    expect((caught as ArchLoadError).message).toContain('src/Exiter.ts');
    expect((caught as ArchLoadError).message).toContain('process.exit(7)');
  });

  test('fails when an import top-level await never settles within importTimeout', async () => {
    const dir = makeTempProject('import-timeout');

    fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'src', 'Hangs.ts'), 'await new Promise(() => {});\nexport const never = 1;\n');

    let caught: unknown;

    try {
      await loadArchProject({ root: dir, sourceFolder: 'src', importTimeout: 50 });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(ArchLoadError);
    expect((caught as ArchLoadError).message).toContain('src/Hangs.ts');
    expect((caught as ArchLoadError).message).toContain('50ms');
  });

  test('fails when a class uses a core component decorator without producing runtime metadata', async () => {
    const dir = makeTempProject('fake-decorator');

    fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'src', 'FakeCopy.ts'),
      'const Service = () => (_target: unknown) => {};\n@Service()\nexport class GhostService {}\n',
    );

    let caught: unknown;

    try {
      await loadArchProject({ root: dir, sourceFolder: 'src' });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(ArchLoadError);
    expect((caught as ArchLoadError).message).toContain('src/FakeCopy.ts');
    expect((caught as ArchLoadError).message).toContain('GhostService');
    expect((caught as ArchLoadError).message).toContain('experimentalDecorators');
  });

  test('fails in a real subprocess when tsconfig disables experimentalDecorators', () => {
    const dir = makeTempProject('no-exp-decorators');

    fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'tsconfig.json'),
      JSON.stringify({ compilerOptions: { experimentalDecorators: false } }),
    );
    fs.writeFileSync(
      path.join(dir, 'src', 'Dep.ts'),
      `import { Service } from '${REPO_ROOT}/lib/server/decorators/components/Service';\n@Service()\nexport class Dep {}\n`,
    );
    fs.writeFileSync(
      path.join(dir, 'src', 'Consumer.ts'),
      `import { Service } from '${REPO_ROOT}/lib/server/decorators/components/Service';\nimport { Inject } from '${REPO_ROOT}/lib/ioc/component/decorators/Inject';\nimport { Dep } from './Dep';\n@Service()\nexport class Consumer { @Inject(Dep) private dep!: Dep; }\n`,
    );
    fs.writeFileSync(
      path.join(dir, 'run.ts'),
      `import { loadArchProject, ArchLoadError } from '${REPO_ROOT}/lib/arch';\ntry {\n  await loadArchProject({ root: '${dir}', sourceFolder: 'src' });\n  console.log('UNEXPECTED_SUCCESS');\n  process.exit(2);\n} catch (e) {\n  if (e instanceof ArchLoadError) {\n    console.log(e.message);\n    process.exit(0);\n  }\n  console.error(e);\n  process.exit(3);\n}\n`,
    );

    const proc = Bun.spawnSync(['bun', 'run', path.join(dir, 'run.ts')], { cwd: dir });
    const stdout = proc.stdout.toString();

    expect(proc.exitCode).toBe(0);
    expect(stdout).toContain('src/Consumer.ts');
    expect(stdout).toContain('experimentalDecorators');
  });

  test('fails on entry file components unless ignoreEntryComponents is true', async () => {
    const dir = makeTempProject('entry-components');

    fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'src', 'index.ts'),
      `import { Service } from '${REPO_ROOT}/lib/server/decorators';\n@Service()\nexport class EntryService {}\n`,
    );
    fs.writeFileSync(
      path.join(dir, 'src', 'RealService.ts'),
      `import { Service } from '${REPO_ROOT}/lib/server/decorators';\n@Service()\nexport class RealService {}\n`,
    );

    let caught: unknown;

    try {
      await loadArchProject({ root: dir, sourceFolder: 'src', rootFile: 'src/index.ts' });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(ArchLoadError);
    expect((caught as ArchLoadError).message).toContain('src/index.ts');
    expect((caught as ArchLoadError).message).toContain('EntryService');

    const allowed = await loadArchProject({
      root: dir,
      sourceFolder: 'src',
      rootFile: 'src/index.ts',
      ignoreEntryComponents: true,
    });

    expect(
      allowed
        .components()
        .toArray()
        .map((c) => c.name),
    ).toEqual(['RealService']);
  });

  test('fails on unresolvable relative import, missing sourceFolder, no components, and unknown option keys', async () => {
    const missingImportDir = makeTempProject('missing-rel-import');

    fs.mkdirSync(path.join(missingImportDir, 'src'), { recursive: true });
    fs.writeFileSync(
      path.join(missingImportDir, 'src', 'BadImport.ts'),
      `import type { Missing } from './does-not-exist';\nimport { Service } from '${REPO_ROOT}/lib/server/decorators';\n@Service()\nexport class BadImportService { public ref?: Missing; }\n`,
    );

    await expect(loadArchProject({ root: missingImportDir, sourceFolder: 'src' })).rejects.toThrow(
      /src\/BadImport\.ts:1.*does-not-exist/,
    );

    const noSourceDir = makeTempProject('no-source');

    await expect(loadArchProject({ root: noSourceDir })).rejects.toThrow(/sourceFolder/);

    const emptySrcDir = makeTempProject('empty-src');

    fs.mkdirSync(path.join(emptySrcDir, 'src'), { recursive: true });
    fs.writeFileSync(path.join(emptySrcDir, 'src', 'plain.ts'), 'export const value = 42;\n');

    await expect(loadArchProject({ root: emptySrcDir, sourceFolder: 'src' })).rejects.toThrow(/no components found/);

    await expect(
      loadArchProject({
        components: [ExternalPackageService],
        ...({ unknownFlag: true } as Record<string, unknown>),
      }),
    ).rejects.toThrow(/unknown option 'unknownFlag'/);
  });
});
