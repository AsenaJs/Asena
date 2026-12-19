import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';

const root = join(import.meta.dir, '..', '..', '..');
const fixture = join(import.meta.dir, 'fixtures', 'strictOnMessage.ts');

describe('AsenaWebSocketService.onMessage', () => {
  test('takes every type a binaryType delivers, and a (ws, message: Buffer | string) override still compiles', () => {
    const result = Bun.spawnSync(
      [process.execPath, 'check', '--no-script', '--strict', '-p', 'tsconfig.typecheck.json', fixture],
      { cwd: root },
    );

    expect(result.exitCode, `${result.stdout}${result.stderr}`).toBe(0);
  }, 30_000);
});
