import { Service } from '../../../../../lib/server/decorators';
import { Inject } from '../../../../../lib/ioc/component';

export class BaseRepository {
  public findAll(): unknown[] {
    return [];
  }
}

export function FakeRepository(options: { databaseService: string; name?: string }) {
  return function <T extends new () => BaseRepository>(target: T): T {
    @Service(options.name || target.name)
    class RepositoryServiceClass extends (target as unknown as typeof BaseRepository) {}

    Inject(options.databaseService)(RepositoryServiceClass.prototype, '_db');

    Object.defineProperty(RepositoryServiceClass, 'name', {
      value: target.name,
      writable: false,
      configurable: true,
    });

    return RepositoryServiceClass as unknown as T;
  };
}
