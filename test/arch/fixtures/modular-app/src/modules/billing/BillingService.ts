import { Service } from '../../../../../../../lib/server/decorators';
import { Inject } from '../../../../../../../lib/ioc/component';
import { BillingInternalHelper } from './internal/BillingInternal';

@Service()
export class BillingService {
  @Inject(BillingInternalHelper)
  private helper!: BillingInternalHelper;

  public charge(amount: number): number {
    return amount + this.helper.computeTax(amount);
  }
}
