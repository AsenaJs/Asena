import { Middleware } from '../../../../../../lib/server/decorators';

@Middleware()
export class AuthMiddleware {
  public async handle(_ctx: unknown, next: () => Promise<void>) {
    await next();
  }
}

@Middleware({ validator: true })
export class CreateUserValidator {
  public json() {
    return {};
  }
}
