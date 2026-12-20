import { Service } from '../../../../../../../lib/server/decorators';
import { Inject } from '../../../../../../../lib/ioc/component';
import { BillingService } from '../billing/index';

@Service()
export class OrderService {
  @Inject(BillingService)
  private billing!: BillingService;

  @Inject('BillingService')
  private billingByName!: BillingService;

  public place(amount: number): number {
    void this.billingByName;
    return this.billing.charge(amount);
  }
}
