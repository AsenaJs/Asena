import * as path from 'node:path';
import type { Container } from '../ioc/Container';
import type { ContainerService, Dependencies, DependencyClasses, Strategies } from '../ioc/types';
import { ComponentConstants } from '../ioc/constants';
import { ComponentType } from '../ioc/types/decorators/ComponentType';
import { Scope } from '../ioc/component/Scope';
import { resolveDependencyName } from '../ioc/helper/iocHelper';
import { collectValueFields } from '../ioc/helper/valueResolver';
import {
  getChainedTypedMetadata,
  getChainedTypedMetadataList,
  getOwnTypedMetadata,
  getPrototypeChainOf,
  getTypedMetadata,
} from '../utils/typedMetadata';
import { ASENA_CONTEXT_CONTRACT, resolveContextContract } from '../adapter/RequestContract';
import type { Route } from '../adapter';
import type { PageRoute } from '../server/web/decorators/Page';
import type { Class } from '../server/types';
import type { AsenaConfig, GlobalMiddlewareEntry } from '../server/config';
import type { EventHandlerMetadata } from '../server/event/types';
import type { MessageHandlerMetadata } from '../server/microservice/types';
import { DEFAULT_TRANSPORT_NAME } from '../server/microservice/types';
import type { CatchHandlerMetadata, ExceptionType, NotFoundHandlerMetadata } from '../server/exception/types';
import { HTTP_EXCEPTION, HttpException } from '../adapter/types/HttpException';
import type {
  DevtoolsCatch,
  DevtoolsCaughtType,
  DevtoolsComponent,
  DevtoolsComponentType,
  DevtoolsConfig,
  DevtoolsDependency,
  DevtoolsEventHandler,
  DevtoolsExceptionHandler,
  DevtoolsGlobalMiddleware,
  DevtoolsHttpMethod,
  DevtoolsMessageHandler,
  DevtoolsPage,
  DevtoolsRoute,
  DevtoolsSchedule,
  DevtoolsSnapshot,
  DevtoolsWebSocket,
} from './protocol';

/**
 * Minimal component identity required to describe a component from its class metadata.
 * @internal
 */
export interface ComponentDescriptor {
  name: string;
  Class: Class;
}

interface ComponentEntry extends ComponentDescriptor {
  entry: ContainerService;
}

const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** @internal */
export const componentName = (Class: Class): string =>
  getTypedMetadata<string>(ComponentConstants.NameKey, Class) || Class.name;

// Own-only, like PrepareMiddlewareService and PrepareValidatorService: an undecorated subclass
// never resolves to its base's name.
/** @internal */
export const middlewareName = (Class: Class): string =>
  getOwnTypedMetadata<string>(ComponentConstants.NameKey, Class) || Class.name;

// The rule PrepareEventService, PrepareMicroserviceService and UlakMessages each implement.
const joinPattern = (prefix: string, pattern: string, applyPrefix: boolean): string => {
  if (!applyPrefix || !prefix) return pattern;
  if (!pattern) return prefix;
  return `${prefix}.${pattern}`;
};

/**
 * User components, each once. Core services share the container but carry no component marker,
 * and an `@Implements` alias reaches the same entry under a second key.
 */
const collectComponents = (container: Container): ComponentEntry[] => {
  const seen = new Set<ContainerService>();
  const components: ComponentEntry[] = [];

  for (const value of Object.values(container.services)) {
    for (const entry of Array.isArray(value) ? value : [value]) {
      if (seen.has(entry)) continue;

      seen.add(entry);

      if (!getOwnTypedMetadata<boolean>(ComponentConstants.IOCObjectKey, entry.Class)) continue;

      components.push({ name: componentName(entry.Class), Class: entry.Class, entry });
    }
  }

  return components.sort((a, b) => byText(a.name, b.name));
};

const ofType = (components: ComponentEntry[], type: ComponentType): ComponentEntry[] =>
  components.filter(({ Class }) => getOwnTypedMetadata<boolean>(type, Class) === true);

