import type { GuardMark } from '../auth/types';
import type { Class } from '../server/types';

/** Kebab-case component kind derived from `ComponentType`. */
export type ArchComponentKind =
  | 'component'
  | 'service'
  | 'controller'
  | 'frontend-controller'
  | 'schedule'
  | 'middleware'
  | 'websocket'
  | 'config'
  | 'event'
  | 'post-processor'
  | 'message-controller'
  | 'exception-handler';

/** Dependency mechanism connecting two components. */
export type ArchDependencyKind = 'inject' | 'strategy' | 'middleware' | 'import';

/** Selector used in `ArchProjectOptions.tags` to assign a custom tag to matching components. */
export interface TagSelector {
  /** Glob matched against the component's relative file path. */
  path?: string;
  /** Glob string or RegExp matched against the component's registered name or class name. */
  name?: string | RegExp;
  /** Base class the component must extend (or equal). */
  extends?: Class;
  /** Metadata symbol that must be present on the component or its prototype chain. */
  metadata?: symbol;
}

/** Options accepted by {@link loadArchProject}. */
export interface ArchProjectOptions {
  /** Project root directory. Defaults to `process.cwd()`. */
  root?: string;
  /** Directory to scan for source files. Defaults to `sourceFolder` from `asena-config.ts` in `root`. */
  sourceFolder?: string;
  /** Application entry file, read as text and never imported. Defaults to `rootFile` from `asena-config.ts` in `root`. */
  rootFile?: string;
  /** Globs relative to `root` excluded from scanning. Defaults to excluding `.test.*`, `.spec.*`, and `.d.ts` files. */
  exclude?: string[];
  /** Additional package components registered by the entry file. */
  include?: Class[];
  /** Explicit component list; when provided, no files are scanned. */
  components?: Class[];
  /** Custom tag definitions keyed by tag name. */
  tags?: Record<string, TagSelector>;
  /** Maximum milliseconds to wait for each file import. Defaults to `10000`. */
  importTimeout?: number;
  /** When `true`, allows components declared directly in `rootFile`. Defaults to `false`. */
  ignoreEntryComponents?: boolean;
  /** Directory relative to `root` storing frozen baseline files. Defaults to `'arch-baseline'`. */
  baselineDir?: string;
}

/** A directed dependency from one component to zero, one, or more project components. */
export interface ArchDependency {
  /** How the dependency is declared (`inject`, `strategy`, `middleware`, or `import`). */
  kind: ArchDependencyKind;
  /** Declaring component. */
  from: ArchComponent;
  /** Property name for `@Inject` / `@Strategy`, or `null` for middleware/import edges. */
  field: string | null;
  /** Registered name or `@Implements` interface key being targeted. */
  targetName: string;
  /** Resolved project components matching `targetName`; empty when unresolved, multiple for strategies. */
  targets: readonly ArchComponent[];
  /** 1-based source line of the dependency declaration, or `null` when unavailable. */
  line: number | null;
}

/** A discovered Asena IoC component in the architecture model. */
export interface ArchComponent {
  /** Registered IoC container name (`@Service('...')` or class name). */
  name: string;
  /** Runtime JavaScript class name. */
  className: string;
  /** Runtime class constructor. */
  Class: Class;
  /** Kebab-case component kind. */
  kind: ArchComponentKind;
  /** All tags assigned to this component (kind, stereotypes, `entrypoint`, `validator`, `repository`, custom tags). */
  tags: ReadonlySet<string>;
  /** Component lifecycle scope. */
  scope: 'singleton' | 'prototype';
  /** `@Implements` interface keys registered for this component. */
  interfaces: readonly string[];
  /** Source file path relative to `root`, or `null` for external/in-memory components. */
  file: string | null;
  /** 1-based declaration line in `file`, or `null` when unavailable. */
  line: number | null;
  /** Whether the component is exported from its declaring module. */
  exported: boolean;
  /** Whether the component came from `options.include` rather than project source files. */
  external: boolean;
  /** Outgoing DI, middleware, and source-import dependencies of this component. */
  dependencies: readonly ArchDependency[];
  /** Reads decorator metadata for `key`, returning the nearest value along the prototype chain. */
  metadata<T>(key: symbol | string): T | undefined;
}

/** An HTTP route declared on a controller component. */
export interface ArchRoute {
  /** Declaring controller component. */
  controller: ArchComponent;
  /** Controller method name handling the route. */
  handler: string;
  /** Uppercase HTTP verb (`GET`, `POST`, `ALL`, etc.). */
  httpMethod: string;
  /** Full normalized route path including the controller base path. */
  path: string;
  /** Ordered controller-level and route-level middleware names. */
  middlewares: readonly string[];
  /** Validator component name, or `null` when none is attached. */
  validator: string | null;
  /** Request contract class name, or `null` when none is attached. */
  contract: string | null;
  /** Whether the route validates a JSON or form request body. */
  hasBodySchema: boolean;
  /** Effective auth guard mark (`@Protected`, `@Public`, `@Roles`), or `undefined` when unmarked. */
  guard: GuardMark | undefined;
  /** 1-based source line of the handler method, or `null` when unavailable. */
  line: number | null;
}

