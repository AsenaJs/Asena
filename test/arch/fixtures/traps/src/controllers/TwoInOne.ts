import { Controller, Middleware } from '../../../../../../lib/server/decorators';
import { Get, Post } from '../../../../../../lib/server/web/decorators';
import { Protected, Public } from '../../../../../../lib/auth';
import { UserRepository } from '../repositories/UserRepository';
import { BarrelService } from '../barrel';

@Middleware()
export class AuditMiddleware {
  public async handle(_ctx: unknown, next: () => Promise<void>) {
    await next();
  }
}

@Controller({ path: '/users', middlewares: [AuditMiddleware] })
@Protected()
export class FirstController {
  @Get('/')
  public list() {
    return new UserRepository().findAll();
  }

  @Post('/public')
  @Public()
  public open() {
    return 'ok';
  }
}

@Controller('/health')
export class SecondController {
  @Get('/')
  public ping() {
    return new BarrelService().ping();
  }
}
