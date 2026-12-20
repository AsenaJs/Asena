import * as fs from 'node:fs';
import * as path from 'node:path';
import { getMetadata } from 'reflect-metadata/no-conflict';
import { collectGuardMetadata, effectiveGuardMark } from '../auth/guardMetadata';
import {
  componentName,
  describeComponent,
  describeDependencies,
  describeRoutes,
  type ComponentDescriptor,
} from '../devtools/snapshot';
import { getComponentsDeclaredIn, getRegisteredComponents } from '../ioc/component/componentRegistry';
import { ComponentConstants } from '../ioc/constants';
import { ComponentType } from '../ioc/types/decorators/ComponentType';
import type { Class } from '../server/types';
import { getOwnTypedMetadata, getPrototypeChainOf, getTypedMetadata } from '../utils/typedMetadata';
import { ArchLoadError, type ArchLoadIssue } from './errors';
import type { ArchProjectData, InternalComponentRecord, InternalFileRecord } from './internal';
import { parseSourceFile, readMemberAccess, type SourceClassOutline, type SourceImport, type Token } from './source';
import type {
  ArchComponent,
  ArchComponentKind,
  ArchDependency,
  ArchFile,
  ArchImport,
  ArchMethod,
  ArchProject,
  ArchProjectOptions,
  ArchRoute,
  TagSelector,
} from './types';

const DEFAULT_EXCLUDES = ['**/*.test.*', '**/*.spec.*', '**/*.d.ts'];
const DEFAULT_IMPORT_TIMEOUT = 10_000;
const DEFAULT_BASELINE_DIR = 'arch-baseline';
const STEREOTYPES_SYMBOL = Symbol.for('asena.stereotypes');

const VALID_OPTION_KEYS = new Set<string>([
  'root',
  'sourceFolder',
  'rootFile',
  'exclude',
  'include',
  'components',
  'tags',
  'importTimeout',
  'ignoreEntryComponents',
  'baselineDir',
]);

const VALID_TAG_SELECTOR_KEYS = new Set<string>(['path', 'name', 'extends', 'metadata']);

const EXCLUDED_DIRECTORIES = new Set(['node_modules']);

const SOURCE_EXTENSIONS = ['.ts', '.js', '.tsx', '.jsx'];

const CORE_COMPONENT_DECORATORS = new Set([
  'Component',
  'Service',
  'Controller',
  'FrontendController',
  'Schedule',
  'Middleware',
  'WebSocket',
  'Config',
  'EventService',
  'PostProcessor',
  'MessageController',
  'ExceptionHandler',
]);

const COMPONENT_TYPE_TO_KIND: Record<string, ArchComponentKind> = {
  [ComponentType.COMPONENT]: 'component',
  [ComponentType.SERVICE]: 'service',
  [ComponentType.CONTROLLER]: 'controller',
  [ComponentType.FRONTEND_CONTROLLER]: 'frontend-controller',
  [ComponentType.SCHEDULE]: 'schedule',
  [ComponentType.MIDDLEWARE]: 'middleware',
  [ComponentType.WEBSOCKET]: 'websocket',
  [ComponentType.CONFIG]: 'config',
  [ComponentType.EVENT]: 'event',
  [ComponentType.POST_PROCESSOR]: 'post-processor',
  [ComponentType.MESSAGE_CONTROLLER]: 'message-controller',
  [ComponentType.EXCEPTION_HANDLER]: 'exception-handler',
};

const ENTRYPOINT_KINDS = new Set<ArchComponentKind>([
  'controller',
  'frontend-controller',
  'websocket',
  'message-controller',
  'schedule',
  'event',
]);

const BUILTIN_TAGS: readonly string[] = [
  ...Object.values(COMPONENT_TYPE_TO_KIND),
  'entrypoint',
  'validator',
  'repository',
];

const cachedNonExportedWrappersByFile = new Map<string, Class[]>();

class ProcessExitDuringImportError extends Error {
  public readonly exitCode: number;

  public constructor(exitCode: number) {
    super(`called process.exit(${exitCode}) while being imported`);
    this.name = 'ProcessExitDuringImportError';
    this.exitCode = exitCode;
  }
}

const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const toPosixPath = (filePath: string): string => filePath.split(path.sep).join('/');

const toRelativePosix = (root: string, absPath: string): string => toPosixPath(path.relative(root, absPath));

const isInsideRoot = (root: string, absPath: string): boolean => {
  const rel = path.relative(root, absPath);

  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
};

const isRelativeSpecifier = (specifier: string): boolean =>
  specifier === '.' || specifier === '..' || specifier.startsWith('./') || specifier.startsWith('../');

const extractPackageName = (specifier: string): string => {
  if (specifier.startsWith('node:') || specifier.startsWith('bun:')) {
    return specifier;
  }

  if (specifier.startsWith('@')) {
    const parts = specifier.split('/');

    return parts.length >= 2 ? `${parts[0]}/${parts[1]}` : specifier;
  }

  const slashIndex = specifier.indexOf('/');

  return slashIndex === -1 ? specifier : specifier.slice(0, slashIndex);
};

const isValidComponent = (value: unknown): value is Class => {
  if (typeof value !== 'function') {
    return false;
  }

  try {
    return getOwnTypedMetadata<boolean>(ComponentConstants.IOCObjectKey, value) === true;
  } catch {
    return false;
  }
};

const collectSourceFiles = (dirPath: string, acc: string[] = []): string[] => {
  const entries = fs.readdirSync(dirPath, { withFileTypes: true }).sort((a, b) => byText(a.name, b.name));

  for (const entry of entries) {
    const fullPath = path.join(dirPath, entry.name);

    if (entry.isDirectory()) {
      if (entry.name.startsWith('.') || EXCLUDED_DIRECTORIES.has(entry.name)) {
        continue;
      }

      collectSourceFiles(fullPath, acc);
    } else if (SOURCE_EXTENSIONS.some((ext) => entry.name.endsWith(ext))) {
      acc.push(fullPath);
    }
  }

  return acc;
};

