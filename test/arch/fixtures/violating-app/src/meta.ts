import { defineTypedMetadata, getOwnTypedMetadata } from '../../../../../lib/utils/typedMetadata';

export const TX_KEY = Symbol.for('arch.violating.tx');

export function Tx(): MethodDecorator {
  return (target: object, propertyKey: string | symbol) => {
    const existing = getOwnTypedMetadata<Record<string, boolean>>(TX_KEY, target.constructor) ?? {};

    existing[String(propertyKey)] = true;
    defineTypedMetadata(TX_KEY, existing, target.constructor);
  };
}
