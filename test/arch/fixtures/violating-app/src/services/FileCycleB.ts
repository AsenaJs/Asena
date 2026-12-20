import { Service } from '../../../../../../lib/server/decorators';
import { fileCycleAValue } from './FileCycleA';

@Service()
export class FileCycleBService {
  public val(): string {
    return fileCycleAValue;
  }
}

export const fileCycleBValue = 'b';