const matchesGlob = (value: string, pattern: string): boolean => new Bun.Glob(pattern).match(value);

const matchesStringOrRegExp = (value: string, pattern: string | RegExp): boolean => {
  if (pattern instanceof RegExp) {
    return value.search(pattern) !== -1;
  }

  return matchesGlob(value, pattern);
};

let guardedImports = 0;
let originalExit: PropertyDescriptor | undefined;

const guardProcessExit = (): void => {
  guardedImports += 1;

  if (guardedImports > 1) {
    return;
  }

  originalExit = Object.getOwnPropertyDescriptor(process, 'exit');
  (process as unknown as Record<string, unknown>)['exit'] = (code?: number | string | null): never => {
    const numeric = typeof code === 'number' ? code : code ? Number(code) : 0;

    throw new ProcessExitDuringImportError(Number.isNaN(numeric) ? 1 : numeric);
  };
};

const releaseProcessExit = (): void => {
  guardedImports -= 1;

  if (guardedImports > 0) {
    return;
  }

  if (originalExit) {
    Object.defineProperty(process, 'exit', originalExit);
  } else {
    Reflect.deleteProperty(process, 'exit');
  }
};

const safeImportFile = async (absPath: string, timeoutMs: number): Promise<Record<string, unknown>> => {
  let timer: ReturnType<typeof setTimeout> | undefined;

  guardProcessExit();

  try {
    const importPromise = import(absPath) as Promise<Record<string, unknown>>;

    if (timeoutMs <= 0) {
      return await importPromise;
    }

    const timeoutPromise = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        reject(new Error(`import did not settle within ${timeoutMs}ms`));
      }, timeoutMs);
    });

    return await Promise.race([importPromise, timeoutPromise]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }

    releaseProcessExit();
  }
};

const findEntryImports = (record: InternalFileRecord, entryPath: string): SourceImport[] => {
  const candidates = record.sourceImports.filter(
    (imp) => !imp.typeOnly && !imp.dynamic && record.resolvedImportTargets.get(imp) === entryPath,
  );

  if (candidates.length === 0) {
    return [];
  }

  const evaluated = new Bun.Transpiler({
    loader: path.extname(record.absPath).slice(1) as 'ts' | 'tsx' | 'js' | 'jsx',
    trimUnusedImports: true,
  })
    .scanImports(fs.readFileSync(record.absPath, 'utf-8'))
    .filter((imp) => imp.kind !== 'dynamic-import')
    .map((imp) => imp.path);

  return candidates.filter((imp) => evaluated.includes(imp.specifier));
};

const simpleDecoratorName = (name: string): string => {
  const dotIndex = name.lastIndexOf('.');

  return dotIndex === -1 ? name : name.slice(dotIndex + 1);
};

const findCoreComponentDecorator = (outline: SourceClassOutline): string | null => {
  for (const dec of outline.decorators) {
    const simple = simpleDecoratorName(dec.name);

    if (CORE_COMPONENT_DECORATORS.has(simple)) {
      return dec.name;
    }
  }

  return null;
};

const readMethodMetadata = <T>(cls: Class, methodName: string, key: symbol | string): T | undefined => {
  let result: T | undefined;
  let found = false;

  for (const link of getPrototypeChainOf(cls)) {
    const raw = getOwnTypedMetadata<unknown>(key, link);

    if (raw instanceof Map) {
      if (raw.has(methodName)) {
        result = raw.get(methodName) as T;
        found = true;
      }
    } else if (typeof raw === 'object' && raw !== null && !Array.isArray(raw)) {
      if (Object.prototype.hasOwnProperty.call(raw, methodName)) {
        result = (raw as Record<string, unknown>)[methodName] as T;
        found = true;
      }
    }
  }

  if (found) {
    return result;
  }

  return getMetadata(key, cls.prototype, methodName) as T | undefined;
};

const hasBaseRepositoryInChain = (cls: Class): boolean =>
  getPrototypeChainOf(cls).some((link) => typeof link === 'function' && link.name === 'BaseRepository');

const collectStereotypes = (cls: Class): string[] => {
  const stereotypes: string[] = [];

  for (const link of getPrototypeChainOf(cls)) {
    const raw = (link as Record<symbol, unknown>)[STEREOTYPES_SYMBOL];

    if (Array.isArray(raw)) {
      for (const item of raw) {
        if (typeof item === 'string') {
          stereotypes.push(item);
        }
      }
    } else if (raw instanceof Set) {
      for (const item of raw) {
        if (typeof item === 'string') {
          stereotypes.push(item);
        }
      }
    }
  }

  return stereotypes;
};

const matchesTagSelector = (component: ArchComponent, selector: TagSelector): boolean => {
  const entries = Object.entries(selector).filter(([, value]) => value !== undefined);

  if (entries.length === 0) {
    return false;
  }

  if (selector.path !== undefined) {
    if (component.file === null || !matchesGlob(component.file, selector.path)) {
      return false;
    }
  }

  if (selector.name !== undefined) {
    if (
      !matchesStringOrRegExp(component.name, selector.name) &&
      !matchesStringOrRegExp(component.className, selector.name)
    ) {
      return false;
    }
  }

  if (selector.extends !== undefined) {
    const matchesBase = component.Class === selector.extends || component.Class.prototype instanceof selector.extends;

    if (!matchesBase) {
      return false;
    }
  }

  if (selector.metadata !== undefined) {
    if (component.metadata(selector.metadata) === undefined) {
      return false;
    }
  }

  return true;
};