/** A single import, re-export, dynamic import, or `require()` statement in a source file. */
export interface ArchImport {
  /** Raw import specifier written in source. */
  specifier: string;
  /** Whether the import is purely type-level. */
  typeOnly: boolean;
  /** Whether the import is a dynamic `import(...)` expression. */
  dynamic: boolean;
  /** 1-based source line of the statement. */
  line: number;
  /** Resolved project file path relative to `root`, or `null` when external/unresolved. */
  target: string | null;
  /** External package or builtin name (e.g. `'zod'`, `'@scope/pkg'`, `'node:fs'`), or `null` for project files. */
  package: string | null;
}

/** A scanned source file in the architecture model. */
export interface ArchFile {
  /** File path relative to `root` using forward slashes. */
  path: string;
  /** Total number of lines in the file. */
  lines: number;
  /** Parsed imports in source order. */
  imports: readonly ArchImport[];
  /** Components declared in this file. */
  components: readonly ArchComponent[];
}

/** A method on a component class. */
export interface ArchMethod {
  /** Owning component. */
  component: ArchComponent;
  /** Method name. */
  name: string;
  /** 1-based declaration line, or `null` when unavailable. */
  line: number | null;
  /** Reads method-level metadata stored in a record or `Map` keyed by method name along the prototype chain. */
  metadata<T>(key: symbol | string): T | undefined;
}

/** A single rule violation produced by `rule.check()`. */
export interface ArchViolation {
  /** Human-readable description of the violated rule. */
  rule: string;
  /** Identifier of the offending component, route, file, or method. */
  subject: string;
  /** Explanation of why the subject violated the rule. */
  message: string;
  /** Offending source file relative to `root`, or `null` when unavailable. */
  file: string | null;
  /** 1-based line number in `file`, or `null` when unavailable. */
  line: number | null;
  /** Line-independent stable key used for baseline freezing. */
  key: string;
  /** Optional graph-derived remediation hint. */
  help?: string;
}

/** An immutable, synchronous architecture rule. */
export interface ArchRule {
  /** Attaches a human-readable rationale displayed when the rule fails. */
  because(reason: string): ArchRule;
  /** Overrides the rule's display description. */
  as(description: string): ArchRule;
  /** Suppresses matching violations with an explanation; an unmatched entry fails the rule. */
  ignoring(subject: string | RegExp, reason: string): ArchRule;
  /** Allows the rule's subject selection to be empty without failing. */
  allowEmpty(): ArchRule;
  /** Freezes existing violations in `<root>/<baselineDir>/<id>.json`. */
  freeze(id: string): ArchRule;
  /** Evaluates the rule and returns all violations in a deterministic order. */
  check(): readonly ArchViolation[];
  /** Evaluates the rule and throws {@link ArchRuleError} if any violation is present. */
  verify(): void;
}

/** Options for component `dependOn` conditions. */
export interface DependOnOptions {
  /** Restrict checked dependencies to the given kind(s). */
  via?: ArchDependencyKind | readonly ArchDependencyKind[];
  /** When `true`, follows transitive dependency chains. */
  transitive?: boolean;
}

/** Shared combinators available on every selection type. */
export interface BaseSelection<T, Self> {
  /** Filters subjects with a custom predicate and description. */
  that(description: string, predicate: (item: T) => boolean): Self;
  /** Intersects this selection with another selection of the same kind. */
  and(other: Self): Self;
  /** Unions this selection with another selection of the same kind. */
  or(other: Self): Self;
  /** Subtracts subjects in `other` from this selection. */
  except(other: Self): Self;
  /** Materializes the matching subjects in deterministic order. */
  toArray(): readonly T[];
}

/** Positive assertions available on a {@link ComponentSelection}. */
export interface ComponentShould {
  dependOn(target: ComponentSelection, options?: DependOnOptions): ArchRule;
  onlyDependOn(target: ComponentSelection): ArchRule;
  onlyBeDependedOnBy(allowed: ComponentSelection): ArchRule;
  beDependedOn(): ArchRule;
  importPackage(glob: string): ArchRule;
  beFreeOfCycles(): ArchRule;
  resolveInjections(): ArchRule;
  beExported(): ArchRule;
  useEveryInjection(): ArchRule;
  haveNameMatching(pattern: string | RegExp): ArchRule;
  resideIn(glob: string): ArchRule;
  haveScope(scope: 'singleton' | 'prototype'): ArchRule;
  extend(Base: Class): ArchRule;
  implement(key: string): ArchRule;
  haveAtMostDependencies(max: number): ArchRule;
  satisfy(description: string, predicate: (component: ArchComponent) => boolean): ArchRule;
}

