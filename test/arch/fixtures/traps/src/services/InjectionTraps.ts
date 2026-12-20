import { Service } from '../../../../../../lib/server/decorators';
import { Implements, Inject, Strategy } from '../../../../../../lib/ioc/component';

@Service('StringTarget')
export class StringNamedService {
  public value(): string {
    return 'ok';
  }
}

@Service()
export class TupleTarget {
  public label(): string {
    return 'tuple';
  }
}

@Service()
@Implements('Notifier')
export class EmailNotifier {
  public send(): void {}
}

@Service()
@Implements('Notifier')
export class SmsNotifier {
  public send(): void {}
}

@Service()
@Implements('Mailer')
export class SmtpMailer {
  public mail(): void {}
}

export class LateService {}

@Service()
export class EarlyConsumer {
  @Inject(LateService)
  private late!: LateService;

  @Inject('StringTarget')
  private byString!: StringNamedService;

  @Inject([TupleTarget, (t: TupleTarget) => t])
  private byTuple!: TupleTarget;

  @Inject('Mailer')
  private mailer!: SmtpMailer;

  @Strategy('Notifier')
  private notifiers!: (EmailNotifier | SmsNotifier)[];

  @Strategy('NoImplementationsKey')
  private emptyStrategies!: unknown[];

  public run() {
    return [this.late, this.byString, this.byTuple, this.mailer, this.notifiers, this.emptyStrategies];
  }
}

Service('CustomLateName')(LateService);
