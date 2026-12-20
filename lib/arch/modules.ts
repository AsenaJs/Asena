import * as path from 'node:path';
import type { Class } from '../server/types';
import { allocateMermaidIds } from './export';
import { findShortestCycles, formatDependencyEdge } from './graph';
import type { ArchProjectData, InternalFileRecord } from './internal';
import { createRule } from './rule';
import type {
  ArchComponent,
  ArchFile,
  ArchModuleMetrics,
  ArchModules,
  ArchModulesOptions,
  ArchRule,
  ArchViolation,
} from './types';

interface DiscoveredModule {
  name: string;
  dir: string;
  files: ArchFile[];
  publicFiles: Set<string>;
  publicComponents: Set<ArchComponent>;
}

interface ModuleEdge {
  from: string;
  to: string;
  kind: 'import' | 'inject';
  isPublic: boolean;
  file: string | null;
  line: number | null;
  detail: string;
  key: string;
}

const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const matchesGlob = (value: string, pattern: string): boolean => new Bun.Glob(pattern).match(value);

const findExportedComponents = (data: ArchProjectData, filePath: string): ArchComponent[] =>
  Object.values(data.moduleExportsByPath.get(filePath) ?? {})
    .map((value) => data.componentByClass.get(value as Class))
    .filter((comp) => comp !== undefined);

const discoverModules = (
  data: ArchProjectData,
  glob: string,
  publicApi: readonly string[],
): {
  modules: DiscoveredModule[];
  moduleByFile: Map<string, DiscoveredModule>;
  moduleByComponent: Map<ArchComponent, DiscoveredModule>;
} => {
  const matcher = new Bun.Glob(glob.endsWith('/') ? glob.slice(0, -1) : glob);
  const filesByDir = new Map<string, ArchFile[]>();

  for (const file of data.files) {
    const fileParts = file.path.split('/');
    const dir = fileParts
      .slice(0, -1)
      .map((_, index) => fileParts.slice(0, index + 1).join('/'))
      .find((ancestor) => matcher.match(ancestor));

    if (dir !== undefined) {
      filesByDir.set(dir, [...(filesByDir.get(dir) ?? []), file]);
    }
  }

  const dirs = [...filesByDir.keys()];
  const modules = [...filesByDir]
    .map(([dir, files]): DiscoveredModule => {
      const folder = path.posix.basename(dir);
      const isShared = dirs.some((other) => other !== dir && path.posix.basename(other) === folder);

      return {
        name: isShared ? dir : folder,
        dir,
        files,
        publicFiles: new Set(),
        publicComponents: new Set(),
      };
    })
    .sort((a, b) => byText(a.name, b.name));
  const moduleByFile = new Map<string, DiscoveredModule>();
  const moduleByComponent = new Map<ArchComponent, DiscoveredModule>();

  for (const mod of modules) {
    for (const file of mod.files) {
      moduleByFile.set(file.path, mod);

      for (const comp of file.components) {
        moduleByComponent.set(comp, mod);
      }

      const relInMod = file.path.slice(mod.dir.length + 1);

      if (publicApi.some((pattern) => matchesGlob(relInMod, pattern))) {
        mod.publicFiles.add(file.path);

        for (const comp of findExportedComponents(data, file.path)) {
          mod.publicComponents.add(comp);
        }
      }
    }
  }

  return { modules, moduleByFile, moduleByComponent };
};

