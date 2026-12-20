import { Service } from '../../../../../../lib/server/decorators';

@Service()
class HiddenInternalService {
  public secret(): string {
    return 'hidden';
  }
}

export const hiddenName = HiddenInternalService.name;
