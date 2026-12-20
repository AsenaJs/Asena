import type { ArchProjectData } from './internal';
import type { ArchProjectJSON } from './types';

const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const sanitizeMermaidId = (name: string): string => {
  const cleaned = name.replace(/[^A-Za-z0-9_]/g, '_');

  return /^[A-Za-z_]/.test(cleaned) ? cleaned : `n_${cleaned}`;
};

/**
 * Gives every name its own Mermaid node id, also when two names differ only in punctuation.
 *
 * @param names - Node names
 * @returns Node id of each name
 */
export const allocateMermaidIds = (names: readonly string[]): Map<string, string> => {
  const idByName = new Map<string, string>();
  const usedIds = new Set<string>();

  for (const name of names) {
    let id = sanitizeMermaidId(name);
    let suffix = 2;

    while (usedIds.has(id)) {
      id = `${sanitizeMermaidId(name)}_${suffix}`;
      suffix += 1;
    }

    usedIds.add(id);
    idByName.set(name, id);
  }

  return idByName;
};

const escapeMermaidLabel = (text: string): string => text.replace(/"/g, '&quot;');

const escapeDotString = (text: string): string => text.replace(/\\/g, '\\\\').replace(/"/g, '\\"');

/**
 * Renders the project's component graph as a Mermaid flowchart.
 *
 * @param data - Loaded project data
 * @returns Mermaid flowchart string
 */
export const exportProjectToMermaid = (data: ArchProjectData): string => {
  const lines: string[] = ['flowchart LR'];
  const idByName = allocateMermaidIds(data.components.map((comp) => comp.name));

  for (const comp of data.components) {
    lines.push(`  ${idByName.get(comp.name)}["${escapeMermaidLabel(comp.name)} (${comp.kind})"]`);
  }

  const edgeLines = new Set<string>();

  for (const comp of data.components) {
    const fromId = idByName.get(comp.name);

    if (!fromId) continue;

    for (const dep of comp.dependencies) {
      for (const target of dep.targets) {
        const toId = idByName.get(target.name);

        if (!toId) continue;

        edgeLines.add(`  ${fromId} -->|${dep.kind}| ${toId}`);
      }
    }
  }

  for (const edge of [...edgeLines].sort(byText)) {
    lines.push(edge);
  }

  return `${lines.join('\n')}\n`;
};

/**
 * Renders the project's component graph in Graphviz DOT format.
 *
 * @param data - Loaded project data
 * @returns Graphviz DOT digraph string
 */
export const exportProjectToDot = (data: ArchProjectData): string => {
  const lines: string[] = ['digraph architecture {'];

  for (const comp of data.components) {
    const name = escapeDotString(comp.name);

    lines.push(`  "${name}" [label="${name}\\n(${escapeDotString(comp.kind)})"];`);
  }

  const edgeLines = new Set<string>();

  for (const comp of data.components) {
    for (const dep of comp.dependencies) {
      for (const target of dep.targets) {
        edgeLines.add(
          `  "${escapeDotString(comp.name)}" -> "${escapeDotString(target.name)}" [label="${escapeDotString(dep.kind)}"];`,
        );
      }
    }
  }

  for (const edge of [...edgeLines].sort(byText)) {
    lines.push(edge);
  }

  lines.push('}');
  return `${lines.join('\n')}\n`;
};

/**
 * Serializes the project's component and route graph to a deterministic JSON-safe structure.
 *
 * @param data - Loaded project data
 * @returns Plain JSON-serializable object
 */
export const exportProjectToJSON = (data: ArchProjectData): ArchProjectJSON => ({
  components: data.components.map((comp) => ({
    name: comp.name,
    className: comp.className,
    kind: comp.kind,
    tags: [...comp.tags].sort(byText),
    scope: comp.scope,
    interfaces: [...comp.interfaces],
    file: comp.file,
    line: comp.line,
    exported: comp.exported,
    external: comp.external,
    dependencies: comp.dependencies.map((dep) => ({
      kind: dep.kind,
      field: dep.field,
      targetName: dep.targetName,
      targets: dep.targets.map((t) => t.name),
      line: dep.line,
    })),
  })),
  routes: data.routes.map((route) => ({
    controller: route.controller.name,
    handler: route.handler,
    httpMethod: route.httpMethod,
    path: route.path,
    middlewares: [...route.middlewares],
    validator: route.validator,
    contract: route.contract,
    hasBodySchema: route.hasBodySchema,
    guard: route.guard,
    line: route.line,
  })),
});
