import type { ArchComponent, ArchDependencyKind } from './types';

const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Finds strongly connected components using Tarjan's algorithm and extracts
 * one shortest canonical cycle per cyclic SCC.
 *
 * @param nodes - Graph nodes
 * @param getNeighbors - Outgoing neighbor lookup
 * @param getKey - Deterministic string key for each node
 * @returns One shortest cycle `[A, ..., A]` for each cyclic SCC, sorted deterministically
 */
export const findShortestCycles = <T>(
  nodes: readonly T[],
  getNeighbors: (node: T) => readonly T[],
  getKey: (node: T) => string,
): T[][] => {
  const nodeSet = new Set<T>(nodes);
  const sortedNodes = [...nodes].sort((a, b) => byText(getKey(a), getKey(b)));

  let index = 0;
  const indices = new Map<T, number>();
  const lowlink = new Map<T, number>();
  const onStack = new Set<T>();
  const stack: T[] = [];
  const sccs: T[][] = [];

  const strongConnect = (v: T): void => {
    indices.set(v, index);
    lowlink.set(v, index);
    index += 1;
    stack.push(v);
    onStack.add(v);

    const neighbors = [...getNeighbors(v)].filter((w) => nodeSet.has(w)).sort((a, b) => byText(getKey(a), getKey(b)));

    for (const w of neighbors) {
      if (!indices.has(w)) {
        strongConnect(w);
        lowlink.set(v, Math.min(lowlink.get(v)!, lowlink.get(w)!));
      } else if (onStack.has(w)) {
        lowlink.set(v, Math.min(lowlink.get(v)!, indices.get(w)!));
      }
    }

    if (lowlink.get(v) === indices.get(v)) {
      const scc: T[] = [];

      while (stack.length > 0) {
        const w = stack.pop()!;

        onStack.delete(w);
        scc.push(w);

        if (w === v) {
          break;
        }
      }

      sccs.push(scc);
    }
  };

  for (const node of sortedNodes) {
    if (!indices.has(node)) {
      strongConnect(node);
    }
  }

  const cycles: T[][] = [];

  for (const scc of sccs) {
    const sccSet = new Set<T>(scc);
    const hasSelfEdge = scc.length === 1 && getNeighbors(scc[0]).includes(scc[0]);

    if (scc.length === 1 && !hasSelfEdge) {
      continue;
    }

    if (scc.length === 1 && hasSelfEdge) {
      cycles.push([scc[0], scc[0]]);
      continue;
    }

    const sortedScc = [...scc].sort((a, b) => byText(getKey(a), getKey(b)));
    let bestCycle: T[] | null = null;
    let bestSignature = '';

    for (const start of sortedScc) {
      const parent = new Map<T, T>();
      const visited = new Set<T>();
      const queue: T[] = [];

      const directNeighbors = [...getNeighbors(start)]
        .filter((n) => sccSet.has(n))
        .sort((a, b) => byText(getKey(a), getKey(b)));

      for (const n of directNeighbors) {
        if (n === start) {
          const candidate = [start, start];
          const sig = candidate.map(getKey).join('->');

          if (
            !bestCycle ||
            candidate.length < bestCycle.length ||
            (candidate.length === bestCycle.length && sig < bestSignature)
          ) {
            bestCycle = candidate;
            bestSignature = sig;
          }

          continue;
        }

        if (!visited.has(n)) {
          visited.add(n);
          parent.set(n, start);
          queue.push(n);
        }
      }

      let found: T[] | null = null;

      while (queue.length > 0 && !found) {
        const cur = queue.shift()!;
        const neighbors = [...getNeighbors(cur)]
          .filter((n) => sccSet.has(n))
          .sort((a, b) => byText(getKey(a), getKey(b)));

        for (const n of neighbors) {
          if (n === start) {
            const path: T[] = [start];
            let trace: T | undefined = cur;

            while (trace && trace !== start) {
              path.unshift(trace);
              trace = parent.get(trace);
            }

            path.unshift(start);
            found = path;
            break;
          }

          if (!visited.has(n)) {
            visited.add(n);
            parent.set(n, cur);
            queue.push(n);
          }
        }
      }

      if (found) {
        const body = found.slice(0, -1);
        let minIdx = 0;

        for (let k = 1; k < body.length; k += 1) {
          if (byText(getKey(body[k]), getKey(body[minIdx])) < 0) {
            minIdx = k;
          }
        }

        const rotated = [...body.slice(minIdx), ...body.slice(0, minIdx), body[minIdx]];
        const sig = rotated.map(getKey).join('->');

        if (
          !bestCycle ||
          rotated.length < bestCycle.length ||
          (rotated.length === bestCycle.length && sig < bestSignature)
        ) {
          bestCycle = rotated;
          bestSignature = sig;
        }
      }
    }

    if (bestCycle) {
      cycles.push(bestCycle);
    }
  }

  return cycles.sort((a, b) => byText(a.map(getKey).join('->'), b.map(getKey).join('->')));
};

