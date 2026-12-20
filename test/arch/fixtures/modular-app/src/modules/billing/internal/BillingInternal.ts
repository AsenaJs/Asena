import { Service } from '../../../../../../../../lib/server/decorators';

@Service()
export class BillingInternalHelper {
  public computeTax(amount: number): number {
    return amount * 0.1;
  }
}
