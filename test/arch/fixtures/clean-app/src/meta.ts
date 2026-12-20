import { defineTypedMetadata, getOwnTypedMetadata } from '../../../../../lib/utils/typedMetadata';

export const TX_RECORD_KEY = Symbol.for('arch.test.txRecord');
export const AUDIT_MAP_KEY = Symbol.for('arch.test.auditMap');
export const SERVICE_META_KEY = Symbol.for('arch.test.serviceMeta');

export function Transactional(): MethodDecorator {
  return (target: object, propertyKey: string | symbol) => {
    const existing = getOwnTypedMetadata<Record<string, boolean>>(TX_RECORD_KEY, target.constructor) ?? {};

    existing[String(propertyKey)] = true;
    defineTypedMetadata(TX_RECORD_KEY, existing, target.constructor);
  };
}

export function Audited(): MethodDecorator {
  return (target: object, propertyKey: string | symbol) => {
    const existing = getOwnTypedMetadata<Map<string, string>>(AUDIT_MAP_KEY, target.constructor) ?? new Map();

    existing.set(String(propertyKey), 'audited');
    defineTypedMetadata(AUDIT_MAP_KEY, existing, target.constructor);
  };
}

export function MarkedService(): ClassDecorator {
  return (target: Function) => {
    defineTypedMetadata(SERVICE_META_KEY, true, target);
  };
}
