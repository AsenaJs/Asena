import './baseline';
import { createDiagramRule, createLayeredRule, createOnionRule } from './architectures';
import { createCustomRule } from './custom-rule';
import { exportProjectToDot, exportProjectToJSON, exportProjectToMermaid } from './export';
import type { ArchProjectData } from './internal';
import { registerProjectFactory } from './loader';
import { createModules } from './modules';
import { verifyRules } from './rule';
import {
  createComponentSelection,
  createFileSelection,
  createMethodSelection,
  createRouteSelection,
} from './selections';
import type { ArchProject, ComponentSelection } from './types';

/**
 * Internal weak map identifying each project's configured entry file path for presets.
 * @internal
 */
export const ENTRY_FILE_PREDICATE = new WeakMap<ArchProject, (filePath: string) => boolean>();

/**
 * Creates an {@link ArchProject} instance backed by loaded project data.
 *
 * @param data - Internal project backing data
 * @returns Public architecture project handle
 */
export const createArchProject = (data: ArchProjectData): ArchProject => {
  const taggedSelection = (tag: string, label: string): ComponentSelection =>
    createComponentSelection(data, label, () => data.components.filter((c) => c.tags.has(tag)));

  const project: ArchProject = {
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
    rule: (description, selection, check) => createCustomRule(data, description, selection, check),
    verify: (rules) => verifyRules(rules),
    layered: (options) => createLayeredRule(data, options),
    onion: (options) => createOnionRule(data, options),
    adhereToDiagram: (mermaidText, layers) => createDiagramRule(data, mermaidText, layers),
    modules: (glob, options) => createModules(data, glob, options),
    toMermaid: () => exportProjectToMermaid(data),
    toDot: () => exportProjectToDot(data),
    toJSON: () => exportProjectToJSON(data),
  };

  ENTRY_FILE_PREDICATE.set(project, (filePath) => data.entryFilePath !== null && filePath === data.entryFilePath);

  return project;
};

registerProjectFactory(createArchProject);
