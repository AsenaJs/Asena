import { describe, expect, test } from 'bun:test';
import {
  componentName,
  describeComponent,
  describeConfig,
  describeDependencies,
  describeRoutes,
} from '../../lib/devtools/snapshot';
import { Config, Controller, Service } from '../../lib/server/decorators';
import { Get } from '../../lib/server/web/decorators';
import { Inject } from '../../lib/ioc/component';

@Service()
class HelperRepo {}

@Controller('/items')
class HelperController {
  @Inject(HelperRepo)
  private repo!: HelperRepo;

  @Get('/')
  public list() {
    return this.repo;
  }
}

@Config()
class HelperConfig {
  public onError() {
    return new Response('err');
  }
}

describe('shared snapshot helpers', () => {
  test('describe components, dependencies, routes, and config from { name, Class } without a container', () => {
    const repoDesc = describeComponent({ name: componentName(HelperRepo), Class: HelperRepo });
    const ctrlDesc = describeComponent({ name: componentName(HelperController), Class: HelperController });
    const deps = describeDependencies(HelperController);
    const routes = describeRoutes([{ name: componentName(HelperController), Class: HelperController }]);
    const config = describeConfig([{ name: componentName(HelperConfig), Class: HelperConfig }]);

    expect(repoDesc.name).toBe('HelperRepo');
    expect(repoDesc.type).toBe('SERVICE');
    expect(ctrlDesc.type).toBe('CONTROLLER');
    expect(deps).toEqual([{ field: 'repo', target: 'HelperRepo', kind: 'inject' }]);
    expect(routes).toHaveLength(1);
    expect(routes[0].path).toBe('/items/');
    expect(routes[0].httpMethod).toBe('GET');
    expect(config.component).toBe('HelperConfig');
    expect(config.hasOnError).toBe(true);
  });
});
