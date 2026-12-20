import { Controller } from '../../../../../../lib/server/decorators';
import { Get, Post } from '../../../../../../lib/server/web/decorators';
import { Inject } from '../../../../../../lib/ioc/component';
import { UserRepository } from '../repositories/UserRepository';
import { Tx } from '../meta';

@Controller('/admin')
export class UserController {
  @Inject(UserRepository)
  private userRepository!: UserRepository;

  @Get('/users/:id')
  @Tx()
  public getById() {
    return this.userRepository.findAll();
  }

  @Get('/users/:userId')
  public getByUserId() {
    return new UserRepository().findAll();
  }

  @Post('/users')
  public create() {
    return 'created';
  }
}
