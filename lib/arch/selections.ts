import * as path from 'node:path';
import { middlewareName } from '../devtools/snapshot';
import { ICoreServiceNames } from '../ioc/types/ICoreServiceNamesType';
import type { Class } from '../server/types';
import { findShortestCycles, findShortestPathToAny, formatDependencyEdge, suggestIntermediaryService } from './graph';
import type { ArchProjectData, InternalFileRecord } from './internal';
import { createRule, type InternalArchRule } from './rule';
import { getPrototypeChainOf } from '../utils/typedMetadata';
import { findConstructions, findReferenceLines } from './source';
import type {
  ArchComponent,
  ArchDependencyKind,
  ArchFile,
  ArchMethod,
  ArchRoute,
  ArchRule,
  ArchViolation,
  ComponentSelection,
  ComponentShould,
  ComponentShouldNot,
  DependOnOptions,
  FileSelection,
  FileShould,
  FileShouldNot,
  MethodSelection,
  MethodShould,
  MethodShouldNot,
  RouteSelection,
  RouteShould,
  RouteShouldNot,
} from './types';

/** Internal symbol identifying the subject kind of a selection. */
export const SELECTION_KIND = Symbol('asena.arch.selectionKind');

/** Internal symbol holding the human-readable description of a selection. */
export const SELECTION_DESCRIPTION = Symbol('asena.arch.selectionDescription');

/** Internal selection metadata read by architecture helpers. */
export interface TaggedSelection {
  readonly [SELECTION_KIND]: 'component' | 'route' | 'file' | 'method';
  readonly [SELECTION_DESCRIPTION]: string;
}

const ALL_DEPENDENCY_KINDS: readonly ArchDependencyKind[] = ['inject', 'strategy', 'middleware', 'import'];
const CORE_SERVICE_NAMES = new Set<string>(Object.values(ICoreServiceNames));

const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const matchesGlob = (value: string, pattern: string): boolean => new Bun.Glob(pattern).match(value);

const matchesFolderGlob = (filePath: string, glob: string): boolean => {
  if (matchesGlob(filePath, glob)) {
    return true;
  }

  if (!glob.includes('*') && !glob.includes('?') && !glob.includes('{')) {
    const normalized = glob.endsWith('/') ? glob.slice(0, -1) : glob;

    return filePath === normalized || filePath.startsWith(`${normalized}/`);
  }

  return false;
};

const withoutTrailingSlash = (value: string): string =>
  value.length > 1 && value.endsWith('/') ? value.slice(0, -1) : value;

const matchesPathGlob = (fullPath: string, fullGlob: string): boolean => {
  const routePath = withoutTrailingSlash(fullPath);
  const glob = withoutTrailingSlash(fullGlob);

  if (matchesGlob(routePath, glob)) {
    return true;
  }

  if (glob.endsWith('/**')) {
    const base = glob.slice(0, -3) || '/';

    return routePath === base || matchesGlob(routePath, base);
  }

  return false;
};

const matchesStringOrRegExp = (value: string, pattern: string | RegExp): boolean => {
  if (pattern instanceof RegExp) {
    return value.search(pattern) !== -1;
  }

  return matchesGlob(value, pattern);
};

const formatPattern = (pattern: string | RegExp): string =>
  pattern instanceof RegExp ? pattern.toString() : `'${pattern}'`;

const normalizeVia = (via?: ArchDependencyKind | readonly ArchDependencyKind[]): ReadonlySet<ArchDependencyKind> => {
  if (!via) {
    return new Set(ALL_DEPENDENCY_KINDS);
  }

  return new Set(Array.isArray(via) ? via : [via]);
};

const normalizeRoutePath = (routePath: string): string => {
  const collapsed = routePath.replace(/\/+/g, '/');
  const trimmed = collapsed.length > 1 && collapsed.endsWith('/') ? collapsed.slice(0, -1) : collapsed;

  return trimmed.replace(/\/:[^/]+/g, '/:');
};

/**
 * @param route - Route to name
 * @returns Violation subject of the route
 */
export const routeSubject = (route: ArchRoute): string =>
  `${route.httpMethod} ${route.path} (${route.controller.name}.${route.handler})`;

/**
 * @param method - Method to name
 * @returns Violation subject of the method
 */
export const methodSubject = (method: ArchMethod): string => `${method.component.name}.${method.name}`;

/**
 * @param selection - Selection created by this module
 * @param fallback - Text for a selection without a description
 * @returns Human-readable description of the selection
 */
export const getSelectionDescription = (selection: unknown, fallback: string): string => {
  const tagged = selection as Partial<TaggedSelection>;

  return tagged[SELECTION_DESCRIPTION] ?? fallback;
};

const dedupePreserveOrder = <T>(items: readonly T[]): T[] => {
  const seen = new Set<T>();
  const out: T[] = [];

  for (const item of items) {
    if (!seen.has(item)) {
      seen.add(item);
      out.push(item);
    }
  }

  return out;
};

const resolveReExportedComponent = (
  data: ArchProjectData,
  filePath: string,
  exportedName: string,
  visited: Set<string> = new Set(),
): ArchComponent | null => {
  const key = `${filePath}#${exportedName}`;

  if (visited.has(key)) {
    return null;
  }

  visited.add(key);

  const record = data.fileRecordByPath.get(filePath);

  if (!record) {
    return null;
  }

  for (const comp of record.file.components) {
    const compRec = data.componentRecordByComponent.get(comp);

    if (exportedName === 'default' && compRec?.outline?.isDefaultExport) {
      return comp;
    }

    if (comp.className === exportedName || comp.name === exportedName) {
      return comp;
    }
  }

  for (const imp of record.sourceImports) {
    if (imp.kind !== 'export' || imp.typeOnly) {
      continue;
    }

    const targetFile = record.resolvedImportTargets.get(imp);

    if (!targetFile) {
      continue;
    }

    if (imp.reExports === '*') {
      const found = resolveReExportedComponent(data, targetFile, exportedName, visited);

      if (found) {
        return found;
      }
    } else if (Array.isArray(imp.reExports)) {
      for (const entry of imp.reExports) {
        if (!entry.typeOnly && entry.exported === exportedName) {
          const found = resolveReExportedComponent(data, targetFile, entry.imported, visited);

          if (found) {
            return found;
          }
        }
      }
    }
  }

  return null;
};

/**
 * Computes directed file-to-file dependency edges from both imports and component DI edges.
 *
 * @param data - Project data
 * @param file - Source file
 * @param includeTypeOnlyImports - Whether type-only imports produce file edges
 * @returns Deduplicated target files with their offending source lines and reason labels
 */
export const collectFileDependencies = (
  data: ArchProjectData,
  file: ArchFile,
  includeTypeOnlyImports: boolean,
): { target: ArchFile; line: number | null; kind: 'import' | 'inject'; detail: string }[] => {
  const edges: { target: ArchFile; line: number | null; kind: 'import' | 'inject'; detail: string }[] = [];
  const seen = new Set<string>();

  for (const imp of file.imports) {
    if (!includeTypeOnlyImports && imp.typeOnly) {
      continue;
    }

    if (imp.target === null || imp.target === file.path) {
      continue;
    }

    const targetRecord = data.fileRecordByPath.get(imp.target);

    if (!targetRecord) {
      continue;
    }

    const dedupeKey = `import:${imp.target}:${imp.line}`;

    if (seen.has(dedupeKey)) {
      continue;
    }

    seen.add(dedupeKey);
    edges.push({
      target: targetRecord.file,
      line: imp.line,
      kind: 'import',
      detail: `${file.path} imports ${imp.target}`,
    });
  }

  for (const comp of file.components) {
    for (const dep of comp.dependencies) {
      if (dep.kind === 'import') {
        continue;
      }

      for (const targetComp of dep.targets) {
        if (targetComp.file === null || targetComp.file === file.path) {
          continue;
        }

        const targetRecord = data.fileRecordByPath.get(targetComp.file);

        if (!targetRecord) {
          continue;
        }

        const dedupeKey = `di:${targetComp.file}:${comp.name}:${dep.field ?? ''}:${targetComp.name}`;

        if (seen.has(dedupeKey)) {
          continue;
        }

        seen.add(dedupeKey);
        edges.push({
          target: targetRecord.file,
          line: dep.line ?? comp.line,
          kind: 'inject',
          detail: `${file.path} (${formatDependencyEdge(comp, dep.kind, dep.field, dep.targetName, targetComp.name)}) -> ${targetComp.file}`,
        });
      }
    }
  }

  return edges;
};

