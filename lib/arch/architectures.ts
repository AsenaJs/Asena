import { formatDependencyEdge, suggestIntermediaryService } from './graph';
import type { ArchProjectData } from './internal';
import { createRule } from './rule';
import { collectFileDependencies, SELECTION_KIND, type TaggedSelection } from './selections';
import type {
  ArchComponent,
  ArchFile,
  ArchRule,
  ArchViolation,
  ComponentSelection,
  FileSelection,
  LayeredOptions,
  LayerSelection,
  OnionOptions,
} from './types';

const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const getLayerSelectionKind = (layerName: string, selection: LayerSelection): 'component' | 'file' => {
  const kind = (selection as Partial<TaggedSelection>)[SELECTION_KIND];

  if (kind === 'component' || kind === 'file') {
    return kind;
  }

  throw new Error(`Layer '${layerName}' must be a ComponentSelection or FileSelection`);
};

/**
 * Builds an {@link ArchRule} enforcing directed access constraints between named layers.
 *
 * @param data - Loaded project data
 * @param options - Layer definitions, allowed access edges, and exhaustiveness flag
 * @returns Immutable architecture rule
 */
export const createLayeredRule = <L extends string>(
  data: ArchProjectData,
  options: LayeredOptions<L>,
  ruleDescription = 'layered architecture should be respected',
): ArchRule => {
  const layerNames = Object.keys(options.layers) as L[];

  if (layerNames.length === 0) {
    throw new Error('layered() requires at least one layer');
  }

  const layerNameSet = new Set<string>(layerNames);

  for (const [fromLayer, targets] of Object.entries(options.access)) {
    if (!layerNameSet.has(fromLayer)) {
      throw new Error(`layered() access references unknown layer '${fromLayer}'`);
    }

    for (const targetLayer of (targets as readonly string[] | undefined) ?? []) {
      if (!layerNameSet.has(targetLayer)) {
        throw new Error(`layered() access for '${fromLayer}' references unknown target layer '${targetLayer}'`);
      }
    }
  }

  let unifiedKind: 'component' | 'file' | null = null;

  for (const layerName of layerNames) {
    const kind = getLayerSelectionKind(layerName, options.layers[layerName]);

    if (unifiedKind === null) {
      unifiedKind = kind;
    } else if (unifiedKind !== kind) {
      throw new Error(
        `layered() cannot mix component selections and file selections (layer '${layerName}' is a ${kind} selection, expected ${unifiedKind})`,
      );
    }
  }

  const resolvedKind = unifiedKind!;

  if (resolvedKind === 'component') {
    const layerByComponent = new Map<ArchComponent, L>();
    const allLayeredComponents: ArchComponent[] = [];

    for (const layerName of layerNames) {
      const sel = options.layers[layerName] as ComponentSelection;

      for (const comp of sel.toArray()) {
        const existingLayer = layerByComponent.get(comp);

        if (existingLayer !== undefined) {
          throw new Error(`Component '${comp.name}' belongs to two layers: '${existingLayer}' and '${layerName}'`);
        }

        layerByComponent.set(comp, layerName);
        allLayeredComponents.push(comp);
      }
    }

    return createRule({
      root: data.root,
      baselineDir: data.baselineDir,
      description: ruleDescription,
      allowEmptySelection: false,
      ignores: [],
      evaluate: (desc) => {
        if (allLayeredComponents.length === 0) {
          return { emptySelection: true, selectionDescription: 'layered components', violations: [] };
        }

        const violations: ArchViolation[] = [];

        for (const [comp, fromLayer] of layerByComponent) {
          const allowedTargets = new Set<string>(options.access[fromLayer] ?? []);

          for (const dep of comp.dependencies) {
            for (const target of dep.targets) {
              const toLayer = layerByComponent.get(target);

              if (toLayer === undefined || toLayer === fromLayer || allowedTargets.has(toLayer)) {
                continue;
              }

              const forbiddenSet = new Set<ArchComponent>(
                [...layerByComponent.entries()].filter(([, l]) => l === toLayer).map(([c]) => c),
              );
              const help = suggestIntermediaryService(data.components, comp, target, forbiddenSet);

              violations.push({
                rule: desc,
                subject: comp.name,
                message: `layer '${fromLayer}' may not access layer '${toLayer}': ${formatDependencyEdge(comp, dep.kind, dep.field, dep.targetName, target.name)}`,
                file: comp.file,
                line: dep.line ?? comp.line,
                key: `layer:${fromLayer}->${toLayer}:${comp.name}:${dep.kind}:${dep.field ?? ''}:${target.name}`,
                ...(help ? { help } : {}),
              });
            }
          }
        }

        if (options.exhaustive) {
          for (const comp of data.components) {
            if (!layerByComponent.has(comp)) {
              violations.push({
                rule: desc,
                subject: comp.name,
                message: `${comp.name} does not belong to any layer`,
                file: comp.file,
                line: comp.line,
                key: `layer:unassigned:${comp.name}`,
              });
            }
          }
        }

        return { emptySelection: false, selectionDescription: 'layered components', violations };
      },
    });
  }

  const layerByFile = new Map<ArchFile, L>();
  const allLayeredFiles: ArchFile[] = [];

  for (const layerName of layerNames) {
    const sel = options.layers[layerName] as FileSelection;

    for (const file of sel.toArray()) {
      const existingLayer = layerByFile.get(file);

      if (existingLayer !== undefined) {
        throw new Error(`File '${file.path}' belongs to two layers: '${existingLayer}' and '${layerName}'`);
      }

      layerByFile.set(file, layerName);
      allLayeredFiles.push(file);
    }
  }

  return createRule({
    root: data.root,
    baselineDir: data.baselineDir,
    description: ruleDescription,
    allowEmptySelection: false,
    ignores: [],
    evaluate: (desc) => {
      if (allLayeredFiles.length === 0) {
        return { emptySelection: true, selectionDescription: 'layered files', violations: [] };
      }

      const violations: ArchViolation[] = [];

      for (const [file, fromLayer] of layerByFile) {
        const allowedTargets = new Set<string>(options.access[fromLayer] ?? []);

        for (const edge of collectFileDependencies(data, file, true)) {
          const toLayer = layerByFile.get(edge.target);

          if (toLayer === undefined || toLayer === fromLayer || allowedTargets.has(toLayer)) {
            continue;
          }

          violations.push({
            rule: desc,
            subject: file.path,
            message: `layer '${fromLayer}' may not access layer '${toLayer}': ${edge.detail}`,
            file: file.path,
            line: edge.line,
            key: `layer:${fromLayer}->${toLayer}:${file.path}:${edge.kind}:${edge.target.path}`,
          });
        }
      }

      if (options.exhaustive) {
        for (const file of data.files) {
          if (!layerByFile.has(file)) {
            violations.push({
              rule: desc,
              subject: file.path,
              message: `${file.path} does not belong to any layer`,
              file: file.path,
              line: 1,
              key: `layer:unassigned:${file.path}`,
            });
          }
        }
      }

      return { emptySelection: false, selectionDescription: 'layered files', violations };
    },
  });
};

