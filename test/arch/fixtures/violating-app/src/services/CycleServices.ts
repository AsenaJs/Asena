import { Service } from '../../../../../../lib/server/decorators';
import { Inject } from '../../../../../../lib/ioc/component';

@Service()
export class CycleA {
  @Inject('CycleB')
  private b!: unknown;

  public run() {
    return this.b;
  }
}

@Service()
export class CycleB {
  @Inject('CycleA')
  private a!: unknown;

  public run() {
    return this.a;
  }
}