const findIdentifierUsageLine = (
  tokens: readonly Token[],
  startIndex: number,
  endIndex: number,
  name: string,
): number | null => {
  if (startIndex < 0 || endIndex < startIndex) {
    return null;
  }

  const limit = Math.min(endIndex, tokens.length - 1);

  for (let i = startIndex; i <= limit; i += 1) {
    const tok = tokens[i];

    if (tok.kind !== 'identifier' || tok.value !== name) {
      continue;
    }

    const prev = i > 0 ? tokens[i - 1] : undefined;

    if (prev?.kind === 'punctuator' && (prev.value === '.' || prev.value === '?.')) {
      continue;
    }

    return tok.line;
  }

  return null;
};

const findNamespaceMemberUsages = (
  tokens: readonly Token[],
  startIndex: number,
  endIndex: number,
  namespaceName: string,
): { member: string; line: number }[] => {
  const usages: { member: string; line: number }[] = [];

  if (startIndex < 0 || endIndex < startIndex) {
    return usages;
  }

  const limit = Math.min(endIndex, tokens.length - 1);

  for (let i = startIndex; i + 2 <= limit; i += 1) {
    const tok = tokens[i];

    if (tok.kind !== 'identifier' || tok.value !== namespaceName) {
      continue;
    }

    const prev = i > 0 ? tokens[i - 1] : undefined;

    if (prev?.kind === 'punctuator' && (prev.value === '.' || prev.value === '?.')) {
      continue;
    }

    const access = readMemberAccess(tokens, i + 1);

    if (access) {
      usages.push({ member: access.name, line: tok.line });
    }
  }

  return usages;
};

const formatImportError = (error: unknown): string => {
  if (error instanceof ProcessExitDuringImportError) {
    return error.message;
  }

  if (error instanceof Error) {
    const msg = error.message || error.name;

    if (msg.includes('target.constructor') || msg.includes('experimentalDecorators')) {
      return `failed to import (${msg}). Ensure tsconfig.json sets "experimentalDecorators": true`;
    }

    return `failed to import (${msg})`;
  }

  return `failed to import (${String(error)})`;
};

const isNodeModulesPath = (absPath: string): boolean =>
  absPath.includes(`${path.sep}node_modules${path.sep}`) || absPath.includes('/node_modules/');

const resolveImportEntry = (
  root: string,
  fromAbsPath: string,
  relFromPath: string,
  imp: SourceImport,
  issues: ArchLoadIssue[],
): { archImport: ArchImport; resolvedTarget: string | null } => {
  const fromDir = path.dirname(fromAbsPath);

  if (isRelativeSpecifier(imp.specifier)) {
    try {
      const resolved = Bun.resolveSync(imp.specifier, fromDir);

      if (isInsideRoot(root, resolved) && !isNodeModulesPath(resolved)) {
        const target = toRelativePosix(root, resolved);

        return {
          archImport: {
            specifier: imp.specifier,
            typeOnly: imp.typeOnly,
            dynamic: imp.dynamic,
            line: imp.line,
            target,
            package: null,
          },
          resolvedTarget: target,
        };
      }

      return {
        archImport: {
          specifier: imp.specifier,
          typeOnly: imp.typeOnly,
          dynamic: imp.dynamic,
          line: imp.line,
          target: null,
          package: null,
        },
        resolvedTarget: null,
      };
    } catch {
      issues.push({
        file: relFromPath,
        line: imp.line,
        message: `cannot resolve relative import '${imp.specifier}'`,
      });

      return {
        archImport: {
          specifier: imp.specifier,
          typeOnly: imp.typeOnly,
          dynamic: imp.dynamic,
          line: imp.line,
          target: null,
          package: null,
        },
        resolvedTarget: null,
      };
    }
  }

  try {
    const resolved = Bun.resolveSync(imp.specifier, fromDir);

    if (
      resolved !== imp.specifier &&
      path.isAbsolute(resolved) &&
      isInsideRoot(root, resolved) &&
      !isNodeModulesPath(resolved)
    ) {
      const target = toRelativePosix(root, resolved);

      return {
        archImport: {
          specifier: imp.specifier,
          typeOnly: imp.typeOnly,
          dynamic: imp.dynamic,
          line: imp.line,
          target,
          package: null,
        },
        resolvedTarget: target,
      };
    }
  } catch {
    return {
      archImport: {
        specifier: imp.specifier,
        typeOnly: imp.typeOnly,
        dynamic: imp.dynamic,
        line: imp.line,
        target: null,
        package: extractPackageName(imp.specifier),
      },
      resolvedTarget: null,
    };
  }

  return {
    archImport: {
      specifier: imp.specifier,
      typeOnly: imp.typeOnly,
      dynamic: imp.dynamic,
      line: imp.line,
      target: null,
      package: extractPackageName(imp.specifier),
    },
    resolvedTarget: null,
  };
};

const loadConfigDefaults = async (
  root: string,
  timeoutMs: number,
  issues: ArchLoadIssue[],
): Promise<{ sourceFolder?: string; rootFile?: string }> => {
  const configPath = path.join(root, 'asena-config.ts');

  if (!fs.existsSync(configPath)) {
    return {};
  }

  try {
    const mod = await safeImportFile(configPath, timeoutMs);
    const config = (mod['default'] ?? mod) as { sourceFolder?: unknown; rootFile?: unknown } | undefined;

    return {
      sourceFolder: typeof config?.sourceFolder === 'string' ? config.sourceFolder : undefined,
      rootFile: typeof config?.rootFile === 'string' ? config.rootFile : undefined,
    };
  } catch (error) {
    issues.push({
      file: 'asena-config.ts',
      message: formatImportError(error),
    });

    return {};
  }
};