// Per class, not merged: a field a subclass re-injects by name must not keep its base's class reference.
const injectedTargets = (Class: Class): Record<string, string> => {
  const targets: Record<string, string> = {};

  for (const link of getPrototypeChainOf(Class)) {
    const injected = getOwnTypedMetadata<Dependencies>(ComponentConstants.DependencyKey, link) ?? {};
    const injectedClasses = getOwnTypedMetadata<DependencyClasses>(ComponentConstants.DependencyClassKey, link) ?? {};

    for (const [field, target] of Object.entries(injected)) {
      targets[field] = resolveDependencyName(target, injectedClasses[field]);
    }
  }

  return targets;
};

/** @internal */
export const describeDependencies = (Class: Class): DevtoolsDependency[] => {
  const strategies = getChainedTypedMetadata<Strategies>(ComponentConstants.StrategyKey, Class);
  const soft = getChainedTypedMetadata<Dependencies>(ComponentConstants.SoftDependencyKey, Class);

  const dependencies: DevtoolsDependency[] = [
    ...Object.entries(injectedTargets(Class)).map(([field, target]) => ({ field, target, kind: 'inject' as const })),
    ...Object.entries(strategies)
      .filter(([, target]) => Boolean(target))
      .map(([field, target]) => ({ field, target, kind: 'strategy' as const })),
    ...Object.keys(soft).map((target) => ({ field: null, target, kind: 'soft' as const })),
  ];

  return dependencies.sort(
    (a, b) => byText(a.kind, b.kind) || byText(a.field ?? '', b.field ?? '') || byText(a.target, b.target),
  );
};

const resolveComponentType = (Class: Class): DevtoolsComponentType => {
  for (const type of Object.values(ComponentType)) {
    if (getOwnTypedMetadata<boolean>(type, Class) === true) {
      return type;
    }
  }

  return ComponentType.COMPONENT;
};

/** @internal */
export const describeComponent = ({ name, Class }: ComponentDescriptor): DevtoolsComponent => {
  const implemented = getTypedMetadata<string>(ComponentConstants.InterfaceKey, Class);

  return {
    name,
    type: resolveComponentType(Class),
    scope: getTypedMetadata<Scope>(ComponentConstants.ScopeKey, Class) === Scope.SINGLETON ? 'singleton' : 'prototype',
    interfaces: implemented && implemented !== name ? [implemented] : [],
    className: Class.name,
    dependencies: describeDependencies(Class),
    values: Object.entries(collectValueFields(Class))
      .map(([field, spec]) => ({
        field,
        key: spec.key,
        hasDefault: 'default' in spec,
        parsed: typeof spec.parse === 'function',
        isSet: process.env[spec.key] !== undefined,
      }))
      .sort((a, b) => byText(a.field, b.field)),
  };
};

/** @internal */
export const describeRoutes = (controllers: readonly ComponentDescriptor[]): DevtoolsRoute[] => {
  const routes: DevtoolsRoute[] = [];

  for (const { name, Class } of controllers) {
    const declared = getChainedTypedMetadata<Route>(ComponentConstants.RouteKey, Class);
    const basePath = getOwnTypedMetadata<string>(ComponentConstants.PathKey, Class) || '';
    const controllerMiddlewares = getChainedTypedMetadataList<Class>(ComponentConstants.MiddlewaresKey, Class);
    // resolveContextContract walks from the prototype of what it is given, and must not get an instance.
    const prototypeProbe = Object.create(Class.prototype);

    for (const [method, params] of Object.entries(declared)) {
      const contract = resolveContextContract(prototypeProbe, method);
      const schemas = contract?.[ASENA_CONTEXT_CONTRACT];
      const validator = params.validator;

      routes.push({
        controller: name,
        method,
        httpMethod: params.method.toUpperCase() as DevtoolsHttpMethod,
        path: path.join(`${basePath}/`, params.path).replace(/\\/g, '/'),
        middlewares: [...controllerMiddlewares, ...(params.middlewares || [])].map(middlewareName),
        validator: validator ? middlewareName(validator) : null,
        contract: contract ? contract.name : null,
        hasBodySchema: schemas
          ? Boolean(schemas.body || schemas.form)
          : Boolean(
              validator &&
              (typeof validator.prototype.json === 'function' || typeof validator.prototype.form === 'function'),
            ),
        staticServe: Boolean(params.staticServe),
      });
    }
  }

  return routes.sort(
    (a, b) => byText(a.path, b.path) || byText(a.httpMethod, b.httpMethod) || byText(a.method, b.method),
  );
};

