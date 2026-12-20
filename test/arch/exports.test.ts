import { describe, expect, test } from 'bun:test';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import manifest from '../../package.json';
import * as rootIndex from '../../index';
import * as arch from '../../lib/arch';

const REPO_ROOT = path.resolve(import.meta.dir, '../..');
const DIST_ARCH_ENTRY = path.join(REPO_ROOT, 'dist', 'lib', 'arch', 'index.js');
const DIST_ARCH_TYPES = path.join(REPO_ROOT, 'dist', 'lib', 'arch', 'index.d.ts');
const DIST_DECORATORS_ENTRY = path.join(REPO_ROOT, 'dist', 'lib', 'server', 'decorators', 'index.js');

describe('@asenajs/asena/arch package export', () => {
  test('maps ./arch in package.json to dist/lib/arch/index.{js,d.ts}', () => {
    expect(manifest.exports['./arch']).toEqual({
      import: './dist/lib/arch/index.js',
      types: './dist/lib/arch/index.d.ts',
    });
  });

  test('is not re-exported from root index.ts and exposes the public API', () => {
    expect('loadArchProject' in rootIndex).toBe(false);
    expect('presets' in rootIndex).toBe(false);
    expect(typeof arch.loadArchProject).toBe('function');
    expect(typeof arch.presets.recommended).toBe('function');
    expect(typeof arch.presets.strict).toBe('function');
    expect(typeof arch.ArchLoadError).toBe('function');
    expect(typeof arch.ArchRuleError).toBe('function');
  });

  test('resolves @asenajs/asena/arch through the package export map', async () => {
    expect(fs.existsSync(DIST_ARCH_ENTRY)).toBe(true);
    expect(fs.existsSync(DIST_ARCH_TYPES)).toBe(true);

    const publicApi = await import('@asenajs/asena/arch');

    expect(typeof publicApi.loadArchProject).toBe('function');
    expect(typeof publicApi.presets.recommended).toBe('function');
    expect(typeof publicApi.presets.strict).toBe('function');
    expect(typeof publicApi.ArchLoadError).toBe('function');
    expect(typeof publicApi.ArchRuleError).toBe('function');
  });

  test('built dist/lib/arch/index.js works from a script outside the repo tree', () => {
    expect(fs.existsSync(DIST_ARCH_ENTRY)).toBe(true);

    const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'asena-arch-pkg-'));

    try {
      fs.writeFileSync(
        path.join(outDir, 'tsconfig.json'),
        JSON.stringify({ compilerOptions: { experimentalDecorators: true, emitDecoratorMetadata: true } }),
      );
      fs.writeFileSync(
        path.join(outDir, 'check.ts'),
        [
          `import { loadArchProject, presets } from '${DIST_ARCH_ENTRY}';`,
          `import { Service, Controller } from '${DIST_DECORATORS_ENTRY}';`,
          `@Service()`,
          `class PkgService {}`,
          `@Controller('/pkg')`,
          `class PkgController {}`,
          `const app = await loadArchProject({ components: [PkgService, PkgController] });`,
          `app.verify(presets.recommended(app));`,
          `app.controllers().should().haveNameMatching('*Controller').verify();`,
          `let failed = false;`,
          `try {`,
          `  app.controllers().should().haveNameMatching('*Service').verify();`,
          `} catch {`,
          `  failed = true;`,
          `}`,
          `if (!failed) process.exit(2);`,
          `console.log('DIST_ARCH_OK');`,
        ].join('\n'),
      );

      const proc = Bun.spawnSync(['bun', 'run', path.join(outDir, 'check.ts')], { cwd: outDir });

      expect(proc.exitCode).toBe(0);
      expect(proc.stdout.toString()).toContain('DIST_ARCH_OK');
    } finally {
      fs.rmSync(outDir, { recursive: true, force: true });
    }
  });
});