/** Negative assertions available on a {@link ComponentSelection}. */
export interface ComponentShouldNot {
  dependOn(target: ComponentSelection, options?: DependOnOptions): ArchRule;
  beDependedOn(): ArchRule;
  importPackage(glob: string): ArchRule;
  beExported(): ArchRule;
  haveNameMatching(pattern: string | RegExp): ArchRule;
  resideIn(glob: string): ArchRule;
  haveScope(scope: 'singleton' | 'prototype'): ArchRule;
  extend(Base: Class): ArchRule;
  implement(key: string): ArchRule;
  satisfy(description: string, predicate: (component: ArchComponent) => boolean): ArchRule;
}

/** Immutable lazy selection of {@link ArchComponent} items. */
export interface ComponentSelection extends BaseSelection<ArchComponent, ComponentSelection> {
  inFolder(glob: string): ComponentSelection;
  named(pattern: string | RegExp): ComponentSelection;
  tagged(tag: string): ComponentSelection;
  extending(Base: Class): ComponentSelection;
  implementing(key: string): ComponentSelection;
  withMetadata(key: symbol | string): ComponentSelection;
  should(): ComponentShould;
  shouldNot(): ComponentShouldNot;
}

/** Positive assertions available on a {@link RouteSelection}. */
export interface RouteShould {
  haveMiddleware(middleware: Class | string): ArchRule;
  beProtected(): ArchRule;
  declareAccess(): ArchRule;
  validateBody(): ArchRule;
  beUnique(): ArchRule;
  havePathMatching(pattern: string | RegExp): ArchRule;
  satisfy(description: string, predicate: (route: ArchRoute) => boolean): ArchRule;
}

/** Negative assertions available on a {@link RouteSelection}. */
export interface RouteShouldNot {
  haveMiddleware(middleware: Class | string): ArchRule;
  beProtected(): ArchRule;
  declareAccess(): ArchRule;
  validateBody(): ArchRule;
  havePathMatching(pattern: string | RegExp): ArchRule;
  satisfy(description: string, predicate: (route: ArchRoute) => boolean): ArchRule;
}

/** Immutable lazy selection of {@link ArchRoute} items. */
export interface RouteSelection extends BaseSelection<ArchRoute, RouteSelection> {
  method(...verbs: string[]): RouteSelection;
  path(glob: string): RouteSelection;
  of(components: ComponentSelection): RouteSelection;
  should(): RouteShould;
  shouldNot(): RouteShouldNot;
}

/** Positive assertions available on a {@link FileSelection}. */
export interface FileShould {
  dependOn(files: FileSelection): ArchRule;
  onlyDependOn(files: FileSelection): ArchRule;
  importPackage(glob: string): ArchRule;
  beFreeOfCycles(): ArchRule;
  reference(name: string): ArchRule;
  constructComponents(): ArchRule;
  haveAtMostLines(max: number): ArchRule;
  satisfy(description: string, predicate: (file: ArchFile) => boolean): ArchRule;
}

/** Negative assertions available on a {@link FileSelection}. */
export interface FileShouldNot {
  dependOn(files: FileSelection): ArchRule;
  importPackage(glob: string): ArchRule;
  reference(name: string): ArchRule;
  constructComponents(): ArchRule;
  satisfy(description: string, predicate: (file: ArchFile) => boolean): ArchRule;
}

/** Immutable lazy selection of {@link ArchFile} items. */
export interface FileSelection extends BaseSelection<ArchFile, FileSelection> {
  inFolder(glob: string): FileSelection;
  named(pattern: string | RegExp): FileSelection;
  should(): FileShould;
  shouldNot(): FileShouldNot;
}

/** Positive assertions available on a {@link MethodSelection}. */
export interface MethodShould {
  beDeclaredIn(components: ComponentSelection): ArchRule;
  haveNameMatching(pattern: string | RegExp): ArchRule;
  satisfy(description: string, predicate: (method: ArchMethod) => boolean): ArchRule;
}

/** Negative assertions available on a {@link MethodSelection}. */
export interface MethodShouldNot {
  beDeclaredIn(components: ComponentSelection): ArchRule;
  haveNameMatching(pattern: string | RegExp): ArchRule;
  satisfy(description: string, predicate: (method: ArchMethod) => boolean): ArchRule;
}

/** Immutable lazy selection of {@link ArchMethod} items. */
export interface MethodSelection extends BaseSelection<ArchMethod, MethodSelection> {
  of(components: ComponentSelection): MethodSelection;
  named(pattern: string | RegExp): MethodSelection;
  withMetadata(key: symbol | string): MethodSelection;
  should(): MethodShould;
  shouldNot(): MethodShouldNot;
}