const collectModuleEdges = (
  data: ArchProjectData,
  modules: readonly DiscoveredModule[],
  moduleByFile: ReadonlyMap<string, DiscoveredModule>,
  moduleByComponent: ReadonlyMap<ArchComponent, DiscoveredModule>,
): ModuleEdge[] => {
  const edges: ModuleEdge[] = [];
  const seen = new Set<string>();

  for (const mod of modules) {
    for (const file of mod.files) {
      const record: InternalFileRecord | undefined = data.fileRecordByPath.get(file.path);

      if (!record) continue;

      for (const imp of file.imports) {
        if (imp.target === null) continue;

        const targetMod = moduleByFile.get(imp.target);

        if (!targetMod || targetMod === mod) continue;

        const dedupeKey = `import:${mod.name}:${targetMod.name}:${file.path}:${imp.target}:${imp.line}`;

        if (seen.has(dedupeKey)) continue;

        seen.add(dedupeKey);
        edges.push({
          from: mod.name,
          to: targetMod.name,
          kind: 'import',
          isPublic: targetMod.publicFiles.has(imp.target),
          file: file.path,
          line: imp.line,
          detail: `module '${mod.name}' imports '${imp.target}' from module '${targetMod.name}'`,
          key: `module-import:${mod.name}->${targetMod.name}:${file.path}:${imp.target}`,
        });
      }

      for (const comp of file.components) {
        for (const dep of comp.dependencies) {
          if (dep.kind === 'import') continue;

          for (const targetComp of dep.targets) {
            const targetMod = moduleByComponent.get(targetComp);

            if (!targetMod || targetMod === mod) continue;

            const dedupeKey = `di:${mod.name}:${targetMod.name}:${comp.name}:${dep.field ?? ''}:${targetComp.name}`;

            if (seen.has(dedupeKey)) continue;

            seen.add(dedupeKey);
            edges.push({
              from: mod.name,
              to: targetMod.name,
              kind: 'inject',
              isPublic:
                targetMod.publicComponents.has(targetComp) ||
                (targetComp.file !== null && targetMod.publicFiles.has(targetComp.file)),
              file: comp.file,
              line: dep.line ?? comp.line,
              detail: `module '${mod.name}' (${formatDependencyEdge(comp, dep.kind, dep.field, dep.targetName, targetComp.name)}) accesses module '${targetMod.name}'`,
              key: `module-inject:${mod.name}->${targetMod.name}:${comp.name}:${dep.field ?? ''}:${targetComp.name}`,
            });
          }
        }
      }
    }
  }

  return edges;
};

/**
 * Discovers folder-based modules matching `glob` and builds module-level rules,
 * instability metrics, and Mermaid export. A file belongs to its outermost matching folder.
 *
 * @param data - Loaded project data
 * @param glob - Directory glob relative to `root` (e.g. `'src/modules/*'`)
 * @param options - Public API globs and allowed dependency matrix
 * @returns Module analysis handle
 */