const isFieldUsedInClassOrSubclasses = (data: ArchProjectData, comp: ArchComponent, fieldName: string): boolean => {
  const compRecord = data.componentRecordByComponent.get(comp);

  if (!compRecord?.fileRecord || !compRecord.outline || compRecord.fileRecord.parsed.isJsx) {
    return true;
  }

  const outline = compRecord.outline;

  if (outline.bodyStartTokenIndex < 0 || outline.bodyEndTokenIndex < outline.bodyStartTokenIndex) {
    return true;
  }

  const tokens = compRecord.fileRecord.parsed.tokens;
  const member = outline.members.find((m) => m.name === fieldName && m.kind === 'field');

  for (let i = outline.bodyStartTokenIndex; i <= outline.bodyEndTokenIndex && i < tokens.length; i += 1) {
    if (member && i >= member.startTokenIndex && i <= member.endTokenIndex) {
      continue;
    }

    const tok = tokens[i];

    if (tok.kind === 'identifier' && tok.value === fieldName) {
      return true;
    }

    if (tok.kind === 'string' && tok.value === fieldName && i > 0 && tokens[i - 1].value === '[') {
      return true;
    }
  }

  if (!member) {
    const ancestorNames = new Set(
      getPrototypeChainOf(comp.Class)
        .filter((link) => link !== comp.Class)
        .map((link) => (link as Class).name),
    );
    let declaredInProject = false;

    for (const { parsed } of data.fileRecordByPath.values()) {
      for (const base of parsed.classes) {
        if (!ancestorNames.has(base.name)) {
          continue;
        }

        if (parsed.isJsx) {
          return true;
        }

        const baseMember = base.members.find((m) => m.name === fieldName && m.kind === 'field');

        declaredInProject ||= baseMember !== undefined;

        for (let i = base.bodyStartTokenIndex; i <= base.bodyEndTokenIndex && i < parsed.tokens.length; i += 1) {
          if (baseMember && i >= baseMember.startTokenIndex && i <= baseMember.endTokenIndex) {
            continue;
          }

          if (parsed.tokens[i]?.kind === 'identifier' && parsed.tokens[i].value === fieldName) {
            return true;
          }
        }
      }
    }

    if (!declaredInProject) {
      return true;
    }
  }

  for (const sub of data.components) {
    if (sub === comp || !(sub.Class.prototype instanceof comp.Class)) {
      continue;
    }

    const subRecord = data.componentRecordByComponent.get(sub);

    if (!subRecord?.fileRecord) {
      continue;
    }

    if (subRecord.fileRecord.parsed.isJsx) {
      return true;
    }

    for (const tok of subRecord.fileRecord.parsed.tokens) {
      if (tok.kind === 'identifier' && tok.value === fieldName) {
        return true;
      }
    }
  }

  for (const fileRecord of data.fileRecordByPath.values()) {
    if (fileRecord.parsed.isJsx) continue;

    const hasSubclassOutline = fileRecord.parsed.classes.some(
      (cls) => cls.extendsName === comp.className && cls.name !== comp.className,
    );

    if (!hasSubclassOutline) continue;

    for (const tok of fileRecord.parsed.tokens) {
      if (tok.kind === 'identifier' && tok.value === fieldName) {
        return true;
      }
    }
  }

  return false;
};

const findConstructedComponentsInFile = (
  data: ArchProjectData,
  fileRecord: InternalFileRecord,
): { component: ArchComponent; line: number | null }[] => {
  const newExprs = findConstructions(fileRecord.parsed);

  if (newExprs.length === 0) {
    return [];
  }

  const localByClassName = new Map<string, ArchComponent>();

  for (const comp of fileRecord.file.components) {
    localByClassName.set(comp.className, comp);
  }

  const importedBindingToComponent = new Map<string, ArchComponent>();
  const namespaceToFile = new Map<string, string>();

  for (const imp of fileRecord.sourceImports) {
    if (imp.typeOnly || imp.kind === 'export') {
      continue;
    }

    const targetFile = fileRecord.resolvedImportTargets.get(imp);

    if (!targetFile) {
      continue;
    }

    for (const binding of imp.bindings) {
      if (binding.typeOnly) {
        continue;
      }

      if (binding.imported === '*') {
        namespaceToFile.set(binding.local, targetFile);
      } else {
        const comp = resolveReExportedComponent(data, targetFile, binding.imported);

        if (comp) {
          importedBindingToComponent.set(binding.local, comp);
        }
      }
    }
  }

  const matches: { component: ArchComponent; line: number | null }[] = [];

  for (const expr of newExprs) {
    if (expr.qualifier === null) {
      const target = localByClassName.get(expr.name) ?? importedBindingToComponent.get(expr.name);

      if (target) {
        matches.push({ component: target, line: expr.line });
      }
    } else {
      const targetFile = namespaceToFile.get(expr.qualifier);

      if (targetFile) {
        const target = resolveReExportedComponent(data, targetFile, expr.name);

        if (target) {
          matches.push({ component: target, line: expr.line });
        }
      }
    }
  }

  return matches;
};

/**
 * Creates a lazy, immutable {@link ComponentSelection}.
 *
 * @param data - Project data
 * @param description - Human-readable description of the selection
 * @param resolve - Lazy resolver returning matching components
 * @returns Immutable component selection
 */