/**
 * Finds the shortest path from `start` to every reachable target with a single BFS.
 *
 * @param start - Starting node
 * @param targets - Set of target nodes
 * @param getNeighbors - Outgoing neighbor lookup
 * @param getKey - Deterministic key for tie-breaking
 * @returns One path `[start, ..., target]` per reachable target, nearest first
 */
export const findShortestPaths = <T>(
  start: T,
  targets: ReadonlySet<T>,
  getNeighbors: (node: T) => readonly T[],
  getKey: (node: T) => string,
): T[][] => {
  const visited = new Set<T>([start]);
  const reached = new Set<T>();
  const paths: T[][] = [];
  const parent = new Map<T, T>();
  const queue: T[] = [start];

  while (queue.length > 0) {
    const cur = queue.shift()!;
    const neighbors = [...getNeighbors(cur)].sort((a, b) => byText(getKey(a), getKey(b)));

    for (const next of neighbors) {
      if (targets.has(next) && !reached.has(next)) {
        const path: T[] = [next];
        let trace: T | undefined = cur;

        while (trace !== undefined) {
          path.unshift(trace);
          trace = parent.get(trace);
        }

        reached.add(next);
        paths.push(path);
      }

      if (!visited.has(next)) {
        visited.add(next);
        parent.set(next, cur);
        queue.push(next);
      }
    }
  }

  return paths;
};

/**
 * Derives a graph-based remediation suggestion when `source` depends on a forbidden
 * `target`: looks for a service component that already depends on `target`.
 *
 * @param allComponents - All components in the project
 * @param source - Offending source component
 * @param target - Forbidden target component
 * @param forbiddenTargets - All targets considered forbidden by the rule
 * @returns Human-readable help hint, or `undefined` if no suitable intermediary exists
 */
export const suggestIntermediaryService = (
  allComponents: readonly ArchComponent[],
  source: ArchComponent,
  target: ArchComponent,
  forbiddenTargets: ReadonlySet<ArchComponent>,
): string | undefined => {
  const candidates = allComponents
    .filter(
      (comp) =>
        comp !== source &&
        comp !== target &&
        comp.tags.has('service') &&
        !comp.tags.has('repository') &&
        !forbiddenTargets.has(comp),
    )
    .sort((a, b) => byText(a.name, b.name));

  for (const candidate of candidates) {
    const matchingDep = candidate.dependencies.find((dep) => dep.targets.includes(target));

    if (matchingDep) {
      const verb = matchingDep.kind === 'inject' ? 'injects' : 'depends on';

      return `${candidate.name} already ${verb} ${target.name}; inject ${candidate.name} instead`;
    }
  }

  return undefined;
};

/**
 * Formats a single component dependency edge for rule violation messages.
 *
 * @param from - Declaring component
 * @param kind - Dependency kind
 * @param field - Field name or `null`
 * @param targetName - Target component name or strategy key
 * @param resolvedTarget - Resolved target component name
 * @returns Readable description of the dependency
 */
export const formatDependencyEdge = (
  from: ArchComponent,
  kind: ArchDependencyKind,
  field: string | null,
  targetName: string,
  resolvedTarget: string,
): string => {
  if (kind === 'inject') {
    return `${from.name} injects ${resolvedTarget}${field ? ` (field ${field})` : ''}`;
  }

  if (kind === 'strategy') {
    return `${from.name} injects strategy ${targetName} -> ${resolvedTarget}${field ? ` (field ${field})` : ''}`;
  }

  if (kind === 'middleware') {
    return `${from.name} uses middleware ${resolvedTarget}`;
  }

  return `${from.name} imports ${resolvedTarget}`;
};
