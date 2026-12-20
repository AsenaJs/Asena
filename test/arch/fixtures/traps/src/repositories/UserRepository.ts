import { BaseRepository, FakeRepository } from '../fakeDrizzle';

@FakeRepository({ databaseService: 'PrimaryDb' })
export class UserRepository extends BaseRepository {
  public findByEmail(email: string): string {
    return email;
  }
}