export const createComponentSelection = (
  data: ArchProjectData,
  description: string,
  resolve: () => readonly ArchComponent[],
): ComponentSelection => {
  const buildRule = (
    conditionDescription: string,
    evaluator: (subjects: readonly ArchComponent[], ruleDescription: string) => readonly ArchViolation[],
    requiredTarget?: ComponentSelection,
  ): InternalArchRule =>
    createRule({
      root: data.root,
      baselineDir: data.baselineDir,
      description: `${description} ${conditionDescription}`,
      allowEmptySelection: false,
      ignores: [],
      evaluate: (ruleDescription) => {
        const subjects = resolve();

        if (subjects.length === 0) {
          return { emptySelection: true, selectionDescription: description, violations: [] };
        }

        if (requiredTarget?.toArray().length === 0) {
          return {
            emptySelection: true,
            selectionDescription: getSelectionDescription(requiredTarget, 'target components'),
            violations: [],
          };
        }

        return {
          emptySelection: false,
          selectionDescription: description,
          violations: evaluator(subjects, ruleDescription),
        };
      },
    });

  const makeDependOnRule = (
    negated: boolean,
    targetSelection: ComponentSelection,
    options?: DependOnOptions,
  ): ArchRule => {
    const targetDesc = getSelectionDescription(targetSelection, 'selected components');
    const viaSet = normalizeVia(options?.via);
    const transitive = options?.transitive ?? false;
    const verb = negated ? 'should not depend on' : 'should depend on';

    return buildRule(
      `${verb} ${targetDesc}`,
      (subjects, ruleDesc) => {
        const targets = new Set<ArchComponent>(targetSelection.toArray());
        const violations: ArchViolation[] = [];

        const getNeighbors = (comp: ArchComponent): ArchComponent[] => {
          const next: ArchComponent[] = [];

          for (const dep of comp.dependencies) {
            if (!viaSet.has(dep.kind)) continue;

            for (const t of dep.targets) {
              if (t !== comp) {
                next.push(t);
              }
            }
          }

          return next;
        };

        for (const comp of subjects) {
          if (negated) {
            if (!transitive) {
              for (const dep of comp.dependencies) {
                if (!viaSet.has(dep.kind)) continue;

                for (const t of dep.targets) {
                  if (!targets.has(t)) continue;

                  const help = suggestIntermediaryService(data.components, comp, t, targets);

                  violations.push({
                    rule: ruleDesc,
                    subject: comp.name,
                    message: formatDependencyEdge(comp, dep.kind, dep.field, dep.targetName, t.name),
                    file: comp.file,
                    line: dep.line ?? comp.line,
                    key: `${comp.name}:${dep.kind}:${dep.field ?? ''}:${t.name}`,
                    ...(help ? { help } : {}),
                  });
                }
              }
            } else {
              for (const reachable of targets) {
                const pathToTarget = findShortestPathToAny(
                  comp,
                  new Set([reachable]),
                  (node) => (node !== comp && targets.has(node) ? [] : getNeighbors(node)),
                  (c) => c.name,
                );

                if (!pathToTarget) continue;

                const firstHop = pathToTarget[1];
                const finalTarget = pathToTarget[pathToTarget.length - 1];
                const firstDep = comp.dependencies.find((d) => viaSet.has(d.kind) && d.targets.includes(firstHop));
                const help = suggestIntermediaryService(data.components, comp, finalTarget, targets);

                if (pathToTarget.length === 2 && firstDep) {
                  violations.push({
                    rule: ruleDesc,
                    subject: comp.name,
                    message: formatDependencyEdge(
                      comp,
                      firstDep.kind,
                      firstDep.field,
                      firstDep.targetName,
                      finalTarget.name,
                    ),
                    file: comp.file,
                    line: firstDep.line ?? comp.line,
                    key: `${comp.name}:transitive:${finalTarget.name}`,
                    ...(help ? { help } : {}),
                  });
                } else {
                  const chain = pathToTarget.map((c) => c.name).join(' → ');

                  violations.push({
                    rule: ruleDesc,
                    subject: comp.name,
                    message: `${comp.name} transitively depends on ${finalTarget.name} (${chain})`,
                    file: comp.file,
                    line: firstDep?.line ?? comp.line,
                    key: `${comp.name}:transitive:${finalTarget.name}`,
                    ...(help ? { help } : {}),
                  });
                }
              }
            }
          } else {
            const depends = !transitive
              ? comp.dependencies.some((dep) => viaSet.has(dep.kind) && dep.targets.some((t) => targets.has(t)))
              : findShortestPathToAny(comp, targets, getNeighbors, (c) => c.name) !== null;

            if (!depends) {
              violations.push({
                rule: ruleDesc,
                subject: comp.name,
                message: `${comp.name} does not depend on any component in ${targetDesc}`,
                file: comp.file,
                line: comp.line,
                key: `${comp.name}:missing-dep:${targetDesc}`,
              });
            }
          }
        }

        return violations;
      },
      targetSelection,
    );
  };

  const makeBeDependedOnRule = (negated: boolean): ArchRule =>
    buildRule(negated ? 'should not be depended on' : 'should be depended on', (subjects, ruleDesc) => {
      const violations: ArchViolation[] = [];

      for (const comp of subjects) {
        const dependents: { from: ArchComponent; line: number | null; detail: string; keyPart: string }[] = [];

        for (const other of data.components) {
          if (other === comp) continue;

          for (const dep of other.dependencies) {
            if (dep.targets.includes(comp)) {
              dependents.push({
                from: other,
                line: dep.line ?? other.line,
                detail: formatDependencyEdge(other, dep.kind, dep.field, dep.targetName, comp.name),
                keyPart: `${other.name}:${dep.kind}:${dep.field ?? ''}`,
              });
            }
          }
        }

        if (!negated && dependents.length === 0) {
          violations.push({
            rule: ruleDesc,
            subject: comp.name,
            message: `${comp.name} is not depended on by any other component`,
            file: comp.file,
            line: comp.line,
            key: `${comp.name}:orphan`,
          });
        } else if (negated) {
          for (const incoming of dependents) {
            violations.push({
              rule: ruleDesc,
              subject: comp.name,
              message: incoming.detail,
              file: incoming.from.file,
              line: incoming.line,
              key: `${comp.name}:depended-on-by:${incoming.keyPart}`,
            });
          }
        }
      }

      return violations;
    });

  const makeImportPackageRule = (negated: boolean, glob: string): ArchRule =>
    buildRule(`${negated ? 'should not' : 'should'} import package '${glob}'`, (subjects, ruleDesc) => {
      const violations: ArchViolation[] = [];

      for (const comp of subjects) {
        const fileRecord = comp.file ? data.fileRecordByPath.get(comp.file) : undefined;
        const matchingImports = (fileRecord?.file.imports ?? []).filter(
          (imp) => imp.package !== null && matchesGlob(imp.package, glob),
        );

        if (negated) {
          for (const imp of matchingImports) {
            violations.push({
              rule: ruleDesc,
              subject: comp.name,
              message: `${comp.name} imports forbidden package '${imp.package}' ('${imp.specifier}')`,
              file: comp.file,
              line: imp.line,
              key: `${comp.name}:import-pkg:${imp.specifier}`,
            });
          }
        } else if (matchingImports.length === 0) {
          violations.push({
            rule: ruleDesc,
            subject: comp.name,
            message: `${comp.name} does not import any package matching '${glob}'`,
            file: comp.file,
            line: comp.line,
            key: `${comp.name}:missing-pkg:${glob}`,
          });
        }
      }

      return violations;
    });

  const makeSimpleComponentRule = (
    negated: boolean,
    clause: string,
    keyPrefix: string,
    predicate: (comp: ArchComponent) => boolean,
    formatMessage: (comp: ArchComponent) => string,
  ): ArchRule =>
    buildRule(`${negated ? 'should not' : 'should'} ${clause}`, (subjects, ruleDesc) => {
      const violations: ArchViolation[] = [];

      for (const comp of subjects) {
        const ok = predicate(comp);

        if (negated ? ok : !ok) {
          violations.push({
            rule: ruleDesc,
            subject: comp.name,
            message: formatMessage(comp),
            file: comp.file,
            line: comp.line,
            key: `${comp.name}:${keyPrefix}`,
          });
        }
      }

      return violations;
    });

  const shouldBuilder = (): ComponentShould => ({
    dependOn: (target, options) => makeDependOnRule(false, target, options),
    onlyDependOn: (allowedSelection) => {
      const allowedDesc = getSelectionDescription(allowedSelection, 'allowed components');

      return buildRule(`should only depend on ${allowedDesc}`, (subjects, ruleDesc) => {
        const allowed = new Set<ArchComponent>(allowedSelection.toArray());
        const violations: ArchViolation[] = [];

        for (const comp of subjects) {
          for (const dep of comp.dependencies) {
            for (const target of dep.targets) {
              if (target === comp || allowed.has(target)) {
                continue;
              }

              const help = suggestIntermediaryService(data.components, comp, target, new Set([target]));

              violations.push({
                rule: ruleDesc,
                subject: comp.name,
                message: formatDependencyEdge(comp, dep.kind, dep.field, dep.targetName, target.name),
                file: comp.file,
                line: dep.line ?? comp.line,
                key: `${comp.name}:only-depend:${dep.kind}:${dep.field ?? ''}:${target.name}`,
                ...(help ? { help } : {}),
              });
            }
          }
        }

        return violations;
      });
    },
    onlyBeDependedOnBy: (allowedSelection) => {
      const allowedDesc = getSelectionDescription(allowedSelection, 'allowed components');

      return buildRule(`should only be depended on by ${allowedDesc}`, (subjects, ruleDesc) => {
        const subjectSet = new Set<ArchComponent>(subjects);
        const allowed = new Set<ArchComponent>(allowedSelection.toArray());
        const violations: ArchViolation[] = [];

        for (const caller of data.components) {
          if (allowed.has(caller)) {
            continue;
          }

          for (const dep of caller.dependencies) {
            for (const target of dep.targets) {
              if (target === caller || !subjectSet.has(target)) {
                continue;
              }

              const help = suggestIntermediaryService(data.components, caller, target, subjectSet);

              violations.push({
                rule: ruleDesc,
                subject: caller.name,
                message: formatDependencyEdge(caller, dep.kind, dep.field, dep.targetName, target.name),
                file: caller.file,
                line: dep.line ?? caller.line,
                key: `${caller.name}:forbidden-caller:${dep.kind}:${dep.field ?? ''}:${target.name}`,
                ...(help ? { help } : {}),
              });
            }
          }
        }

        return violations;
      });
    },
    beDependedOn: () => makeBeDependedOnRule(false),
    importPackage: (glob) => makeImportPackageRule(false, glob),
    beFreeOfCycles: () =>
      buildRule('should be free of cycles', (subjects, ruleDesc) => {
        const subjectSet = new Set<ArchComponent>(subjects);
        const cycles = findShortestCycles(
          subjects,
          (comp) => {
            const neighbors: ArchComponent[] = [];

            for (const dep of comp.dependencies) {
              for (const t of dep.targets) {
                if (subjectSet.has(t)) {
                  neighbors.push(t);
                }
              }
            }

            return neighbors;
          },
          (c) => c.name,
        );

        return cycles.map((cycle) => {
          const first = cycle[0];
          const second = cycle[1];
          const edge = first.dependencies.find((d) => d.targets.includes(second));
          const cycleText = cycle.map((c) => c.name).join(' → ');

          return {
            rule: ruleDesc,
            subject: first.name,
            message: `circular dependency: ${cycleText}`,
            file: first.file,
            line: edge?.line ?? first.line,
            key: `cycle:${cycle.map((c) => c.name).join('->')}`,
          };
        });
      }),
    resolveInjections: () =>
      buildRule('should resolve all injections', (subjects, ruleDesc) => {
        const violations: ArchViolation[] = [];

        for (const comp of subjects) {
          for (const dep of comp.dependencies) {
            if (dep.kind !== 'inject') continue;

            if (dep.targets.length === 0 && !CORE_SERVICE_NAMES.has(dep.targetName)) {
              violations.push({
                rule: ruleDesc,
                subject: comp.name,
                message: `${comp.name} injects unresolved dependency '${dep.targetName}'${dep.field ? ` (field ${dep.field})` : ''}`,
                file: comp.file,
                line: dep.line ?? comp.line,
                key: `${comp.name}:unresolved:${dep.field ?? ''}:${dep.targetName}`,
              });
            }
          }
        }

        return violations;
      }),
    beExported: () =>
      makeSimpleComponentRule(
        false,
        'be exported',
        'exported',
        (c) => c.exported,
        (c) => `${c.name} is decorated as a component but not exported`,
      ),
    useEveryInjection: () =>
      buildRule('should use every injection', (subjects, ruleDesc) => {
        const violations: ArchViolation[] = [];

        for (const comp of subjects) {
          for (const dep of comp.dependencies) {
            if ((dep.kind !== 'inject' && dep.kind !== 'strategy') || dep.field === null) {
              continue;
            }

            if (!isFieldUsedInClassOrSubclasses(data, comp, dep.field)) {
              violations.push({
                rule: ruleDesc,
                subject: comp.name,
                message: `${comp.name} injects '${dep.targetName}' on field '${dep.field}' but never uses it`,
                file: comp.file,
                line: dep.line ?? comp.line,
                key: `${comp.name}:unused-injection:${dep.field}`,
              });
            }
          }
        }

        return violations;
      }),
    haveNameMatching: (pattern) =>
      makeSimpleComponentRule(
        false,
        `have name matching ${formatPattern(pattern)}`,
        `name:${formatPattern(pattern)}`,
        (c) => matchesStringOrRegExp(c.name, pattern),
        (c) => `${c.name} does not match name pattern ${formatPattern(pattern)}`,
      ),
    resideIn: (glob) =>
      makeSimpleComponentRule(
        false,
        `reside in '${glob}'`,
        `reside:${glob}`,
        (c) => c.file !== null && matchesFolderGlob(c.file, glob),
        (c) => `${c.name} resides in '${c.file ?? '<external>'}', expected '${glob}'`,
      ),
    haveScope: (scope) =>
      makeSimpleComponentRule(
        false,
        `have scope '${scope}'`,
        `scope:${scope}`,
        (c) => c.scope === scope,
        (c) => `${c.name} has scope '${c.scope}', expected '${scope}'`,
      ),
    extend: (Base) =>
      makeSimpleComponentRule(
        false,
        `extend ${Base.name}`,
        `extend:${Base.name}`,
        (c) => c.Class.prototype instanceof Base,
        (c) => `${c.name} does not extend ${Base.name}`,
      ),
    implement: (key) =>
      makeSimpleComponentRule(
        false,
        `implement '${key}'`,
        `implement:${key}`,
        (c) => c.interfaces.includes(key),
        (c) => `${c.name} does not implement '${key}'`,
      ),
    haveAtMostDependencies: (max) =>
      buildRule(`should have at most ${max} dependencies`, (subjects, ruleDesc) => {
        const violations: ArchViolation[] = [];

        for (const comp of subjects) {
          if (comp.dependencies.length > max) {
            violations.push({
              rule: ruleDesc,
              subject: comp.name,
              message: `${comp.name} has ${comp.dependencies.length} dependencies (maximum ${max})`,
              file: comp.file,
              line: comp.line,
              key: `${comp.name}:max-deps:${max}`,
            });
          }
        }

        return violations;
      }),
    satisfy: (predDesc, predicate) =>
      makeSimpleComponentRule(
        false,
        `satisfy '${predDesc}'`,
        `satisfy:${predDesc}`,
        predicate,
        (c) => `${c.name} does not satisfy '${predDesc}'`,
      ),
  });

  const shouldNotBuilder = (): ComponentShouldNot => ({
    dependOn: (target, options) => makeDependOnRule(true, target, options),
    beDependedOn: () => makeBeDependedOnRule(true),
    importPackage: (glob) => makeImportPackageRule(true, glob),
    beExported: () =>
      makeSimpleComponentRule(
        true,
        'be exported',
        'not-exported',
        (c) => c.exported,
        (c) => `${c.name} is exported`,
      ),
    haveNameMatching: (pattern) =>
      makeSimpleComponentRule(
        true,
        `have name matching ${formatPattern(pattern)}`,
        `not-name:${formatPattern(pattern)}`,
        (c) => matchesStringOrRegExp(c.name, pattern),
        (c) => `${c.name} matches forbidden name pattern ${formatPattern(pattern)}`,
      ),
    resideIn: (glob) =>
      makeSimpleComponentRule(
        true,
        `reside in '${glob}'`,
        `not-reside:${glob}`,
        (c) => c.file !== null && matchesFolderGlob(c.file, glob),
        (c) => `${c.name} resides in forbidden location '${c.file ?? '<external>'}'`,
      ),
    haveScope: (scope) =>
      makeSimpleComponentRule(
        true,
        `have scope '${scope}'`,
        `not-scope:${scope}`,
        (c) => c.scope === scope,
        (c) => `${c.name} has forbidden scope '${scope}'`,
      ),
    extend: (Base) =>
      makeSimpleComponentRule(
        true,
        `extend ${Base.name}`,
        `not-extend:${Base.name}`,
        (c) => c.Class.prototype instanceof Base,
        (c) => `${c.name} extends forbidden base class ${Base.name}`,
      ),
    implement: (key) =>
      makeSimpleComponentRule(
        true,
        `implement '${key}'`,
        `not-implement:${key}`,
        (c) => c.interfaces.includes(key),
        (c) => `${c.name} implements forbidden key '${key}'`,
      ),
    satisfy: (predDesc, predicate) =>
      makeSimpleComponentRule(
        true,
        `satisfy '${predDesc}'`,
        `not-satisfy:${predDesc}`,
        predicate,
        (c) => `${c.name} satisfies forbidden predicate '${predDesc}'`,
      ),
  });

  const selection: ComponentSelection & TaggedSelection = {
    [SELECTION_KIND]: 'component',
    [SELECTION_DESCRIPTION]: description,
    that: (predDesc, predicate) =>
      createComponentSelection(data, `${description} that ${predDesc}`, () => resolve().filter(predicate)),
    and: (other) =>
      createComponentSelection(data, `(${description} and ${getSelectionDescription(other, 'selection')})`, () => {
        const otherSet = new Set(other.toArray());

        return resolve().filter((c) => otherSet.has(c));
      }),
    or: (other) =>
      createComponentSelection(data, `(${description} or ${getSelectionDescription(other, 'selection')})`, () =>
        dedupePreserveOrder([...resolve(), ...other.toArray()]),
      ),
    except: (other) =>
      createComponentSelection(data, `${description} except ${getSelectionDescription(other, 'selection')}`, () => {
        const excluded = new Set(other.toArray());

        return resolve().filter((c) => !excluded.has(c));
      }),
    toArray: () => [...resolve()],
    inFolder: (glob) =>
      createComponentSelection(data, `${description} in '${glob}'`, () =>
        resolve().filter((c) => c.file !== null && matchesFolderGlob(c.file, glob)),
      ),
    named: (pattern) =>
      createComponentSelection(data, `${description} named ${formatPattern(pattern)}`, () =>
        resolve().filter((c) => matchesStringOrRegExp(c.name, pattern)),
      ),
    tagged: (tag) => {
      if (!data.knownTags.has(tag)) {
        const known = [...data.knownTags].sort(byText).join(', ');

        throw new Error(`Unknown tag '${tag}'. Known tags: ${known}`);
      }

      return createComponentSelection(data, `${description} tagged '${tag}'`, () =>
        resolve().filter((c) => c.tags.has(tag)),
      );
    },
    extending: (Base) =>
      createComponentSelection(data, `${description} extending ${Base.name}`, () =>
        resolve().filter((c) => c.Class.prototype instanceof Base),
      ),
    implementing: (key) =>
      createComponentSelection(data, `${description} implementing '${key}'`, () =>
        resolve().filter((c) => c.interfaces.includes(key)),
      ),
    withMetadata: (key) =>
      createComponentSelection(data, `${description} with metadata ${String(key)}`, () =>
        resolve().filter((c) => c.metadata(key) !== undefined),
      ),
    should: shouldBuilder,
    shouldNot: shouldNotBuilder,
  };

  return selection;
};

