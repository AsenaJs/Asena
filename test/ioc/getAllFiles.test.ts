import { describe, expect, test } from 'bun:test';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { getAllFiles } from '../../lib/ioc/helper/fileHelper';

describe('getAllFiles', () => {
  test('lists files in code unit order, the same for every locale', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'asena-order-'));

    try {
      for (const name of ['b.ts', 'ä.ts', '_c.ts', 'a.ts', 'Z.ts']) {
        fs.writeFileSync(path.join(root, name), '');
      }

      const names = getAllFiles(root).map((file) => path.basename(file));

      expect(names).toEqual(['Z.ts', '_c.ts', 'a.ts', 'b.ts', 'ä.ts']);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