export const createModules = (data: ArchProjectData, glob: string, options: ArchModulesOptions = {}): ArchModules => {
  const publicApi = options.publicApi ?? ['index.ts'];
  const { modules, moduleByFile, moduleByComponent } = discoverModules(data, glob, publicApi);
  const edges = collectModuleEdges(data, modules, moduleByFile, moduleByComponent);
  const moduleNames = modules.map((m) => m.name);

  const buildModuleRule = (
    description: string,
    evaluateViolations: (ruleDesc: string) => readonly ArchViolation[],
  ): ArchRule =>
    createRule({
      root: data.root,
      baselineDir: data.baselineDir,
      description,
      allowEmptySelection: false,
      ignores: [],
      evaluate: (ruleDesc) => {
        if (modules.length === 0) {
          return { emptySelection: true, selectionDescription: `modules('${glob}')`, violations: [] };
        }

        return {
          emptySelection: false,
          selectionDescription: `modules('${glob}')`,
          violations: evaluateViolations(ruleDesc),
        };
      },
    });

  const beFreeOfCycles = (): ArchRule =>
    buildModuleRule(`modules matching '${glob}' should be free of cycles`, (ruleDesc) => {
      const neighborsByMod = new Map<string, Set<string>>();

      for (const name of moduleNames) {
        neighborsByMod.set(name, new Set());
      }

      for (const edge of edges) {
        neighborsByMod.get(edge.from)?.add(edge.to);
      }

      const cycles = findShortestCycles(
        moduleNames,
        (name) => [...(neighborsByMod.get(name) ?? [])],
        (name) => name,
      );

      return cycles.map((cycle) => {
        const first = cycle[0];
        const second = cycle[1];
        const sampleEdge = edges.find((e) => e.from === first && e.to === second);
        const cycleText = cycle.join(' → ');

        return {
          rule: ruleDesc,
          subject: first,
          message: `circular module dependency: ${cycleText}`,
          file: sampleEdge?.file ?? null,
          line: sampleEdge?.line ?? null,
          key: `module-cycle:${cycle.join('->')}`,
        };
      });
    });

  const onlyUsePublicApi = (): ArchRule =>
    buildModuleRule(`modules matching '${glob}' should only use each other's public API`, (ruleDesc) =>
      edges
        .filter((edge) => !edge.isPublic)
        .map((edge) => ({
          rule: ruleDesc,
          subject: edge.from,
          message: `${edge.detail} (not part of '${edge.to}' public API)`,
          file: edge.file,
          line: edge.line,
          key: `public-api:${edge.key}`,
        })),
    );

  const onlyUseAllowed = (): ArchRule =>
    buildModuleRule(`modules matching '${glob}' should only use allowed dependencies`, (ruleDesc) => {
      const allowMap = new Map(Object.entries(options.allow ?? {}));

      return edges
        .filter((edge) => !(allowMap.get(edge.from) ?? []).includes(edge.to))
        .map((edge) => ({
          rule: ruleDesc,
          subject: edge.from,
          message: `${edge.detail} (dependency '${edge.from}' → '${edge.to}' is not allowed)`,
          file: edge.file,
          line: edge.line,
          key: `allowed:${edge.key}`,
        }));
    });

  const beIndependent = (): ArchRule =>
    buildModuleRule(`modules matching '${glob}' should be independent`, (ruleDesc) =>
      edges.map((edge) => ({
        rule: ruleDesc,
        subject: edge.from,
        message: `${edge.detail} (modules must be independent)`,
        file: edge.file,
        line: edge.line,
        key: `independent:${edge.key}`,
      })),
    );

  const metrics = (): readonly ArchModuleMetrics[] => {
    const incoming = new Map<string, Set<string>>();
    const outgoing = new Map<string, Set<string>>();

    for (const name of moduleNames) {
      incoming.set(name, new Set());
      outgoing.set(name, new Set());
    }

    for (const edge of edges) {
      outgoing.get(edge.from)?.add(edge.to);
      incoming.get(edge.to)?.add(edge.from);
    }

    return moduleNames.map((name) => {
      const afferent = incoming.get(name)?.size ?? 0;
      const efferent = outgoing.get(name)?.size ?? 0;
      const total = afferent + efferent;

      return {
        name,
        afferent,
        efferent,
        instability: total === 0 ? 0 : efferent / total,
      };
    });
  };

  const toMermaid = (): string => {
    const lines: string[] = ['flowchart LR'];

    const idByName = allocateMermaidIds(moduleNames);

    for (const [name, id] of idByName) {
      lines.push(`  ${id}["${name}"]`);
    }

    const uniqueEdges = new Set<string>();

    for (const edge of edges) {
      uniqueEdges.add(`  ${idByName.get(edge.from)} --> ${idByName.get(edge.to)}`);
    }

    for (const line of [...uniqueEdges].sort(byText)) {
      lines.push(line);
    }

    return `${lines.join('\n')}\n`;
  };

  return {
    beFreeOfCycles,
    onlyUsePublicApi,
    onlyUseAllowed,
    beIndependent,
    rules: () =>
      options.allow ? [beFreeOfCycles(), onlyUsePublicApi(), onlyUseAllowed()] : [beFreeOfCycles(), onlyUsePublicApi()],
    metrics,
    toMermaid,
  };
};