/**
 * Creates a lazy, immutable {@link RouteSelection}.
 *
 * @param data - Project data
 * @param description - Human-readable description of the selection
 * @param resolve - Lazy resolver returning matching routes
 * @returns Immutable route selection
 */
export const createRouteSelection = (
  data: ArchProjectData,
  description: string,
  resolve: () => readonly ArchRoute[],
): RouteSelection => {
  const buildRule = (
    conditionDescription: string,
    evaluator: (subjects: readonly ArchRoute[], ruleDescription: string) => readonly ArchViolation[],
  ): InternalArchRule =>
    createRule({
      root: data.root,
      baselineDir: data.baselineDir,
      description: `${description} ${conditionDescription}`,
      allowEmptySelection: false,
      ignores: [],
      evaluate: (ruleDescription) => {
        const subjects = resolve();

        if (subjects.length === 0) {
          return { emptySelection: true, selectionDescription: description, violations: [] };
        }

        return {
          emptySelection: false,
          selectionDescription: description,
          violations: evaluator(subjects, ruleDescription),
        };
      },
    });

  const makeSimpleRouteRule = (
    negated: boolean,
    clause: string,
    keyPrefix: string,
    predicate: (route: ArchRoute) => boolean,
    formatMessage: (route: ArchRoute) => string,
  ): ArchRule =>
    buildRule(`${negated ? 'should not' : 'should'} ${clause}`, (subjects, ruleDesc) => {
      const violations: ArchViolation[] = [];

      for (const route of subjects) {
        const ok = predicate(route);

        if (negated ? ok : !ok) {
          const subject = routeSubject(route);

          violations.push({
            rule: ruleDesc,
            subject,
            message: formatMessage(route),
            file: route.controller.file,
            line: route.line ?? route.controller.line,
            key: `${route.controller.name}.${route.handler}:${keyPrefix}`,
          });
        }
      }

      return violations;
    });

  const resolveMiddlewareTargetName = (mw: Class | string): string =>
    typeof mw === 'string' ? mw : middlewareName(mw);

  const shouldBuilder = (): RouteShould => ({
    haveMiddleware: (mw) => {
      const targetName = resolveMiddlewareTargetName(mw);

      return makeSimpleRouteRule(
        false,
        `have middleware '${targetName}'`,
        `middleware:${targetName}`,
        (r) => r.middlewares.includes(targetName) || r.validator === targetName,
        (r) => `${routeSubject(r)} is missing middleware '${targetName}'`,
      );
    },
    beProtected: () =>
      makeSimpleRouteRule(
        false,
        'be protected',
        'protected',
        (r) => r.guard?.access === 'protected',
        (r) => `${routeSubject(r)} is not protected`,
      ),
    declareAccess: () =>
      makeSimpleRouteRule(
        false,
        'declare access',
        'declare-access',
        (r) => r.guard !== undefined,
        (r) => `${routeSubject(r)} declares neither @Protected nor @Public`,
      ),
    validateBody: () =>
      makeSimpleRouteRule(
        false,
        'validate body',
        'validate-body',
        (r) => r.hasBodySchema,
        (r) => `${routeSubject(r)} does not validate its request body`,
      ),
    beUnique: () =>
      buildRule('should be unique', (subjects, ruleDesc) => {
        const grouped = new Map<string, ArchRoute[]>();

        for (const route of subjects) {
          const key = `${route.httpMethod} ${normalizeRoutePath(route.path)}`;
          const list = grouped.get(key) ?? [];

          list.push(route);
          grouped.set(key, list);
        }

        const violations: ArchViolation[] = [];

        for (const [signature, group] of grouped) {
          if (group.length <= 1) continue;

          const first = group[0];

          for (let i = 1; i < group.length; i += 1) {
            const dup = group[i];

            violations.push({
              rule: ruleDesc,
              subject: routeSubject(dup),
              message: `${routeSubject(dup)} duplicates ${routeSubject(first)} (normalized '${signature}')`,
              file: dup.controller.file,
              line: dup.line ?? dup.controller.line,
              key: `duplicate-route:${signature}:${dup.controller.name}.${dup.handler}`,
            });
          }
        }

        return violations;
      }),
    havePathMatching: (pattern) =>
      makeSimpleRouteRule(
        false,
        `have path matching ${formatPattern(pattern)}`,
        `path:${formatPattern(pattern)}`,
        (r) => (pattern instanceof RegExp ? r.path.search(pattern) !== -1 : matchesPathGlob(r.path, pattern)),
        (r) => `${routeSubject(r)} path '${r.path}' does not match ${formatPattern(pattern)}`,
      ),
    satisfy: (predDesc, predicate) =>
      makeSimpleRouteRule(
        false,
        `satisfy '${predDesc}'`,
        `satisfy:${predDesc}`,
        predicate,
        (r) => `${routeSubject(r)} does not satisfy '${predDesc}'`,
      ),
  });

  const shouldNotBuilder = (): RouteShouldNot => ({
    haveMiddleware: (mw) => {
      const targetName = resolveMiddlewareTargetName(mw);

      return makeSimpleRouteRule(
        true,
        `have middleware '${targetName}'`,
        `not-middleware:${targetName}`,
        (r) => r.middlewares.includes(targetName) || r.validator === targetName,
        (r) => `${routeSubject(r)} uses forbidden middleware '${targetName}'`,
      );
    },
    beProtected: () =>
      makeSimpleRouteRule(
        true,
        'be protected',
        'not-protected',
        (r) => r.guard?.access === 'protected',
        (r) => `${routeSubject(r)} is protected`,
      ),
    declareAccess: () =>
      makeSimpleRouteRule(
        true,
        'declare access',
        'not-declare-access',
        (r) => r.guard !== undefined,
        (r) => `${routeSubject(r)} declares access (${r.guard?.access ?? 'unknown'})`,
      ),
    validateBody: () =>
      makeSimpleRouteRule(
        true,
        'validate body',
        'not-validate-body',
        (r) => r.hasBodySchema,
        (r) => `${routeSubject(r)} validates a request body`,
      ),
    havePathMatching: (pattern) =>
      makeSimpleRouteRule(
        true,
        `have path matching ${formatPattern(pattern)}`,
        `not-path:${formatPattern(pattern)}`,
        (r) => (pattern instanceof RegExp ? r.path.search(pattern) !== -1 : matchesPathGlob(r.path, pattern)),
        (r) => `${routeSubject(r)} path '${r.path}' matches forbidden pattern ${formatPattern(pattern)}`,
      ),
    satisfy: (predDesc, predicate) =>
      makeSimpleRouteRule(
        true,
        `satisfy '${predDesc}'`,
        `not-satisfy:${predDesc}`,
        predicate,
        (r) => `${routeSubject(r)} satisfies forbidden predicate '${predDesc}'`,
      ),
  });

  const selection: RouteSelection & TaggedSelection = {
    [SELECTION_KIND]: 'route',
    [SELECTION_DESCRIPTION]: description,
    that: (predDesc, predicate) =>
      createRouteSelection(data, `${description} that ${predDesc}`, () => resolve().filter(predicate)),
    and: (other) =>
      createRouteSelection(data, `(${description} and ${getSelectionDescription(other, 'selection')})`, () => {
        const otherSet = new Set(other.toArray());

        return resolve().filter((r) => otherSet.has(r));
      }),
    or: (other) =>
      createRouteSelection(data, `(${description} or ${getSelectionDescription(other, 'selection')})`, () =>
        dedupePreserveOrder([...resolve(), ...other.toArray()]),
      ),
    except: (other) =>
      createRouteSelection(data, `${description} except ${getSelectionDescription(other, 'selection')}`, () => {
        const excluded = new Set(other.toArray());

        return resolve().filter((r) => !excluded.has(r));
      }),
    toArray: () => [...resolve()],
    method: (...verbs) => {
      const normalized = new Set(verbs.map((v) => v.toUpperCase()));

      return createRouteSelection(data, `${description} [${[...normalized].join(', ')}]`, () =>
        resolve().filter((r) => normalized.has(r.httpMethod)),
      );
    },
    path: (glob) =>
      createRouteSelection(data, `${description} matching path '${glob}'`, () =>
        resolve().filter((r) => matchesPathGlob(r.path, glob)),
      ),
    of: (components) =>
      createRouteSelection(data, `${description} of ${getSelectionDescription(components, 'components')}`, () => {
        const compSet = new Set(components.toArray());

        return resolve().filter((r) => compSet.has(r.controller));
      }),
    should: shouldBuilder,
    shouldNot: shouldNotBuilder,
  };

  return selection;
};

