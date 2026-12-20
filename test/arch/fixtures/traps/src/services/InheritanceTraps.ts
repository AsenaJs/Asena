import { Service } from '../../../../../../lib/server/decorators';
import { Inject } from '../../../../../../lib/ioc/component';

@Service()
export class AlphaService {}

@Service()
export class BetaService {}

@Service()
export class GammaService {}

@Service()
export class BaseWorker {
  @Inject(AlphaService)
  protected alpha!: AlphaService;

  @Inject(BetaService)
  protected shared!: BetaService;
}

@Service()
export class ChildWorker extends BaseWorker {
  @Inject(GammaService)
  protected override shared!: GammaService;

  public work() {
    return [this.alpha, this.shared];
  }
}
