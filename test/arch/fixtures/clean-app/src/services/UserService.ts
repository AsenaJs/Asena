import * as path from 'node:path';
import { Service } from '../../../../../../lib/server/decorators';
import { Implements, Inject, Scope, Strategy } from '../../../../../../lib/ioc/component';
import { ICoreServiceNames } from '../../../../../../lib/ioc/types/ICoreServiceNamesType';
import { UserRepository } from '../repositories/UserRepository';
import { Audited, MarkedService, Transactional } from '../meta';

export class BaseDomainService {
  public baseLabel(): string {
    return 'domain';
  }
}

@Service()
@Implements('Greeter')
export class EnglishGreeter {
  public greet(): string {
    return 'hello';
  }
}

@Service({ scope: Scope.PROTOTYPE })
export class RequestContextHelper {
  public id(): string {
    return path.basename('/req/1');
  }
}

@Service()
@MarkedService()
export class UserService extends BaseDomainService {
  @Inject(UserRepository)
  private userRepository!: UserRepository;

  @Inject(ICoreServiceNames.SERVER_LOGGER)
  private logger!: unknown;

  @Inject(RequestContextHelper)
  private helper!: RequestContextHelper;

  @Strategy('Greeter')
  private greeters!: EnglishGreeter[];

  @Strategy('OptionalHooks')
  private optionalHooks!: unknown[];

  @Transactional()
  @Audited()
  public listUsers(): string[] {
    void this.logger;
    void this.helper;
    void this.greeters;
    void this.optionalHooks;
    return this.userRepository.findAll();
  }
}

@Service()
export class ProtectedBaseService {
  @Inject(UserRepository)
  protected inheritedRepo!: UserRepository;
}

@Service()
export class SubUserService extends ProtectedBaseService {
  public load(): string[] {
    return this.inheritedRepo.findAll();
  }
}