/**
 * Creates a lazy, immutable {@link FileSelection}.
 *
 * @param data - Project data
 * @param description - Human-readable description of the selection
 * @param resolve - Lazy resolver returning matching files
 * @returns Immutable file selection
 */
export const createFileSelection = (
  data: ArchProjectData,
  description: string,
  resolve: () => readonly ArchFile[],
): FileSelection => {
  const buildRule = (
    conditionDescription: string,
    evaluator: (subjects: readonly ArchFile[], ruleDescription: string) => readonly ArchViolation[],
    requiredTarget?: FileSelection,
  ): InternalArchRule =>
    createRule({
      root: data.root,
      baselineDir: data.baselineDir,
      description: `${description} ${conditionDescription}`,
      allowEmptySelection: false,
      ignores: [],
      evaluate: (ruleDescription) => {
        const subjects = resolve();

        if (subjects.length === 0) {
          return { emptySelection: true, selectionDescription: description, violations: [] };
        }

        if (requiredTarget?.toArray().length === 0) {
          return {
            emptySelection: true,
            selectionDescription: getSelectionDescription(requiredTarget, 'target files'),
            violations: [],
          };
        }

        return {
          emptySelection: false,
          selectionDescription: description,
          violations: evaluator(subjects, ruleDescription),
        };
      },
    });

  const makeDependOnRule = (negated: boolean, targetFiles: FileSelection): ArchRule => {
    const targetDesc = getSelectionDescription(targetFiles, 'selected files');

    return buildRule(
      `${negated ? 'should not' : 'should'} depend on ${targetDesc}`,
      (subjects, ruleDesc) => {
        const targets = new Set<ArchFile>(targetFiles.toArray());
        const violations: ArchViolation[] = [];

        for (const file of subjects) {
          const edges = collectFileDependencies(data, file, true).filter((edge) => targets.has(edge.target));

          if (negated) {
            for (const edge of edges) {
              violations.push({
                rule: ruleDesc,
                subject: file.path,
                message: edge.detail,
                file: file.path,
                line: edge.line,
                key: `${file.path}:dep:${edge.kind}:${edge.target.path}`,
              });
            }
          } else if (edges.length === 0) {
            violations.push({
              rule: ruleDesc,
              subject: file.path,
              message: `${file.path} does not depend on any file in ${targetDesc}`,
              file: file.path,
              line: 1,
              key: `${file.path}:missing-file-dep:${targetDesc}`,
            });
          }
        }

        return violations;
      },
      targetFiles,
    );
  };

  const makeImportPackageRule = (negated: boolean, glob: string): ArchRule =>
    buildRule(`${negated ? 'should not' : 'should'} import package '${glob}'`, (subjects, ruleDesc) => {
      const violations: ArchViolation[] = [];

      for (const file of subjects) {
        const matches = file.imports.filter((imp) => imp.package !== null && matchesGlob(imp.package, glob));

        if (negated) {
          for (const imp of matches) {
            violations.push({
              rule: ruleDesc,
              subject: file.path,
              message: `${file.path} imports forbidden package '${imp.package}' ('${imp.specifier}')`,
              file: file.path,
              line: imp.line,
              key: `${file.path}:import-pkg:${imp.specifier}`,
            });
          }
        } else if (matches.length === 0) {
          violations.push({
            rule: ruleDesc,
            subject: file.path,
            message: `${file.path} does not import any package matching '${glob}'`,
            file: file.path,
            line: 1,
            key: `${file.path}:missing-pkg:${glob}`,
          });
        }
      }

      return violations;
    });

  const makeReferenceRule = (negated: boolean, name: string): ArchRule =>
    buildRule(`${negated ? 'should not' : 'should'} reference '${name}'`, (subjects, ruleDesc) => {
      const violations: ArchViolation[] = [];

      for (const file of subjects) {
        const record = data.fileRecordByPath.get(file.path);
        const lines = record ? findReferenceLines(record.parsed, name) : [];

        if (negated) {
          for (const line of lines) {
            violations.push({
              rule: ruleDesc,
              subject: file.path,
              message: `${file.path} references '${name}'`,
              file: file.path,
              line,
              key: `${file.path}:ref:${name}`,
            });
          }
        } else if (lines.length === 0) {
          violations.push({
            rule: ruleDesc,
            subject: file.path,
            message: `${file.path} does not reference '${name}'`,
            file: file.path,
            line: 1,
            key: `${file.path}:missing-ref:${name}`,
          });
        }
      }

      return violations;
    });

  const makeConstructRule = (negated: boolean): ArchRule =>
    buildRule(`${negated ? 'should not' : 'should'} construct components`, (subjects, ruleDesc) => {
      const violations: ArchViolation[] = [];

      for (const file of subjects) {
        const record = data.fileRecordByPath.get(file.path);
        const constructed = record ? findConstructedComponentsInFile(data, record) : [];

        if (negated) {
          for (const entry of constructed) {
            violations.push({
              rule: ruleDesc,
              subject: file.path,
              message: `${file.path} constructs component '${entry.component.name}' directly with new`,
              file: file.path,
              line: entry.line,
              key: `${file.path}:construct:${entry.component.name}`,
              help: `inject ${entry.component.name} via @Inject(${entry.component.name}) instead of calling new`,
            });
          }
        } else if (constructed.length === 0) {
          violations.push({
            rule: ruleDesc,
            subject: file.path,
            message: `${file.path} does not construct any project component`,
            file: file.path,
            line: 1,
            key: `${file.path}:no-construct`,
          });
        }
      }

      return violations;
    });

  const shouldBuilder = (): FileShould => ({
    dependOn: (files) => makeDependOnRule(false, files),
    onlyDependOn: (allowedSelection) => {
      const allowedDesc = getSelectionDescription(allowedSelection, 'allowed files');

      return buildRule(`should only depend on ${allowedDesc}`, (subjects, ruleDesc) => {
        const allowed = new Set<ArchFile>(allowedSelection.toArray());
        const violations: ArchViolation[] = [];

        for (const file of subjects) {
          for (const edge of collectFileDependencies(data, file, true)) {
            if (edge.target === file || allowed.has(edge.target)) {
              continue;
            }

            violations.push({
              rule: ruleDesc,
              subject: file.path,
              message: edge.detail,
              file: file.path,
              line: edge.line,
              key: `${file.path}:only-dep:${edge.kind}:${edge.target.path}`,
            });
          }
        }

        return violations;
      });
    },
    importPackage: (glob) => makeImportPackageRule(false, glob),
    beFreeOfCycles: () =>
      buildRule('should be free of cycles', (subjects, ruleDesc) => {
        const subjectSet = new Set<ArchFile>(subjects);
        const edgeCache = new Map<ArchFile, ReturnType<typeof collectFileDependencies>>();

        const getEdges = (file: ArchFile) => {
          let cached = edgeCache.get(file);

          if (!cached) {
            cached = collectFileDependencies(data, file, false).filter((e) => subjectSet.has(e.target));
            edgeCache.set(file, cached);
          }

          return cached;
        };

        const cycles = findShortestCycles(
          subjects,
          (file) => getEdges(file).map((e) => e.target),
          (f) => f.path,
        );

        return cycles.map((cycle) => {
          const first = cycle[0];
          const second = cycle[1];
          const edge = getEdges(first).find((e) => e.target === second);
          const cycleText = cycle.map((f) => f.path).join(' → ');

          return {
            rule: ruleDesc,
            subject: first.path,
            message: `circular file dependency: ${cycleText}`,
            file: first.path,
            line: edge?.line ?? 1,
            key: `file-cycle:${cycle.map((f) => f.path).join('->')}`,
          };
        });
      }),
    reference: (name) => makeReferenceRule(false, name),
    constructComponents: () => makeConstructRule(false),
    haveAtMostLines: (max) =>
      buildRule(`should have at most ${max} lines`, (subjects, ruleDesc) => {
        const violations: ArchViolation[] = [];

        for (const file of subjects) {
          if (file.lines > max) {
            violations.push({
              rule: ruleDesc,
              subject: file.path,
              message: `${file.path} has ${file.lines} lines (maximum ${max})`,
              file: file.path,
              line: file.lines,
              key: `${file.path}:max-lines:${max}`,
            });
          }
        }

        return violations;
      }),
    satisfy: (predDesc, predicate) =>
      buildRule(`should satisfy '${predDesc}'`, (subjects, ruleDesc) =>
        subjects
          .filter((f) => !predicate(f))
          .map((f) => ({
            rule: ruleDesc,
            subject: f.path,
            message: `${f.path} does not satisfy '${predDesc}'`,
            file: f.path,
            line: 1,
            key: `${f.path}:satisfy:${predDesc}`,
          })),
      ),
  });

  const shouldNotBuilder = (): FileShouldNot => ({
    dependOn: (files) => makeDependOnRule(true, files),
    importPackage: (glob) => makeImportPackageRule(true, glob),
    reference: (name) => makeReferenceRule(true, name),
    constructComponents: () => makeConstructRule(true),
    satisfy: (predDesc, predicate) =>
      buildRule(`should not satisfy '${predDesc}'`, (subjects, ruleDesc) =>
        subjects
          .filter((f) => predicate(f))
          .map((f) => ({
            rule: ruleDesc,
            subject: f.path,
            message: `${f.path} satisfies forbidden predicate '${predDesc}'`,
            file: f.path,
            line: 1,
            key: `${f.path}:not-satisfy:${predDesc}`,
          })),
      ),
  });

  const selection: FileSelection & TaggedSelection = {
    [SELECTION_KIND]: 'file',
    [SELECTION_DESCRIPTION]: description,
    that: (predDesc, predicate) =>
      createFileSelection(data, `${description} that ${predDesc}`, () => resolve().filter(predicate)),
    and: (other) =>
      createFileSelection(data, `(${description} and ${getSelectionDescription(other, 'selection')})`, () => {
        const otherSet = new Set(other.toArray());

        return resolve().filter((f) => otherSet.has(f));
      }),
    or: (other) =>
      createFileSelection(data, `(${description} or ${getSelectionDescription(other, 'selection')})`, () =>
        dedupePreserveOrder([...resolve(), ...other.toArray()]),
      ),
    except: (other) =>
      createFileSelection(data, `${description} except ${getSelectionDescription(other, 'selection')}`, () => {
        const excluded = new Set(other.toArray());

        return resolve().filter((f) => !excluded.has(f));
      }),
    toArray: () => [...resolve()],
    inFolder: (glob) =>
      createFileSelection(data, `${description} in '${glob}'`, () =>
        resolve().filter((f) => matchesFolderGlob(f.path, glob)),
      ),
    named: (pattern) =>
      createFileSelection(data, `${description} named ${formatPattern(pattern)}`, () =>
        resolve().filter((f) => {
          if (typeof pattern === 'string' && pattern.includes('/')) {
            return matchesGlob(f.path, pattern);
          }

          return matchesStringOrRegExp(path.posix.basename(f.path), pattern);
        }),
      ),
    should: shouldBuilder,
    shouldNot: shouldNotBuilder,
  };

  return selection;
};