/**
 * Loads raw project data from source files or explicit classes and validates all
 * loading invariants loudly.
 *
 * @param options - Architecture project loading options
 * @returns Internal project backing store
 */
export const loadArchProjectData = async (options: ArchProjectOptions = {}): Promise<ArchProjectData> => {
  const issues: ArchLoadIssue[] = [];

  for (const key of Object.keys(options)) {
    if (!VALID_OPTION_KEYS.has(key)) {
      issues.push({
        file: null,
        message: `unknown option '${key}' (valid options: ${[...VALID_OPTION_KEYS].join(', ')})`,
      });
    }
  }

  if (options.tags) {
    for (const [tagName, selector] of Object.entries(options.tags)) {
      if (typeof selector !== 'object' || selector === null) {
        issues.push({ file: null, message: `tag '${tagName}' selector must be an object` });
        continue;
      }

      for (const selectorKey of Object.keys(selector)) {
        if (!VALID_TAG_SELECTOR_KEYS.has(selectorKey)) {
          issues.push({
            file: null,
            message: `unknown key '${selectorKey}' in tag '${tagName}' (valid keys: ${[...VALID_TAG_SELECTOR_KEYS].join(', ')})`,
          });
        }
      }
    }
  }

  const timeoutMs = options.importTimeout ?? DEFAULT_IMPORT_TIMEOUT;

  if (typeof timeoutMs !== 'number' || Number.isNaN(timeoutMs) || timeoutMs < 0) {
    issues.push({ file: null, message: `importTimeout must be a non-negative number` });
  }

  const root = path.resolve(options.root ?? process.cwd());
  const baselineDir = options.baselineDir ?? DEFAULT_BASELINE_DIR;
  const ignoreEntryComponents = options.ignoreEntryComponents ?? false;
  const excludePatterns = options.exclude ?? DEFAULT_EXCLUDES;

  const fileRecordByPath = new Map<string, InternalFileRecord>();
  const moduleExportsByPath = new Map<string, Record<string, unknown>>();
  const newlyRegisteredByPath = new Map<string, Class[]>();
  const importedAbsPaths = new Set<string>();
  const absToRel = new Map<string, string>();
  let entryFilePath: string | null = null;

  const isExplicitComponentsMode = options.components !== undefined;

  if (!isExplicitComponentsMode) {
    let sourceFolder = options.sourceFolder;
    let rootFile = options.rootFile;

    if (sourceFolder === undefined || rootFile === undefined) {
      const configDefaults = await loadConfigDefaults(root, timeoutMs, issues);

      sourceFolder ??= configDefaults.sourceFolder;
      rootFile ??= configDefaults.rootFile;
    }

    let absEntry: string | null = null;

    if (rootFile !== undefined) {
      absEntry = path.resolve(root, rootFile);

      if (!fs.existsSync(absEntry) || !fs.statSync(absEntry).isFile()) {
        throw new ArchLoadError([...issues, { file: null, message: `rootFile '${rootFile}' does not exist` }]);
      } else {
        const relEntry = toRelativePosix(root, absEntry);

        entryFilePath = relEntry;
        const entryText = fs.readFileSync(absEntry, 'utf-8');
        const entryParsed = parseSourceFile(entryText, relEntry);
        const entryImports: ArchImport[] = [];
        const entryResolvedTargets = new Map<SourceImport, string | null>();

        for (const imp of entryParsed.imports) {
          const { archImport, resolvedTarget } = resolveImportEntry(root, absEntry, relEntry, imp, issues);

          entryImports.push(archImport);
          entryResolvedTargets.set(imp, resolvedTarget);
        }

        const entryArchFile: ArchFile = {
          path: relEntry,
          lines: entryParsed.lines,
          imports: entryImports,
          components: [],
        };

        fileRecordByPath.set(relEntry, {
          file: entryArchFile,
          absPath: absEntry,
          isEntryFile: true,
          parsed: entryParsed,
          sourceImports: entryParsed.imports,
          resolvedImportTargets: entryResolvedTargets,
        });

        if (!ignoreEntryComponents) {
          for (const cls of entryParsed.classes) {
            const dec = findCoreComponentDecorator(cls);

            if (dec) {
              issues.push({
                file: relEntry,
                line: cls.line,
                message: `component '${cls.name}' (@${dec}) is declared in the entry file '${relEntry}'. Move it to its own module or set ignoreEntryComponents: true`,
              });
            }
          }
        }
      }
    }

    if (!sourceFolder) {
      issues.push({
        file: null,
        message: 'no sourceFolder configured and no asena-config.ts providing sourceFolder was found',
      });
    } else {
      const absSourceFolder = path.resolve(root, sourceFolder);

      if (!fs.existsSync(absSourceFolder) || !fs.statSync(absSourceFolder).isDirectory()) {
        issues.push({
          file: null,
          message: `sourceFolder '${sourceFolder}' does not exist`,
        });
      } else {
        const discovered = collectSourceFiles(absSourceFolder)
          .map((absPath) => ({ absPath, relPath: toRelativePosix(root, absPath) }))
          .filter(({ absPath, relPath }) => {
            if (absEntry && path.normalize(absPath) === path.normalize(absEntry)) {
              return false;
            }

            return !excludePatterns.some((pattern) => matchesGlob(relPath, pattern));
          })
          .sort((a, b) => byText(a.relPath, b.relPath));

        for (const { absPath, relPath } of discovered) {
          const sourceText = fs.readFileSync(absPath, 'utf-8');
          const parsed = parseSourceFile(sourceText, relPath);
          const archImports: ArchImport[] = [];
          const resolvedTargets = new Map<SourceImport, string | null>();

          for (const imp of parsed.imports) {
            const { archImport, resolvedTarget } = resolveImportEntry(root, absPath, relPath, imp, issues);

            archImports.push(archImport);
            resolvedTargets.set(imp, resolvedTarget);
          }

          const archFile: ArchFile = {
            path: relPath,
            lines: parsed.lines,
            imports: archImports,
            components: [],
          };

          fileRecordByPath.set(relPath, {
            file: archFile,
            absPath,
            isEntryFile: false,
            parsed,
            sourceImports: parsed.imports,
            resolvedImportTargets: resolvedTargets,
          });
          absToRel.set(path.normalize(absPath), relPath);
          importedAbsPaths.add(path.normalize(absPath));
        }

        if (entryFilePath !== null) {
          const entryPath = entryFilePath;
          const entryImports = [...fileRecordByPath.values()].flatMap((record) =>
            findEntryImports(record, entryPath).map((imp) => ({
              file: record.file.path,
              line: imp.line,
              message: `imports the entry file '${entryPath}', so loading it would start the application. Move the imported value to its own module`,
            })),
          );

          if (entryImports.length > 0) {
            throw new ArchLoadError([...issues, ...entryImports]);
          }
        }

        for (const { absPath, relPath } of discovered) {
          const before = getRegisteredComponents();

          try {
            const mod = await safeImportFile(absPath, timeoutMs);

            moduleExportsByPath.set(relPath, mod);

            const after = getRegisteredComponents();
            const added: Class[] = [];

            for (const cls of after.keys()) {
              if (!before.has(cls)) {
                added.push(cls);
              }
            }

            const existing = cachedNonExportedWrappersByFile.get(path.normalize(absPath)) ?? [];

            if (added.length > 0) {
              cachedNonExportedWrappersByFile.set(path.normalize(absPath), added);
              newlyRegisteredByPath.set(relPath, added);
            } else if (existing.length > 0) {
              newlyRegisteredByPath.set(relPath, existing);
            }
          } catch (error) {
            issues.push({
              file: relPath,
              message: formatImportError(error),
            });
          }
        }
      }
    }
  }

  interface DiscoveredClassEntry {
    Class: Class;
    file: string | null;
    outline: SourceClassOutline | null;
    exported: boolean;
    external: boolean;
  }

  const discoveredByClass = new Map<Class, DiscoveredClassEntry>();

  if (isExplicitComponentsMode) {
    for (const cls of options.components ?? []) {
      const candidate: unknown = cls;

      if (!isValidComponent(candidate)) {
        const clsName = typeof candidate === 'function' ? candidate.name : String(candidate);

        issues.push({
          file: null,
          message: `components entry '${clsName}' carries no component decorator`,
        });
        continue;
      }

      if (!discoveredByClass.has(candidate)) {
        discoveredByClass.set(candidate, {
          Class: candidate,
          file: null,
          outline: null,
          exported: true,
          external: false,
        });
      }
    }
  } else {
    const registrySnapshot = getRegisteredComponents();
    const exportedClassesToFiles = new Map<Class, string[]>();

    for (const [relPath, mod] of moduleExportsByPath) {
      for (const value of Object.values(mod)) {
        if (!isValidComponent(value)) {
          continue;
        }

        const list = exportedClassesToFiles.get(value) ?? [];

        if (!list.includes(relPath)) {
          list.push(relPath);
          exportedClassesToFiles.set(value, list);
        }
      }
    }

    for (const [cls, candidateFiles] of exportedClassesToFiles) {
      let chosenFile: string | null = null;
      let chosenOutline: SourceClassOutline | null = null;

      for (const candidate of candidateFiles) {
        const record = fileRecordByPath.get(candidate);
        const outline = record?.parsed.classes.find((c) => c.name === cls.name) ?? null;

        if (outline) {
          chosenFile = candidate;
          chosenOutline = outline;
          break;
        }
      }

      if (!chosenFile) {
        const recordedAbs = registrySnapshot.get(cls);

        if (recordedAbs) {
          const recordedRel = absToRel.get(path.normalize(recordedAbs));

          if (recordedRel && candidateFiles.includes(recordedRel)) {
            chosenFile = recordedRel;
            chosenOutline = fileRecordByPath.get(recordedRel)?.parsed.classes.find((c) => c.name === cls.name) ?? null;
          }
        }
      }

      if (!chosenFile) {
        chosenFile = candidateFiles[0] ?? null;
      }

      discoveredByClass.set(cls, {
        Class: cls,
        file: chosenFile,
        outline: chosenOutline,
        exported: true,
        external: false,
      });
    }

    const declaredInScanned = getComponentsDeclaredIn(importedAbsPaths);

    for (const cls of declaredInScanned) {
      if (discoveredByClass.has(cls)) {
        continue;
      }

      if (!isValidComponent(cls)) {
        continue;
      }

      const recordedAbs = registrySnapshot.get(cls);
      const relPath = recordedAbs ? (absToRel.get(path.normalize(recordedAbs)) ?? null) : null;
      const outline = relPath
        ? (fileRecordByPath.get(relPath)?.parsed.classes.find((c) => c.name === cls.name) ?? null)
        : null;

      discoveredByClass.set(cls, {
        Class: cls,
        file: relPath,
        outline,
        exported: false,
        external: false,
      });
    }

    for (const [relPath, added] of newlyRegisteredByPath) {
      const record = fileRecordByPath.get(relPath);

      if (!record) continue;

      for (const cls of added) {
        if (discoveredByClass.has(cls) || !isValidComponent(cls)) {
          continue;
        }

        const outline = record.parsed.classes.find((c) => c.name === cls.name && !c.exported) ?? null;

        if (outline) {
          discoveredByClass.set(cls, {
            Class: cls,
            file: relPath,
            outline,
            exported: false,
            external: false,
          });
        }
      }
    }

    for (const [relPath, mod] of moduleExportsByPath) {
      const record = fileRecordByPath.get(relPath);

      if (!record) continue;

      for (const outline of record.parsed.classes) {
        const coreDecorator = findCoreComponentDecorator(outline);

        if (!coreDecorator) {
          continue;
        }

        const exportedValue = outline.isDefaultExport ? (mod['default'] ?? mod[outline.name]) : mod[outline.name];

        if (typeof exportedValue === 'function') {
          if (!isValidComponent(exportedValue)) {
            issues.push({
              file: relPath,
              line: outline.line,
              message: `class '${outline.name}' is decorated with @${coreDecorator} but carries no component metadata at runtime (check experimentalDecorators in tsconfig.json or duplicate copies of @asenajs/asena)`,
            });
          }

          continue;
        }

        const matchedRegistered = [...discoveredByClass.values()].some(
          (entry) => entry.file === relPath && entry.Class.name === outline.name,
        );

        if (!matchedRegistered) {
          issues.push({
            file: relPath,
            line: outline.line,
            message: `class '${outline.name}' is decorated with @${coreDecorator} but carries no component metadata at runtime (check experimentalDecorators in tsconfig.json or duplicate copies of @asenajs/asena)`,
          });
        }
      }
    }
  }

  for (const cls of options.include ?? []) {
    const candidate: unknown = cls;

    if (!isValidComponent(candidate)) {
      const clsName = typeof candidate === 'function' ? candidate.name : String(candidate);

      issues.push({
        file: null,
        message: `include entry '${clsName}' carries no component decorator`,
      });
      continue;
    }

    if (!discoveredByClass.has(candidate)) {
      discoveredByClass.set(candidate, {
        Class: candidate,
        file: null,
        outline: null,
        exported: true,
        external: true,
      });
    }
  }

  const entryByName = new Map<string, DiscoveredClassEntry>();

  for (const entry of discoveredByClass.values()) {
    const name = componentName(entry.Class);
    const claimed = entryByName.get(name);

    if (claimed) {
      issues.push({
        file: entry.file,
        line: entry.outline?.line ?? null,
        message: `component name '${name}' is already used by ${claimed.Class.name} in ${claimed.file ?? 'a listed class'}; Asena refuses to start with duplicate names. Rename one, or load separate applications separately with sourceFolder or exclude`,
      });
      continue;
    }

    entryByName.set(name, entry);
  }

  if (discoveredByClass.size === 0) {
    issues.push({
      file: null,
      message: 'no components found',
    });
  }

  if (issues.length > 0) {
    throw new ArchLoadError(issues);
  }

  const knownTags = new Set<string>(BUILTIN_TAGS);

  if (options.tags) {
    for (const tagName of Object.keys(options.tags)) {
      knownTags.add(tagName);
    }
  }

  const mutableComponents: {
    component: ArchComponent;
    mutableDependencies: ArchDependency[];
    outline: SourceClassOutline | null;
    fileRecord: InternalFileRecord | null;
  }[] = [];

  const componentByClass = new Map<Class, ArchComponent>();
  const componentRecordByComponent = new Map<ArchComponent, InternalComponentRecord>();

  for (const entry of discoveredByClass.values()) {
    const name = componentName(entry.Class);
    const described = describeComponent({ name, Class: entry.Class });
    const kind: ArchComponentKind = COMPONENT_TYPE_TO_KIND[described.type] ?? 'component';
    const tagSet = new Set<string>([kind]);

    if (ENTRYPOINT_KINDS.has(kind)) {
      tagSet.add('entrypoint');
    }

    if (getOwnTypedMetadata<boolean>(ComponentConstants.ValidatorKey, entry.Class) === true) {
      tagSet.add('validator');
    }

    for (const stereotype of collectStereotypes(entry.Class)) {
      tagSet.add(stereotype);
      knownTags.add(stereotype);
    }

    if (hasBaseRepositoryInChain(entry.Class)) {
      tagSet.add('repository');
    }

    const mutableDependencies: ArchDependency[] = [];
    const fileRecord = entry.file ? (fileRecordByPath.get(entry.file) ?? null) : null;

    const component: ArchComponent = {
      name,
      className: described.className,
      Class: entry.Class,
      kind,
      tags: tagSet,
      scope: described.scope,
      interfaces: described.interfaces,
      file: entry.file,
      line: entry.outline?.line ?? null,
      exported: entry.exported,
      external: entry.external,
      dependencies: mutableDependencies,
      metadata: <T>(key: symbol | string): T | undefined => getTypedMetadata<T>(key, entry.Class),
    };

    if (options.tags) {
      for (const [tagName, selector] of Object.entries(options.tags)) {
        if (matchesTagSelector(component, selector)) {
          tagSet.add(tagName);
        }
      }
    }

    const record: InternalComponentRecord = {
      component,
      outline: entry.outline,
      fileRecord,
    };

    mutableComponents.push({ component, mutableDependencies, outline: entry.outline, fileRecord });
    componentByClass.set(entry.Class, component);
    componentRecordByComponent.set(component, record);
  }

  mutableComponents.sort(
    (a, b) =>
      byText(a.component.name, b.component.name) ||
      byText(a.component.file ?? '', b.component.file ?? '') ||
      byText(a.component.className, b.component.className),
  );

  const componentsByName = new Map<string, ArchComponent[]>();
  const componentsByInterface = new Map<string, ArchComponent[]>();

  for (const { component } of mutableComponents) {
    const byNameList = componentsByName.get(component.name) ?? [];

    byNameList.push(component);
    componentsByName.set(component.name, byNameList);

    for (const iface of component.interfaces) {
      const byIfaceList = componentsByInterface.get(iface) ?? [];

      byIfaceList.push(component);
      componentsByInterface.set(iface, byIfaceList);
    }
  }

  const componentsByFile = new Map<string, ArchComponent[]>();

  for (const { component } of mutableComponents) {
    if (component.file !== null) {
      const list = componentsByFile.get(component.file) ?? [];

      list.push(component);
      componentsByFile.set(component.file, list);
    }
  }

  for (const [relPath, record] of fileRecordByPath) {
    const list = (componentsByFile.get(relPath) ?? []).sort((a, b) => byText(a.name, b.name));

    (record.file as { components: readonly ArchComponent[] }).components = list;
  }

  const resolveExportedComponent = (filePath: string, exportedName: string): ArchComponent | null =>
    componentByClass.get(moduleExportsByPath.get(filePath)?.[exportedName] as Class) ?? null;

  const controllerDescriptors: ComponentDescriptor[] = mutableComponents
    .filter(({ component }) => component.kind === 'controller')
    .map(({ component }) => ({ name: component.name, Class: component.Class }));

  const rawRoutes = describeRoutes(controllerDescriptors);
  const controllerByName = new Map<string, ArchComponent>();

  for (const { component } of mutableComponents) {
    if (component.kind === 'controller') {
      controllerByName.set(component.name, component);
    }
  }

  const findMemberLine = (component: ArchComponent, memberName: string): number | null => {
    const chain = getPrototypeChainOf(component.Class);

    for (let i = chain.length - 1; i >= 0; i -= 1) {
      const link = chain[i] as Class;
      const declaringFile = componentByClass.get(link)?.file;
      const candidates = declaringFile ? [fileRecordByPath.get(declaringFile)] : [...fileRecordByPath.values()];
      const declarations = candidates.flatMap((record) => {
        const outline = record?.parsed.classes.find((c) => c.name === link.name);
        const member = outline?.members.find((m) => m.name === memberName);

        return record && member ? [{ file: record.file.path, line: member.line }] : [];
      });

      if (declarations.length > 0) {
        return declarations.find(({ file }) => file === component.file)?.line ?? null;
      }
    }

    return null;
  };

  const guardMetadataByController = new Map<ArchComponent, ReturnType<typeof collectGuardMetadata>>();
  const routeValidatorsByController = new Map<ArchComponent, Set<string>>();

  const routes: ArchRoute[] = rawRoutes
    .map((raw): ArchRoute | null => {
      const controller = controllerByName.get(raw.controller);

      if (!controller) {
        return null;
      }

      let collected = guardMetadataByController.get(controller);

      if (!collected) {
        collected = collectGuardMetadata(controller.Class);
        guardMetadataByController.set(controller, collected);
      }

      if (raw.validator) {
        const validators = routeValidatorsByController.get(controller) ?? new Set<string>();

        validators.add(raw.validator);
        routeValidatorsByController.set(controller, validators);
      }

      return {
        controller,
        handler: raw.method,
        httpMethod: raw.httpMethod,
        path: raw.path,
        middlewares: raw.middlewares,
        validator: raw.validator,
        contract: raw.contract,
        hasBodySchema: raw.hasBodySchema,
        guard: effectiveGuardMark(collected, raw.method),
        line: findMemberLine(controller, raw.method),
      };
    })
    .filter((route): route is ArchRoute => route !== null)
    .sort(
      (a, b) =>
        byText(a.path, b.path) ||
        byText(a.httpMethod, b.httpMethod) ||
        byText(a.controller.name, b.controller.name) ||
        byText(a.handler, b.handler),
    );

  const resolveInjectTargets = (targetName: string): readonly ArchComponent[] => {
    const exact = componentsByName.get(targetName);

    if (exact && exact.length > 0) {
      return exact;
    }

    return componentsByInterface.get(targetName) ?? [];
  };

  const resolveStrategyTargets = (targetName: string): readonly ArchComponent[] =>
    componentsByInterface.get(targetName) ?? [];

  for (const { component, mutableDependencies, outline, fileRecord } of mutableComponents) {
    const rawDeps = describeDependencies(component.Class);
    const diTargets = new Set<ArchComponent>();
    const seenMiddlewareTargets = new Set<string>();

    for (const raw of rawDeps) {
      if (raw.kind === 'inject') {
        const targets = resolveInjectTargets(raw.target);

        for (const t of targets) {
          diTargets.add(t);
        }

        mutableDependencies.push({
          kind: 'inject',
          from: component,
          field: raw.field,
          targetName: raw.target,
          targets,
          line: raw.field ? findMemberLine(component, raw.field) : component.line,
        });
      } else if (raw.kind === 'strategy') {
        const targets = resolveStrategyTargets(raw.target);

        for (const t of targets) {
          diTargets.add(t);
        }

        mutableDependencies.push({
          kind: 'strategy',
          from: component,
          field: raw.field,
          targetName: raw.target,
          targets,
          line: raw.field ? findMemberLine(component, raw.field) : component.line,
        });
      } else {
        seenMiddlewareTargets.add(raw.target);
        const targets = componentsByName.get(raw.target) ?? [];

        for (const t of targets) {
          diTargets.add(t);
        }

        mutableDependencies.push({
          kind: 'middleware',
          from: component,
          field: null,
          targetName: raw.target,
          targets,
          line: component.line,
        });
      }
    }

    for (const validatorName of routeValidatorsByController.get(component) ?? []) {
      if (seenMiddlewareTargets.has(validatorName)) {
        continue;
      }

      seenMiddlewareTargets.add(validatorName);
      const targets = componentsByName.get(validatorName) ?? [];

      for (const t of targets) {
        diTargets.add(t);
      }

      mutableDependencies.push({
        kind: 'middleware',
        from: component,
        field: null,
        targetName: validatorName,
        targets,
        line: component.line,
      });
    }

    const isJsx = fileRecord?.parsed.isJsx ?? false;

    if (fileRecord && outline && (isJsx || outline.startTokenIndex >= 0)) {
      const { tokens } = fileRecord.parsed;
      const hasRange = outline.startTokenIndex >= 0;
      const rangeStart = hasRange ? outline.startTokenIndex : 0;
      const rangeEnd = hasRange ? outline.endTokenIndex : tokens.length - 1;
      const importTargetsAdded = new Set<ArchComponent>();

      const addImport = (target: ArchComponent | null, line: number | null): void => {
        if (!target || target === component || diTargets.has(target) || importTargetsAdded.has(target)) {
          return;
        }

        importTargetsAdded.add(target);
        mutableDependencies.push({
          kind: 'import',
          from: component,
          field: null,
          targetName: target.name,
          targets: [target],
          line: isJsx ? null : line,
        });
      };

      for (const imp of fileRecord.sourceImports) {
        if (imp.typeOnly || imp.kind === 'export') {
          continue;
        }

        const targetFile = fileRecord.resolvedImportTargets.get(imp);

        if (!targetFile) {
          continue;
        }

        if (imp.bindings.length === 0 && (imp.kind === 'dynamic' || imp.kind === 'require')) {
          const classTokens = tokens.slice(rangeStart, rangeEnd + 1);
          const isInClass = isJsx
            ? classTokens.some((tok) => tok.kind === 'string' && tok.value === imp.specifier)
            : imp.line >= tokens[rangeStart].line && imp.line <= tokens[rangeEnd].lineEnd;

          if (!isInClass) {
            continue;
          }

          const named = new Set(
            classTokens
              .filter((tok) => tok.kind === 'identifier')
              .map((tok) => resolveExportedComponent(targetFile, tok.value))
              .filter((target) => target !== null),
          );
          const reached =
            named.size > 0
              ? [...named]
              : (fileRecordByPath.get(targetFile)?.file.components ?? []).filter((target) => target.exported);

          for (const target of reached) {
            addImport(target, imp.line);
          }

          continue;
        }

        for (const binding of imp.bindings) {
          if (binding.typeOnly) {
            continue;
          }

          if (binding.imported === '*') {
            for (const usage of findNamespaceMemberUsages(tokens, rangeStart, rangeEnd, binding.local)) {
              addImport(resolveExportedComponent(targetFile, usage.member), usage.line);
            }
          } else {
            const usageLine = findIdentifierUsageLine(tokens, rangeStart, rangeEnd, binding.local);

            if (usageLine !== null) {
              addImport(resolveExportedComponent(targetFile, binding.imported), usageLine);
            }
          }
        }
      }
    }

    mutableDependencies.sort(
      (a, b) =>
        byText(a.kind, b.kind) ||
        byText(a.field ?? '', b.field ?? '') ||
        byText(a.targetName, b.targetName) ||
        (a.line ?? 0) - (b.line ?? 0),
    );
  }

  const methods: ArchMethod[] = [];

  for (const { component } of mutableComponents) {
    const seenMethods = new Set<string>();
    const chain = getPrototypeChainOf(component.Class);

    for (let i = chain.length - 1; i >= 0; i -= 1) {
      const link = chain[i] as Class;
      const proto = link.prototype as Record<string, unknown> | undefined;

      if (!proto || proto === Object.prototype) {
        continue;
      }

      for (const propName of Object.getOwnPropertyNames(proto)) {
        if (propName === 'constructor' || seenMethods.has(propName)) {
          continue;
        }

        const descriptor = Object.getOwnPropertyDescriptor(proto, propName);

        if (descriptor && typeof descriptor.value === 'function') {
          seenMethods.add(propName);
          methods.push({
            component,
            name: propName,
            line: findMemberLine(component, propName),
            metadata: <T>(key: symbol | string): T | undefined => readMethodMetadata<T>(component.Class, propName, key),
          });
        }
      }
    }
  }

  methods.sort((a, b) => byText(a.component.name, b.component.name) || byText(a.name, b.name));

  const files: ArchFile[] = [...fileRecordByPath.values()]
    .map((record) => record.file)
    .sort((a, b) => byText(a.path, b.path));

  const components: ArchComponent[] = mutableComponents.map(({ component }) => component);

  return {
    root,
    baselineDir,
    entryFilePath,
    components,
    componentByClass,
    componentRecordByComponent,
    routes,
    files,
    fileRecordByPath,
    moduleExportsByPath,
    methods,
    knownTags,
  };
};

/**
 * Factory hook set by `project.ts` to wrap {@link ArchProjectData} into an {@link ArchProject}.
 * @internal
 */
export type ProjectFactory = (data: ArchProjectData) => ArchProject;

let projectFactory: ProjectFactory | null = null;

/**
 * Registers the {@link ArchProject} constructor used by {@link loadArchProject}.
 * @internal
 */
export const registerProjectFactory = (factory: ProjectFactory): void => {
  projectFactory = factory;
};

/**
 * Loads an Asena application's components, routes, files, imports, and methods into
 * an {@link ArchProject} for architecture testing.
 *
 * @param options - Optional loader configuration
 * @returns Loaded architecture project
 * @throws {ArchLoadError} When files fail to import, relative imports cannot resolve,
 * components are declared in the entry file, or no components are found
 */
export const loadArchProject = async (options?: ArchProjectOptions): Promise<ArchProject> => {
  const data = await loadArchProjectData(options);

  if (!projectFactory) {
    throw new Error('ArchProject factory is not initialized');
  }

  return projectFactory(data);
};