/** A layer selection used by layered, onion, and diagram architecture checks. */
export type LayerSelection = ComponentSelection | FileSelection;

/** Options for {@link ArchProject.layered}. */
export interface LayeredOptions<L extends string = string> {
  /** Mapping of layer names to their component or file selections. */
  layers: Record<L, LayerSelection>;
  /** Allowed outgoing target layers for each layer. Access within a layer is always permitted. */
  access: Partial<Record<NoInfer<L>, readonly NoInfer<L>[]>>;
  /** When `true`, every project component (or file) must belong to one of the defined layers. */
  exhaustive?: boolean;
}

/** Options for {@link ArchProject.onion}. */
export interface OnionOptions {
  /** Core domain selection; may not depend on application or adapters. */
  domain: LayerSelection;
  /** Application layer selection; may only depend on domain. */
  application: LayerSelection;
  /** Named adapter selections; adapters may not depend on one another. */
  adapters: Record<string, LayerSelection>;
  /** When `true`, every project component (or file) must belong to one of the defined rings. */
  exhaustive?: boolean;
}

/** Options for {@link ArchProject.modules}. */
export interface ArchModulesOptions {
  /** Globs relative to each module directory marking its public API. Defaults to `['index.ts']`. */
  publicApi?: readonly string[];
  /** Explicit allowed dependencies from a module name to other module names. */
  allow?: Record<string, readonly string[]>;
}

/** Instability metrics for a single module. */
export interface ArchModuleMetrics {
  /** Module name derived from its folder. */
  name: string;
  /** Number of incoming module dependencies (Ca). */
  afferent: number;
  /** Number of outgoing module dependencies (Ce). */
  efferent: number;
  /** Robert C. Martin instability `Ce / (Ca + Ce)`, or `0` when isolated. */
  instability: number;
}

/** Module-level architecture checks and metrics derived from a folder glob. */
export interface ArchModules {
  /** Ensures modules form an acyclic dependency graph. */
  beFreeOfCycles(): ArchRule;
  /** Ensures cross-module imports and injections target only each module's public API. */
  onlyUsePublicApi(): ArchRule;
  /** Ensures cross-module dependencies adhere to the configured `allow` map. */
  onlyUseAllowed(): ArchRule;
  /** Ensures no module depends on any other module. */
  beIndependent(): ArchRule;
  /** Returns `beFreeOfCycles()`, `onlyUsePublicApi()`, and `onlyUseAllowed()` when `allow` is configured. */
  rules(): readonly ArchRule[];
  /** Computes afferent, efferent, and instability metrics for every discovered module. */
  metrics(): readonly ArchModuleMetrics[];
  /** Renders the module dependency graph as a Mermaid flowchart. */
  toMermaid(): string;
}

/** Serialized JSON representation of the component graph returned by {@link ArchProject.toJSON}. */
export interface ArchProjectJSON {
  components: {
    name: string;
    className: string;
    kind: ArchComponentKind;
    tags: string[];
    scope: 'singleton' | 'prototype';
    interfaces: string[];
    file: string | null;
    line: number | null;
    exported: boolean;
    external: boolean;
    dependencies: {
      kind: ArchDependencyKind;
      field: string | null;
      targetName: string;
      targets: string[];
      line: number | null;
    }[];
  }[];
  routes: {
    controller: string;
    handler: string;
    httpMethod: string;
    path: string;
    middlewares: string[];
    validator: string | null;
    contract: string | null;
    hasBodySchema: boolean;
    guard: GuardMark | undefined;
    line: number | null;
  }[];
}

/** Root architecture model loaded by {@link loadArchProject}. */
export interface ArchProject {
  components(): ComponentSelection;
  controllers(): ComponentSelection;
  services(): ComponentSelection;
  repositories(): ComponentSelection;
  middlewares(): ComponentSelection;
  validators(): ComponentSelection;
  websockets(): ComponentSelection;
  schedules(): ComponentSelection;
  eventServices(): ComponentSelection;
  messageControllers(): ComponentSelection;
  frontendControllers(): ComponentSelection;
  exceptionHandlers(): ComponentSelection;
  configs(): ComponentSelection;
  entrypoints(): ComponentSelection;
  routes(): RouteSelection;
  files(): FileSelection;
  methods(): MethodSelection;
  verify(rules: readonly ArchRule[]): void;
  layered<L extends string>(options: LayeredOptions<L>): ArchRule;
  onion(options: OnionOptions): ArchRule;
  adhereToDiagram(mermaidText: string, layers: Record<string, LayerSelection>): ArchRule;
  modules(glob: string, options?: ArchModulesOptions): ArchModules;
  toMermaid(): string;
  toDot(): string;
  toJSON(): ArchProjectJSON;
}