/**
 * Creates a lazy, immutable {@link MethodSelection}.
 *
 * @param data - Project data
 * @param description - Human-readable description of the selection
 * @param resolve - Lazy resolver returning matching methods
 * @returns Immutable method selection
 */
export const createMethodSelection = (
  data: ArchProjectData,
  description: string,
  resolve: () => readonly ArchMethod[],
): MethodSelection => {
  const buildRule = (
    conditionDescription: string,
    evaluator: (subjects: readonly ArchMethod[], ruleDescription: string) => readonly ArchViolation[],
    requiredTarget?: ComponentSelection,
  ): InternalArchRule =>
    createRule({
      root: data.root,
      baselineDir: data.baselineDir,
      description: `${description} ${conditionDescription}`,
      allowEmptySelection: false,
      ignores: [],
      evaluate: (ruleDescription) => {
        const subjects = resolve();

        if (subjects.length === 0) {
          return { emptySelection: true, selectionDescription: description, violations: [] };
        }

        if (requiredTarget?.toArray().length === 0) {
          return {
            emptySelection: true,
            selectionDescription: getSelectionDescription(requiredTarget, 'target components'),
            violations: [],
          };
        }

        return {
          emptySelection: false,
          selectionDescription: description,
          violations: evaluator(subjects, ruleDescription),
        };
      },
    });

  const makeSimpleMethodRule = (
    negated: boolean,
    clause: string,
    keyPrefix: string,
    predicate: (method: ArchMethod) => boolean,
    formatMessage: (method: ArchMethod) => string,
  ): ArchRule =>
    buildRule(`${negated ? 'should not' : 'should'} ${clause}`, (subjects, ruleDesc) => {
      const violations: ArchViolation[] = [];

      for (const method of subjects) {
        const ok = predicate(method);

        if (negated ? ok : !ok) {
          violations.push({
            rule: ruleDesc,
            subject: methodSubject(method),
            message: formatMessage(method),
            file: method.component.file,
            line: method.line ?? method.component.line,
            key: `${method.component.name}.${method.name}:${keyPrefix}`,
          });
        }
      }

      return violations;
    });

  const shouldBuilder = (): MethodShould => ({
    beDeclaredIn: (components) => {
      const compDesc = getSelectionDescription(components, 'selected components');

      return buildRule(`should be declared in ${compDesc}`, (subjects, ruleDesc) => {
        const allowed = new Set(components.toArray());

        return subjects
          .filter((m) => !allowed.has(m.component))
          .map((m) => ({
            rule: ruleDesc,
            subject: methodSubject(m),
            message: `${methodSubject(m)} is declared in ${m.component.name}, not in ${compDesc}`,
            file: m.component.file,
            line: m.line ?? m.component.line,
            key: `${m.component.name}.${m.name}:declared-in:${compDesc}`,
          }));
      });
    },
    haveNameMatching: (pattern) =>
      makeSimpleMethodRule(
        false,
        `have name matching ${formatPattern(pattern)}`,
        `name:${formatPattern(pattern)}`,
        (m) => matchesStringOrRegExp(m.name, pattern),
        (m) => `${methodSubject(m)} does not match name pattern ${formatPattern(pattern)}`,
      ),
    satisfy: (predDesc, predicate) =>
      makeSimpleMethodRule(
        false,
        `satisfy '${predDesc}'`,
        `satisfy:${predDesc}`,
        predicate,
        (m) => `${methodSubject(m)} does not satisfy '${predDesc}'`,
      ),
  });

  const shouldNotBuilder = (): MethodShouldNot => ({
    beDeclaredIn: (components) => {
      const compDesc = getSelectionDescription(components, 'selected components');

      return buildRule(
        `should not be declared in ${compDesc}`,
        (subjects, ruleDesc) => {
          const forbidden = new Set(components.toArray());

          return subjects
            .filter((m) => forbidden.has(m.component))
            .map((m) => ({
              rule: ruleDesc,
              subject: methodSubject(m),
              message: `${methodSubject(m)} is declared in forbidden ${m.component.name}`,
              file: m.component.file,
              line: m.line ?? m.component.line,
              key: `${m.component.name}.${m.name}:not-declared-in:${compDesc}`,
            }));
        },
        components,
      );
    },
    haveNameMatching: (pattern) =>
      makeSimpleMethodRule(
        true,
        `have name matching ${formatPattern(pattern)}`,
        `not-name:${formatPattern(pattern)}`,
        (m) => matchesStringOrRegExp(m.name, pattern),
        (m) => `${methodSubject(m)} matches forbidden name pattern ${formatPattern(pattern)}`,
      ),
    satisfy: (predDesc, predicate) =>
      makeSimpleMethodRule(
        true,
        `satisfy '${predDesc}'`,
        `not-satisfy:${predDesc}`,
        predicate,
        (m) => `${methodSubject(m)} satisfies forbidden predicate '${predDesc}'`,
      ),
  });

  const selection: MethodSelection & TaggedSelection = {
    [SELECTION_KIND]: 'method',
    [SELECTION_DESCRIPTION]: description,
    that: (predDesc, predicate) =>
      createMethodSelection(data, `${description} that ${predDesc}`, () => resolve().filter(predicate)),
    and: (other) =>
      createMethodSelection(data, `(${description} and ${getSelectionDescription(other, 'selection')})`, () => {
        const otherSet = new Set(other.toArray());

        return resolve().filter((m) => otherSet.has(m));
      }),
    or: (other) =>
      createMethodSelection(data, `(${description} or ${getSelectionDescription(other, 'selection')})`, () =>
        dedupePreserveOrder([...resolve(), ...other.toArray()]),
      ),
    except: (other) =>
      createMethodSelection(data, `${description} except ${getSelectionDescription(other, 'selection')}`, () => {
        const excluded = new Set(other.toArray());

        return resolve().filter((m) => !excluded.has(m));
      }),
    toArray: () => [...resolve()],
    of: (components) =>
      createMethodSelection(data, `${description} of ${getSelectionDescription(components, 'components')}`, () => {
        const compSet = new Set(components.toArray());

        return resolve().filter((m) => compSet.has(m.component));
      }),
    named: (pattern) =>
      createMethodSelection(data, `${description} named ${formatPattern(pattern)}`, () =>
        resolve().filter((m) => matchesStringOrRegExp(m.name, pattern)),
      ),
    withMetadata: (key) =>
      createMethodSelection(data, `${description} with metadata ${String(key)}`, () =>
        resolve().filter((m) => m.metadata(key) !== undefined),
      ),
    should: shouldBuilder,
    shouldNot: shouldNotBuilder,
  };

  return selection;
};