// The path rule of PrepareFrontendControllerService, which calls each @Page method; this calls none.
/** @internal */
export const describePages = (frontendControllers: readonly ComponentDescriptor[]): DevtoolsPage[] => {
  const pages: DevtoolsPage[] = [];

  for (const { name, Class } of frontendControllers) {
    const basePath = getOwnTypedMetadata<string>(ComponentConstants.PathKey, Class) || '/';
    const declared = getChainedTypedMetadata<PageRoute>(ComponentConstants.PageRoutesKey, Class);

    for (const [method, page] of Object.entries(declared)) {
      pages.push({ controller: name, method, path: path.join(basePath, page.path).replace(/\\/g, '/') });
    }
  }

  return pages.sort((a, b) => byText(a.path, b.path) || byText(a.method, b.method));
};

/** @internal */
export const describeWebSockets = (websockets: readonly ComponentDescriptor[]): DevtoolsWebSocket[] =>
  websockets
    .map(({ name, Class }) => ({
      namespace: getOwnTypedMetadata<string>(ComponentConstants.PathKey, Class) || '',
      component: name,
    }))
    .sort((a, b) => byText(a.namespace, b.namespace));

/** @internal */
export const describeSchedules = (schedules: readonly ComponentDescriptor[]): DevtoolsSchedule[] =>
  schedules
    .map(({ name, Class }) => ({ name, cron: getTypedMetadata<string>(ComponentConstants.CronKey, Class) || '' }))
    .filter((schedule) => schedule.cron !== '')
    .sort((a, b) => byText(a.name, b.name));

/** @internal */
export const describeEvents = (services: readonly ComponentDescriptor[]): DevtoolsEventHandler[] => {
  const events: DevtoolsEventHandler[] = [];

  for (const { name, Class } of services) {
    const prefix = getTypedMetadata<string>(ComponentConstants.EventPrefixKey, Class) || '';
    const handlers = getChainedTypedMetadata<Record<string, EventHandlerMetadata>>(
      ComponentConstants.EventHandlersKey,
      Class,
    );

    for (const [method, metadata] of Object.entries(handlers)) {
      if (metadata.skip) continue;

      events.push({ component: name, method, event: joinPattern(prefix, metadata.pattern, metadata.prefix !== false) });
    }
  }

  return events.sort((a, b) => byText(a.component, b.component) || byText(a.method, b.method));
};

/** @internal */
export const describeMessageHandlers = (controllers: readonly ComponentDescriptor[]): DevtoolsMessageHandler[] => {
  const handlers: DevtoolsMessageHandler[] = [];

  for (const { name, Class } of controllers) {
    const prefix = getTypedMetadata<string>(ComponentConstants.MessagePrefixKey, Class) || '';
    const transport = getTypedMetadata<string>(ComponentConstants.MessageTransportKey, Class) || DEFAULT_TRANSPORT_NAME;
    const declared = getChainedTypedMetadata<Record<string, MessageHandlerMetadata>>(
      ComponentConstants.MessageHandlersKey,
      Class,
    );

    for (const [method, metadata] of Object.entries(declared)) {
      if (metadata.skip) continue;

      handlers.push({
        controller: name,
        method,
        pattern: joinPattern(prefix, metadata.pattern, metadata.prefix !== false),
        kind: metadata.type,
        transport,
      });
    }
  }

  return handlers.sort((a, b) => byText(a.controller, b.controller) || byText(a.method, b.method));
};

// HttpException sets its brand per instance; hono's HTTPException gets it on the prototype.
const carriesHttpExceptionBrand = (type: ExceptionType): boolean =>
  type === HttpException ||
  type.prototype instanceof HttpException ||
  (type.prototype as Record<symbol, unknown> | undefined)?.[HTTP_EXCEPTION] === true;

const describeCaughtType = (type: ExceptionType): DevtoolsCaughtType => {
  const chain: string[] = [];

  for (
    let current: unknown = type;
    typeof current === 'function' && current !== Function.prototype && current !== Object && current !== Function;
    current = Object.getPrototypeOf(current)
  ) {
    chain.push(current.name);
  }

  return {
    name: type.name,
    chain,
    ...(carriesHttpExceptionBrand(type) ? { httpException: true as const } : {}),
  };
};

