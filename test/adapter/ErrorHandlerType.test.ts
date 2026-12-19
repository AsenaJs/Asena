import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';

const root = join(import.meta.dir, '..', '..');
const fixture = join(import.meta.dir, 'fixtures', 'strictHandlers.ts');

describe('ErrorHandler / NotFoundHandler and the @Config hooks', () => {
  test('a strict consumer declines by returning nothing, with no cast', () => {
    const result = Bun.spawnSync(
      [process.execPath, 'check', '--no-script', '--strict', '-p', 'tsconfig.typecheck.json', fixture],
      { cwd: root },
    );

    expect(result.exitCode, `${result.stdout}${result.stderr}`).toBe(0);
  }, 30_000);
});
