import type { ArchProjectData } from './internal';
import { registerProjectFactory } from './loader';
import type {
  ArchComponent,
  ArchFile,
  ArchMethod,
  ArchProject,
  ArchRoute,
  ComponentSelection,
  FileSelection,
  MethodSelection,
  RouteSelection,
} from './types';

const notImplemented = (feature: string): never => {
  throw new Error(`${feature} is not implemented yet`);
};

const createBasicComponentSelection = (items: readonly ArchComponent[]): ComponentSelection => ({
  that: () => notImplemented('selection.that'),
  and: () => notImplemented('selection.and'),
  or: () => notImplemented('selection.or'),
  except: () => notImplemented('selection.except'),
  toArray: () => [...items],
  inFolder: () => notImplemented('components.inFolder'),
  named: () => notImplemented('components.named'),
  tagged: () => notImplemented('components.tagged'),
  extending: () => notImplemented('components.extending'),
  implementing: () => notImplemented('components.implementing'),
  withMetadata: () => notImplemented('components.withMetadata'),
  should: () => notImplemented('components.should'),
  shouldNot: () => notImplemented('components.shouldNot'),
});

const createBasicRouteSelection = (items: readonly ArchRoute[]): RouteSelection => ({
  that: () => notImplemented('selection.that'),
  and: () => notImplemented('selection.and'),
  or: () => notImplemented('selection.or'),
  except: () => notImplemented('selection.except'),
  toArray: () => [...items],
  method: () => notImplemented('routes.method'),
  path: () => notImplemented('routes.path'),
  of: () => notImplemented('routes.of'),
  should: () => notImplemented('routes.should'),
  shouldNot: () => notImplemented('routes.shouldNot'),
});

const createBasicFileSelection = (items: readonly ArchFile[]): FileSelection => ({
  that: () => notImplemented('selection.that'),
  and: () => notImplemented('selection.and'),
  or: () => notImplemented('selection.or'),
  except: () => notImplemented('selection.except'),
  toArray: () => [...items],
  inFolder: () => notImplemented('files.inFolder'),
  named: () => notImplemented('files.named'),
  should: () => notImplemented('files.should'),
  shouldNot: () => notImplemented('files.shouldNot'),
});

const createBasicMethodSelection = (items: readonly ArchMethod[]): MethodSelection => ({
  that: () => notImplemented('selection.that'),
  and: () => notImplemented('selection.and'),
  or: () => notImplemented('selection.or'),
  except: () => notImplemented('selection.except'),
  toArray: () => [...items],
  of: () => notImplemented('methods.of'),
  named: () => notImplemented('methods.named'),
  withMetadata: () => notImplemented('methods.withMetadata'),
  should: () => notImplemented('methods.should'),
  shouldNot: () => notImplemented('methods.shouldNot'),
});

/**
 * Creates an {@link ArchProject} instance backed by loaded project data.
 *
 * @param data - Internal project backing data
 * @returns Public architecture project handle
 */
export const createArchProject = (data: ArchProjectData): ArchProject => {
  const tagged = (tag: string): ComponentSelection =>
    createBasicComponentSelection(data.components.filter((c) => c.tags.has(tag)));

  return {
    components: () => createBasicComponentSelection(data.components),
    controllers: () => tagged('controller'),
    services: () => tagged('service'),
    repositories: () => tagged('repository'),
    middlewares: () => tagged('middleware'),
    validators: () => tagged('validator'),
    websockets: () => tagged('websocket'),
    schedules: () => tagged('schedule'),
    eventServices: () => tagged('event'),
    messageControllers: () => tagged('message-controller'),
    frontendControllers: () => tagged('frontend-controller'),
    exceptionHandlers: () => tagged('exception-handler'),
    configs: () => tagged('config'),
    entrypoints: () => tagged('entrypoint'),
    routes: () => createBasicRouteSelection(data.routes),
    files: () => createBasicFileSelection(data.files),
    methods: () => createBasicMethodSelection(data.methods),
    verify: () => notImplemented('project.verify'),
    layered: () => notImplemented('project.layered'),
    onion: () => notImplemented('project.onion'),
    adhereToDiagram: () => notImplemented('project.adhereToDiagram'),
    modules: () => notImplemented('project.modules'),
    toMermaid: () => notImplemented('project.toMermaid'),
    toDot: () => notImplemented('project.toDot'),
    toJSON: () => notImplemented('project.toJSON'),
  };
};

registerProjectFactory(createArchProject);
