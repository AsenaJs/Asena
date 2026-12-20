import { Service } from '../../../../../../lib/server/decorators';

const STEREOTYPES = Symbol.for('asena.stereotypes');

@Service()
export class StereotypedRepository {
  public static readonly [STEREOTYPES] = ['repository', 'audit-store'];

  public record(): void {}
}
