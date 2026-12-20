import { Controller } from '../../../../../../lib/server/decorators';
import { Get, Post } from '../../../../../../lib/server/web/decorators';
import { Inject } from '../../../../../../lib/ioc/component';
import { Protected, Public } from '../../../../../../lib/auth';
import { AuthMiddleware, CreateUserValidator } from '../middlewares/AuthMiddleware';
import { UserService } from '../services/UserService';

@Controller({ path: '/admin', middlewares: [AuthMiddleware] })
@Protected()
export class AdminController {
  @Inject(UserService)
  private userService!: UserService;

  @Get('/users')
  public listUsers() {
    return this.userService.listUsers();
  }

  @Post({ path: '/users', validator: CreateUserValidator })
  public createUser() {
    return this.userService.listUsers();
  }
}

@Controller('/public')
export class HealthController {
  @Get('/health')
  @Public()
  public health() {
    return 'ok';
  }
}
