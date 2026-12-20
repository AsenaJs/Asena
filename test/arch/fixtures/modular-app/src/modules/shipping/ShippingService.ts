import { Service } from '../../../../../../../lib/server/decorators';

@Service()
export class ShippingService {
  public ship(): string {
    return 'shipped';
  }
}
