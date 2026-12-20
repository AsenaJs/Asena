import * as cp from 'node:child_process';
import { Service } from '../../../../../../lib/server/decorators';
import { Inject } from '../../../../../../lib/ioc/component';
import { UserRepository } from '../repositories/UserRepository';

@Service()
export class UserService {
  @Inject(UserRepository)
  private userRepository!: UserRepository;

  @Inject('MissingDependency')
  private missing!: unknown;

  @Inject(UserRepository)
  private unusedRepo!: UserRepository;

  public list(): string[] {
    void cp.exec;
    void this.missing;
    const fakeEnv = 'process.env.IN_STRING';

    void fakeEnv;
    const realEnv = process.env.LEAKED_ENV;

    void realEnv;
    return this.userRepository.findAll();
  }
}

@Service()
export class OrphanService {
  public ping(): string {
    return 'orphan';
  }
}

@Service()
class UnexportedService {
  public hidden(): boolean {
    return true;
  }
}

export const unexportedRef = UnexportedService.name;
