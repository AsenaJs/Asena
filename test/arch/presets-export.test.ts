import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ArchRuleError, loadArchProject, presets, type ArchProject } from '../../lib/arch';

const REPO_ROOT = path.resolve(import.meta.dir, '../..');
const CLEAN_FIXTURE = path.join(import.meta.dir, 'fixtures', 'clean-app');
const VIOLATING_FIXTURE = path.join(import.meta.dir, 'fixtures', 'violating-app');
const tempDirs: string[] = [];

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

describe('presets and graph exports', () => {
  test('recommended and strict presets pass on clean app', () => {
    expect(() => cleanApp.verify(presets.recommended(cleanApp))).not.toThrow();
    expect(() => cleanApp.verify(presets.strict(cleanApp))).not.toThrow();
  });

  test('recommended and strict presets fail loudly on violating app', () => {
    let recError: ArchRuleError | null = null;

    try {
      badApp.verify(presets.recommended(badApp));
    } catch (error) {
      recError = error as ArchRuleError;
    }

    expect(recError).toBeInstanceOf(ArchRuleError);
    expect(recError!.violations.length).toBeGreaterThanOrEqual(6);

    let strictError: ArchRuleError | null = null;

    try {
      badApp.verify(presets.strict(badApp));
    } catch (error) {
      strictError = error as ArchRuleError;
    }

    expect(strictError).toBeInstanceOf(ArchRuleError);
    expect(strictError!.violations.length).toBeGreaterThan(recError!.violations.length);
  });

  test('strict preset catches console usage and both presets allow empty optional selections', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'asena-arch-preset-'));

    tempDirs.push(dir);
    fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'src', 'Minimal.ts'),
      `import { Service } from '${REPO_ROOT}/lib/server/decorators';\n@Service()\nexport class MinimalService { public ok() { return 1; } }\n`,
    );

    const minimal = await loadArchProject({ root: dir, sourceFolder: 'src' });

    expect(() => minimal.verify(presets.recommended(minimal))).not.toThrow();
    expect(() => minimal.verify(presets.strict(minimal))).not.toThrow();

    const consoleDir = fs.mkdtempSync(path.join(os.tmpdir(), 'asena-arch-console-'));

    tempDirs.push(consoleDir);
    fs.mkdirSync(path.join(consoleDir, 'src'), { recursive: true });
    fs.writeFileSync(
      path.join(consoleDir, 'src', 'Noisy.ts'),
      `import { Service } from '${REPO_ROOT}/lib/server/decorators';\n@Service()\nexport class NoisyService { public log() { console.log('hi'); } }\n`,
    );

    const noisy = await loadArchProject({ root: consoleDir, sourceFolder: 'src' });

    expect(() => noisy.verify(presets.recommended(noisy))).not.toThrow();
    expect(() => noisy.verify(presets.strict(noisy))).toThrow(/references 'console'/);
  });

  test('toMermaid, toDot, and toJSON export deterministic graph descriptions', () => {
    const mermaid = cleanApp.toMermaid();
    const dot = cleanApp.toDot();
    const json = cleanApp.toJSON();

    expect(mermaid).toContain('flowchart LR');
    expect(mermaid).toContain('AdminController -->|inject| UserService');
    expect(mermaid).toContain('UserService -->|inject| UserRepository');

    expect(dot).toContain('digraph architecture {');
    expect(dot).toContain('"AdminController" -> "UserService" [label="inject"];');

    expect(json.components.some((c) => c.name === 'AdminController' && c.kind === 'controller')).toBe(true);
    expect(json.routes.some((r) => r.controller === 'AdminController' && r.path === '/admin/users')).toBe(true);
    expect(cleanApp.toMermaid()).toBe(mermaid);
    expect(cleanApp.toDot()).toBe(dot);
    expect(cleanApp.toJSON()).toEqual(json);
  });
});
