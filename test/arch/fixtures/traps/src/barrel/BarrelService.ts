import { Service } from '../../../../../../lib/server/decorators';

@Service()
export class BarrelService {
  public ping(): string {
    return 'pong';
  }
}
