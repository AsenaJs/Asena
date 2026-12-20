import { Service } from '../../../../../../lib/server/decorators';

const STEREOTYPES = Symbol.for('asena.stereotypes');

@Service()
export class UserRepository {
  public static readonly [STEREOTYPES] = ['repository'];

  public findAll(): string[] {
    return ['alice'];
  }
}
