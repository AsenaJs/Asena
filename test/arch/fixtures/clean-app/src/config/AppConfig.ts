import { Config } from '../../../../../../lib/server/decorators';

@Config()
export class AppConfig {
  public port(): string {
    return process.env.PORT ?? '3000';
  }
}