/**
 * Builds an {@link ArchRule} enforcing onion architecture boundaries:
 * domain depends on nothing else, application only on domain, and adapters never on one another.
 *
 * @param data - Loaded project data
 * @param options - Onion rings configuration
 * @returns Immutable architecture rule
 */
export const createOnionRule = (data: ArchProjectData, options: OnionOptions): ArchRule => {
  const layers: Record<string, LayerSelection> = {
    domain: options.domain,
    application: options.application,
  };

  const access: Record<string, string[]> = {
    domain: [],
    application: ['domain'],
  };

  for (const [adapterName, selection] of Object.entries(options.adapters)) {
    if (adapterName === 'domain' || adapterName === 'application') {
      throw new Error(`onion() adapter name '${adapterName}' collides with a reserved ring name`);
    }

    layers[adapterName] = selection;
    access[adapterName] = ['application', 'domain'];
  }

  return createLayeredRule(
    data,
    {
      layers,
      access,
      exhaustive: options.exhaustive,
    },
    'onion architecture should be respected',
  );
};

const NODE_TOKEN_REGEX =
  /^([A-Za-z_][A-Za-z0-9_-]*)(?:\[\([^\]]*\)\]|\[[^\]]*\]|\(\[[^\]]*\]\)|\(\([^)]*\)\)|\([^)]*\)|\{\{[^}]*\}\}|\{[^}]*\})?/;

