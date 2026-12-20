import { Service } from '../../../../../../lib/server/decorators';
import { fileCycleBValue } from './FileCycleB';

@Service()
export class FileCycleAService {
  public val(): string {
    return fileCycleBValue;
  }
}

export const fileCycleAValue = 'a';
