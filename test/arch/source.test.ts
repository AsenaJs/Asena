import { describe, expect, test } from 'bun:test';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  countLines,
  extractClassOutlines,
  extractImports,
  findNewExpressions,
  findTokenSequenceLines,
  parseSourceFile,
  tokenize,
} from '../../lib/arch/source';

const REPO_ROOT = path.resolve(import.meta.dir, '../..');

const collectTsFiles = (dir: string, acc: string[] = []): string[] => {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);

    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === 'dist') continue;
      collectTsFiles(full, acc);
    } else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.d.ts')) {
      acc.push(full);
    }
  }

  return acc;
};

describe('arch source tokenizer and import extractor', () => {
  test('matches Bun.Transpiler scanImports with verbatimModuleSyntax on every .ts file in lib/ and test/', () => {
    const oracle = new Bun.Transpiler({
      loader: 'ts',
      tsconfig: JSON.stringify({ compilerOptions: { verbatimModuleSyntax: true } }),
    });

    const files = [
      ...collectTsFiles(path.join(REPO_ROOT, 'lib')),
      ...collectTsFiles(path.join(REPO_ROOT, 'test')),
    ].sort();

    expect(files.length).toBeGreaterThan(100);

    const mismatches: { file: string; expected: string[]; actual: string[] }[] = [];

    for (const file of files) {
      const source = fs.readFileSync(file, 'utf-8');
      const oraclePaths = oracle
        .scanImports(source)
        .map((entry) => entry.path)
        .sort();
      const actualPaths = extractImports(source, file)
        .filter((entry) => !entry.typeOnly)
        .map((entry) => entry.specifier)
        .sort();

      if (JSON.stringify(actualPaths) !== JSON.stringify(oraclePaths)) {
        mismatches.push({
          file: path.relative(REPO_ROOT, file),
          expected: oraclePaths,
          actual: actualPaths,
        });
      }
    }

    expect(mismatches).toEqual([]);
  });

  test('ignores imports inside comments, strings, and template literals', () => {
    const source = [
      'const a = "import { Fake1 } from \'./fake1\'";',
      'const b = \'import { Fake2 } from "./fake2"\';',
      'const c = `import { Fake3 } from "./fake3"`;',
      '// import { Fake4 } from "./fake4"',
      '/* import { Fake5 } from "./fake5" */',
      'import { Real } from "./real";',
    ].join('\n');

    const imports = extractImports(source);

    expect(imports.map((i) => ({ specifier: i.specifier, line: i.line, typeOnly: i.typeOnly }))).toEqual([
      { specifier: './real', line: 6, typeOnly: false },
    ]);
  });

  test('distinguishes import type, mixed { type A, b }, export ... from, and import = require()', () => {
    const source = [
      'import type { TypeOnly } from "./type-only";',
      'import { type A, b } from "./mixed";',
      'import { type OnlyA, type OnlyB } from "./all-type";',
      'export { foo, type Bar } from "./reexport-value";',
      'export { type Baz } from "./reexport-type";',
      'export type * from "./reexport-star-type";',
      'export * from "./reexport-star";',
      'import legacy = require("./legacy");',
      'import type legacyType = require("./legacy-type");',
      'const dyn = await import("./dynamic");',
      'type Lazy = import("./type-call").Something;',
    ].join('\n');

    const imports = extractImports(source);

    expect(
      imports.map((i) => ({
        specifier: i.specifier,
        typeOnly: i.typeOnly,
        dynamic: i.dynamic,
        line: i.line,
      })),
    ).toEqual([
      { specifier: './type-only', typeOnly: true, dynamic: false, line: 1 },
      { specifier: './mixed', typeOnly: false, dynamic: false, line: 2 },
      { specifier: './all-type', typeOnly: true, dynamic: false, line: 3 },
      { specifier: './reexport-value', typeOnly: false, dynamic: false, line: 4 },
      { specifier: './reexport-type', typeOnly: true, dynamic: false, line: 5 },
      { specifier: './reexport-star-type', typeOnly: true, dynamic: false, line: 6 },
      { specifier: './reexport-star', typeOnly: false, dynamic: false, line: 7 },
      { specifier: './legacy', typeOnly: false, dynamic: false, line: 8 },
      { specifier: './legacy-type', typeOnly: true, dynamic: false, line: 9 },
      { specifier: './dynamic', typeOnly: false, dynamic: true, line: 10 },
    ]);
  });

  test('handles regex literals containing quotes and disambiguates division vs regex', () => {
    const source = [
      'const quoteRegex = /"\'\\/`import "x"`/gi;',
      'const ratio = a / b / c;',
      'const grouped = (a + b) / 2;',
      'function check(x: string) {',
      '  if (x) /import "nope"/.test(x);',
      '  return /"quoted"/.test(x);',
      '}',
      'import { After } from "./after-regex";',
    ].join('\n');

    const tokens = tokenize(source);
    const regexTokens = tokens.filter((t) => t.kind === 'regex');

    expect(regexTokens.map((t) => t.value)).toEqual(['/"\'\\/`import "x"`/gi', '/import "nope"/', '/"quoted"/']);
    expect(extractImports(source).map((i) => ({ specifier: i.specifier, line: i.line }))).toEqual([
      { specifier: './after-regex', line: 8 },
    ]);
  });

  test('handles nested template literals without losing brace balance', () => {
    const source = [
      'const tpl = `outer ${`inner ${a ? `deep ${1}` : "import \'x\'"}`} ${require("./in-expr")}`;',
      'const after = `plain`;',
      'import { Real } from "./after-nested";',
    ].join('\n');

    const imports = extractImports(source);

    expect(imports.map((i) => ({ specifier: i.specifier, line: i.line }))).toEqual([
      { specifier: './in-expr', line: 1 },
      { specifier: './after-nested', line: 3 },
    ]);
  });

  test('tracks accurate 1-based line numbers with CRLF and shebang', () => {
    const source = ['#!/usr/bin/env bun', 'import { A } from "./a";', '', 'import { B } from "./b";'].join('\r\n');

    expect(countLines(source)).toBe(4);
    expect(extractImports(source).map((i) => ({ specifier: i.specifier, line: i.line }))).toEqual([
      { specifier: './a', line: 2 },
      { specifier: './b', line: 4 },
    ]);
  });

  test('extracts class outlines with decorators, members, and distinct token ranges', () => {
    const source = [
      '@Controller("/users")',
      'export class UserController extends BaseController {',
      '  @Inject(UserService)',
      '  private userService!: UserService',
      '',
      '  @Get("/")',
      '  public async list() {',
      '    return this.userService.findAll();',
      '  }',
      '}',
      '',
      '@Service()',
      'class HelperService {',
      '  public run() {}',
      '}',
    ].join('\n');

    const classes = extractClassOutlines(source);

    expect(classes.length).toBe(2);
    expect(classes[0].name).toBe('UserController');
    expect(classes[0].line).toBe(2);
    expect(classes[0].exported).toBe(true);
    expect(classes[0].extendsName).toBe('BaseController');
    expect(classes[0].decorators).toEqual([{ name: 'Controller', line: 1 }]);
    expect(classes[0].members.map((m) => ({ name: m.name, kind: m.kind, line: m.line }))).toEqual([
      { name: 'userService', kind: 'field', line: 4 },
      { name: 'list', kind: 'method', line: 7 },
    ]);

    expect(classes[1].name).toBe('HelperService');
    expect(classes[1].line).toBe(13);
    expect(classes[1].exported).toBe(false);
    expect(classes[1].decorators).toEqual([{ name: 'Service', line: 12 }]);
    expect(classes[0].endTokenIndex).toBeLessThan(classes[1].startTokenIndex);
  });

  test('handles .tsx imports via Bun.Transpiler and returns null class lines rather than wrong lines', () => {
    const source = [
      'import type { Props } from "./types";',
      'import { helper } from "./helper";',
      '',
      '@FrontendController("/ui")',
      'export class UiPage {',
      '  public render(props: Props) {',
      '    return <div>{"text\'s " + helper(props)}</div>;',
      '  }',
      '}',
    ].join('\n');

    const parsed = parseSourceFile(source, 'src/UiPage.tsx');

    expect(parsed.isJsx).toBe(true);
    expect(parsed.imports.map((i) => ({ specifier: i.specifier, typeOnly: i.typeOnly, line: i.line }))).toEqual([
      { specifier: './types', typeOnly: true, line: 1 },
      { specifier: './helper', typeOnly: false, line: 2 },
    ]);
    expect(parsed.classes.length).toBe(1);
    expect(parsed.classes[0].name).toBe('UiPage');
    expect(parsed.classes[0].line).toBeNull();
    expect(parsed.classes[0].decorators.map((d) => d.name)).toEqual(['FrontendController']);
  });

  test('matches token sequences and new expressions while ignoring comments and strings', () => {
    const source = [
      'const text = "process.env.SECRET new UserService()";',
      '// process.env.COMMENTED new UserService()',
      'const port = process.env.PORT;',
      'const svc = new UserService();',
      'const other = obj.process.env;',
    ].join('\n');

    const tokens = tokenize(source);

    expect(findTokenSequenceLines(tokens, 'process.env')).toEqual([3]);
    expect(findNewExpressions(tokens)).toEqual([{ qualifier: null, name: 'UserService', line: 4 }]);
  });
});