/** @internal */
export const describeExceptionHandlers = (handlers: readonly ComponentDescriptor[]): DevtoolsExceptionHandler[] =>
  handlers.map(({ name, Class }) => {
    const catches = getChainedTypedMetadata<Record<string, CatchHandlerMetadata>>(
      ComponentConstants.ExceptionHandlersKey,
      Class,
    );
    const notFound = Object.keys(
      getChainedTypedMetadata<Record<string, NotFoundHandlerMetadata>>(ComponentConstants.NotFoundHandlerKey, Class),
    ).sort(byText);

    const described: DevtoolsExceptionHandler = {
      component: name,
      catches: Object.entries(catches)
        .map(([method, metadata]): DevtoolsCatch => ({
          method,
          types: metadata.types.length === 0 ? 'catch-all' : metadata.types.map(describeCaughtType),
        }))
        .sort((a, b) => byText(a.method, b.method)),
    };

    if (notFound.length > 0) {
      described.notFound = notFound[0];
    }

    return described;
  });

const describeGlobalMiddleware = (entry: GlobalMiddlewareEntry): DevtoolsGlobalMiddleware => {
  if (typeof entry === 'object' && 'middleware' in entry) {
    return {
      middleware: middlewareName(entry.middleware),
      ...(entry.routes?.include ? { include: [...entry.routes.include] } : {}),
      ...(entry.routes?.exclude ? { exclude: [...entry.routes.exclude] } : {}),
    };
  }

  return { middleware: middlewareName(entry) };
};

// A transient config is read off its prototype, so nothing is constructed.
/** @internal */
export const describeConfig = (
  configs: readonly (ComponentDescriptor & { entry?: ContainerService })[],
  globalMiddlewares: readonly GlobalMiddlewareEntry[] = [],
): DevtoolsConfig => {
  const [config] = configs;

  if (!config) {
    return { hasOnError: false, hasOnNotFound: false, globalMiddlewares: [] };
  }

  const target: Partial<AsenaConfig> = config.entry?.instance ?? config.Class.prototype;

  return {
    component: config.name,
    hasOnError: typeof target.onError === 'function',
    hasOnNotFound: typeof target.onNotFound === 'function',
    globalMiddlewares: globalMiddlewares.map(describeGlobalMiddleware),
  };
};

/** What the server captured at boot that metadata cannot answer. */
export interface DevtoolsSnapshotRuntime {
  /** The `@Config.globalMiddlewares()` list as the server applied it; empty in headless mode. */
  globalMiddlewares?: readonly GlobalMiddlewareEntry[];
}

/**
 * Describes what the application is made of, from decorator metadata, the container's
 * registrations and what the server captured at boot. Resolves, constructs and calls nothing.
 *
 * @param container - The user component container (`server.coreContainer.container`)
 * @param runtime - What the server captured at boot (the devtools hook context carries it)
 * @returns The snapshot, every list in a stable order so two boots of one app compare equal
 */
export const buildDevtoolsSnapshot = (
  container: Container,
  runtime: DevtoolsSnapshotRuntime = {},
): DevtoolsSnapshot => {
  const components = collectComponents(container);

  return {
    components: components.map(describeComponent),
    routes: describeRoutes(ofType(components, ComponentType.CONTROLLER)),
    pages: describePages(ofType(components, ComponentType.FRONTEND_CONTROLLER)),
    websockets: describeWebSockets(ofType(components, ComponentType.WEBSOCKET)),
    schedules: describeSchedules(ofType(components, ComponentType.SCHEDULE)),
    events: describeEvents(ofType(components, ComponentType.EVENT)),
    messageHandlers: describeMessageHandlers(ofType(components, ComponentType.MESSAGE_CONTROLLER)),
    exceptionHandlers: describeExceptionHandlers(ofType(components, ComponentType.EXCEPTION_HANDLER)),
    config: describeConfig(ofType(components, ComponentType.CONFIG), runtime.globalMiddlewares ?? []),
  };
};
