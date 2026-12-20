import type { ArchProjectData } from './internal';
import { registerProjectFactory } from './loader';
import { verifyRules } from './rule';
import {
  createComponentSelection,
  createFileSelection,
  createMethodSelection,
  createRouteSelection,
} from './selections';
import type { ArchProject, ComponentSelection } from './types';

const notImplemented = (feature: string): never => {
  throw new Error(`${feature} is not implemented yet`);
};

/**
 * Creates an {@link ArchProject} instance backed by loaded project data.
 *
 * @param data - Internal project backing data
 * @returns Public architecture project handle
 */
export const createArchProject = (data: ArchProjectData): ArchProject => {
  const taggedSelection = (tag: string, label: string): ComponentSelection =>
    createComponentSelection(data, label, () => data.components.filter((c) => c.tags.has(tag)));

  return {
    components: () => createComponentSelection(data, 'components', () => data.components),
    controllers: () => taggedSelection('controller', 'controllers'),
    services: () => taggedSelection('service', 'services'),
    repositories: () => taggedSelection('repository', 'repositories'),
    middlewares: () => taggedSelection('middleware', 'middlewares'),
    validators: () => taggedSelection('validator', 'validators'),
    websockets: () => taggedSelection('websocket', 'websockets'),
    schedules: () => taggedSelection('schedule', 'schedules'),
    eventServices: () => taggedSelection('event', 'event services'),
    messageControllers: () => taggedSelection('message-controller', 'message controllers'),
    frontendControllers: () => taggedSelection('frontend-controller', 'frontend controllers'),
    exceptionHandlers: () => taggedSelection('exception-handler', 'exception handlers'),
    configs: () => taggedSelection('config', 'configs'),
    entrypoints: () => taggedSelection('entrypoint', 'entrypoints'),
    routes: () => createRouteSelection(data, 'routes', () => data.routes),
    files: () => createFileSelection(data, 'files', () => data.files),
    methods: () => createMethodSelection(data, 'methods', () => data.methods),
    verify: (rules) => verifyRules(rules),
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