const ARROW_TOKEN_REGEX =
  /^(?:-->\|[^|]*\||-->|--\s+[^-\n]+?\s+-->|-\.->\|[^|]*\||-\.->|-\.\s+[^.\n]+?\s+\.->|==>\|[^|]*\||==>|==\s+[^=\n]+?\s+==>)/;

const HEADER_REGEX = /^(?:graph|flowchart)(?:\s+(?:TB|TD|BT|RL|LR))?\s*;?$/;

const parseMermaidDiagram = (mermaidText: string): { nodes: Set<string>; edges: Map<string, Set<string>> } => {
  const rawLines = mermaidText.split(/\r\n|\n|\r/);
  let sawHeader = false;
  const nodes = new Set<string>();
  const edges = new Map<string, Set<string>>();

  for (let idx = 0; idx < rawLines.length; idx += 1) {
    const lineNo = idx + 1;
    const trimmed = rawLines[idx].trim();

    if (trimmed === '' || trimmed.startsWith('%%')) {
      continue;
    }

    if (!sawHeader) {
      if (!HEADER_REGEX.test(trimmed)) {
        throw new Error(
          `Cannot parse Mermaid diagram line ${lineNo}: expected 'graph' or 'flowchart' header, got '${trimmed}'`,
        );
      }

      sawHeader = true;
      continue;
    }

    const body = trimmed.endsWith(';') ? trimmed.slice(0, -1).trim() : trimmed;
    let cursor = body;

    const firstNode = NODE_TOKEN_REGEX.exec(cursor);

    if (!firstNode) {
      throw new Error(`Cannot parse Mermaid diagram line ${lineNo}: '${trimmed}'`);
    }

    let prevId = firstNode[1];

    nodes.add(prevId);
    cursor = cursor.slice(firstNode[0].length).trimStart();

    while (cursor.length > 0) {
      const arrow = ARROW_TOKEN_REGEX.exec(cursor);

      if (!arrow) {
        throw new Error(`Cannot parse Mermaid diagram line ${lineNo}: '${trimmed}'`);
      }

      cursor = cursor.slice(arrow[0].length).trimStart();

      const nextNode = NODE_TOKEN_REGEX.exec(cursor);

      if (!nextNode) {
        throw new Error(`Cannot parse Mermaid diagram line ${lineNo}: '${trimmed}'`);
      }

      const nextId = nextNode[1];

      nodes.add(nextId);

      const targets = edges.get(prevId) ?? new Set<string>();

      targets.add(nextId);
      edges.set(prevId, targets);

      prevId = nextId;
      cursor = cursor.slice(nextNode[0].length).trimStart();
    }
  }

  if (!sawHeader) {
    throw new Error('Cannot parse Mermaid diagram: empty diagram without graph/flowchart header');
  }

  return { nodes, edges };
};

/**
 * Parses a Mermaid `graph`/`flowchart` diagram and enforces its directed edges against
 * the supplied layer selections.
 *
 * @param data - Loaded project data
 * @param mermaidText - Mermaid flowchart source text
 * @param layers - Map from Mermaid node ids to component or file selections
 * @returns Immutable architecture rule
 */
export const createDiagramRule = (
  data: ArchProjectData,
  mermaidText: string,
  layers: Record<string, LayerSelection>,
): ArchRule => {
  const { nodes, edges } = parseMermaidDiagram(mermaidText);

  for (const nodeId of [...nodes].sort(byText)) {
    if (!(nodeId in layers)) {
      throw new Error(`Mermaid diagram references node '${nodeId}' which is missing from the layers map`);
    }
  }

  const access: Record<string, string[]> = {};

  for (const layerName of Object.keys(layers)) {
    access[layerName] = [...(edges.get(layerName) ?? [])].sort(byText);
  }

  return createLayeredRule(data, { layers, access }, 'architecture should adhere to diagram');
};
