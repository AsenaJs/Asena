import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import * as fileHelper from '../../lib/ioc/helper/fileHelper';
import { AsenaServerFactory } from '../../lib/server';
import { Service } from '../../lib/server/decorators';
import type { Class } from '../../lib/server/types';
import { createCapturingLogger } from '../../lib/test/harness/silentLogger';

const BUILD_COMPONENTS_KEY = Symbol.for('asena.buildComponents');

@Service('ConfigFileReadService')
class ConfigFileReadService {}

const boot = async (components?: Class[]): Promise<string[]> => {
  const { logger, entries } = createCapturingLogger();

  await AsenaServerFactory.create({ headless: true, logger, components });

  return entries.filter((entry) => entry.level === 'warn').map((entry) => entry.message);
};

describe('AsenaServerFactory and asena-config.ts', () => {
  const store = globalThis as unknown as Record<symbol, Class[] | undefined>;
  let readConfigFile: ReturnType<typeof spyOn<typeof fileHelper, 'readConfigFile'>>;

  beforeEach(() => {
    readConfigFile = spyOn(fileHelper, 'readConfigFile').mockResolvedValue(null);
  });

  afterEach(() => {
    readConfigFile.mockRestore();
    delete store[BUILD_COMPONENTS_KEY];
  });

  test('does not read the file when the components are listed', async () => {
    const warnings = await boot([ConfigFileReadService]);

    expect(readConfigFile).not.toHaveBeenCalled();
    expect(warnings).not.toContain('asena-config file not found');
  });

  test('does not read the file when `asena build` published the components', async () => {
    store[BUILD_COMPONENTS_KEY] = [ConfigFileReadService];

    const warnings = await boot();

    expect(readConfigFile).not.toHaveBeenCalled();
    expect(warnings).not.toContain('asena-config file not found');
  });

  test('reads the file when the components have to be found', async () => {
    const warnings = await boot([]);

    expect(readConfigFile).toHaveBeenCalledTimes(1);
    expect(warnings).toContain('asena-config file not found');
  });
});
