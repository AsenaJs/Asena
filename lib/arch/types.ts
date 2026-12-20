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
  /** 1-based line of the dependency in `from.file`, or `null` when unavailable or inherited from another file. */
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
  /** 1-based line of the handler in `controller.file`, or `null` when unavailable or inherited from another file. */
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
  /** 1-based line in `component.file`, or `null` when unavailable or inherited from another file. */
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

/** Anything a selection can hold. */
export type ArchSubject = ArchComponent | ArchRoute | ArchFile | ArchMethod;

/** One problem reported by a custom rule's check. */
export interface ArchFinding {
  /** Explanation of what is wrong. */
  message: string;
  /** Offending source file relative to `root`. Defaults to the subject's file. */
  file?: string;
  /** 1-based line number in `file`. Defaults to the subject's line unless `file` is given. */
  line?: number | null;
  /**
   * Identifies this problem within its subject in a frozen baseline. Defaults to `message`; set it
   * when the message contains text that changes, such as a count or a line number.
   */
  key?: string;
  /** Optional remediation hint. */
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
  /** Allows the rule's subject, `dependOn`/`beDeclaredIn` target, or layers to be empty without failing. */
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
  /** Asserts each component depends on at least one component in `target`. */
  dependOn(target: ComponentSelection, options?: DependOnOptions): ArchRule;
  /** Asserts each component only depends on project components in `target` (packages excluded). */
  onlyDependOn(target: ComponentSelection): ArchRule;
  /** Asserts no component outside `allowed` depends on any selected component. */
  onlyBeDependedOnBy(allowed: ComponentSelection): ArchRule;
  /** Asserts at least one other project component depends on each selected component. */
  beDependedOn(): ArchRule;
  /** Asserts each component's file imports a package matching `glob`. */
  importPackage(glob: string): ArchRule;
  /**
   * Asserts the selected components contain no dependency cycles. Components that reach each other
   * form one group, and only the shortest cycle of each group is reported.
   */
  beFreeOfCycles(): ArchRule;
  /** Asserts every `@Inject` dependency resolves to a component, `@Implements` key, or core service. */
  resolveInjections(): ArchRule;
  /** Asserts each selected component is exported from its declaring module. */
  beExported(): ArchRule;
  /**
   * Asserts every injected field is referenced in the class or its subclasses. Fields declared by a
   * package base class and components written in `.tsx`/`.jsx` files are not checked.
   */
  useEveryInjection(): ArchRule;
  /** Asserts each component's name matches `pattern`. */
  haveNameMatching(pattern: string | RegExp): ArchRule;
  /** Asserts each component resides in a file matching `glob`. */
  resideIn(glob: string): ArchRule;
  /** Asserts each component has the given IoC lifecycle `scope`. */
  haveScope(scope: 'singleton' | 'prototype'): ArchRule;
  /** Asserts each component extends `Base`. */
  extend(Base: Class): ArchRule;
  /** Asserts each component declares `@Implements(key)`. */
  implement(key: string): ArchRule;
  /** Asserts each component has at most `max` outgoing dependencies. */
  haveAtMostDependencies(max: number): ArchRule;
  /** Asserts each component satisfies a custom predicate. */
  satisfy(description: string, predicate: (component: ArchComponent) => boolean): ArchRule;
}

/** Negative assertions available on a {@link ComponentSelection}. */
export interface ComponentShouldNot {
  /** Asserts no selected component depends on any component in `target`. */
  dependOn(target: ComponentSelection, options?: DependOnOptions): ArchRule;
  /** Asserts no other project component depends on any selected component. */
  beDependedOn(): ArchRule;
  /** Asserts no selected component's file imports a package matching `glob`. */
  importPackage(glob: string): ArchRule;
  /** Asserts no selected component is exported from its declaring module. */
  beExported(): ArchRule;
  /** Asserts no selected component's name matches `pattern`. */
  haveNameMatching(pattern: string | RegExp): ArchRule;
  /** Asserts no selected component resides in a file matching `glob`. */
  resideIn(glob: string): ArchRule;
  /** Asserts no selected component uses the given IoC lifecycle `scope`. */
  haveScope(scope: 'singleton' | 'prototype'): ArchRule;
  /** Asserts no selected component extends `Base`. */
  extend(Base: Class): ArchRule;
  /** Asserts no selected component declares `@Implements(key)`. */
  implement(key: string): ArchRule;
  /** Asserts no selected component satisfies a custom predicate. */
  satisfy(description: string, predicate: (component: ArchComponent) => boolean): ArchRule;
}

/** Immutable lazy selection of {@link ArchComponent} items. */
export interface ComponentSelection extends BaseSelection<ArchComponent, ComponentSelection> {
  /** Filters components whose declaring file matches `glob`. */
  inFolder(glob: string): ComponentSelection;
  /** Filters components whose registered name matches `pattern`. */
  named(pattern: string | RegExp): ComponentSelection;
  /** Filters components carrying `tag`; throws if `tag` is unknown. */
  tagged(tag: string): ComponentSelection;
  /** Filters components extending `Base`. */
  extending(Base: Class): ComponentSelection;
  /** Filters components declaring `@Implements(key)`. */
  implementing(key: string): ComponentSelection;
  /** Filters components carrying metadata for `key`. */
  withMetadata(key: symbol | string): ComponentSelection;
  /** Begins a positive rule assertion on this selection. */
  should(): ComponentShould;
  /** Begins a negated rule assertion on this selection. */
  shouldNot(): ComponentShouldNot;
}

/** Positive assertions available on a {@link RouteSelection}. */
export interface RouteShould {
  /** Asserts each route includes the given middleware class or registered name. */
  haveMiddleware(middleware: Class | string): ArchRule;
  /** Asserts each route's effective guard mark has `access === 'protected'`. */
  beProtected(): ArchRule;
  /** Asserts each route carries any explicit access guard mark (`@Protected`, `@Roles`, or `@Public`). */
  declareAccess(): ArchRule;
  /** Asserts each route validates its request body via a validator or request contract. */
  validateBody(): ArchRule;
  /** Asserts no two selected routes collide on HTTP verb and normalized parameter path. */
  beUnique(): ArchRule;
  /** Asserts each route's path matches `pattern`. */
  havePathMatching(pattern: string | RegExp): ArchRule;
  /** Asserts each route satisfies a custom predicate. */
  satisfy(description: string, predicate: (route: ArchRoute) => boolean): ArchRule;
}

/** Negative assertions available on a {@link RouteSelection}. */
export interface RouteShouldNot {
  /** Asserts no selected route includes the given middleware class or registered name. */
  haveMiddleware(middleware: Class | string): ArchRule;
  /** Asserts no selected route has effective guard mark `protected`. */
  beProtected(): ArchRule;
  /** Asserts no selected route carries an explicit access guard mark. */
  declareAccess(): ArchRule;
  /** Asserts no selected route validates a request body. */
  validateBody(): ArchRule;
  /** Asserts no selected route's path matches `pattern`. */
  havePathMatching(pattern: string | RegExp): ArchRule;
  /** Asserts no selected route satisfies a custom predicate. */
  satisfy(description: string, predicate: (route: ArchRoute) => boolean): ArchRule;
}

/** Immutable lazy selection of {@link ArchRoute} items. */
export interface RouteSelection extends BaseSelection<ArchRoute, RouteSelection> {
  /** Filters routes matching any of the given HTTP verbs (case-insensitive). */
  method(...verbs: string[]): RouteSelection;
  /** Filters routes whose full path matches `glob`. */
  path(glob: string): RouteSelection;
  /** Filters routes declared on controllers in `components`. */
  of(components: ComponentSelection): RouteSelection;
  /** Begins a positive rule assertion on this selection. */
  should(): RouteShould;
  /** Begins a negated rule assertion on this selection. */
  shouldNot(): RouteShouldNot;
}

/** Positive assertions available on a {@link FileSelection}. */
export interface FileShould {
  /** Asserts each file depends on at least one file in `files` (via import or injection). */
  dependOn(files: FileSelection): ArchRule;
  /** Asserts each file only depends on project files in `files`. */
  onlyDependOn(files: FileSelection): ArchRule;
  /** Asserts each file imports a package matching `glob`. */
  importPackage(glob: string): ArchRule;
  /**
   * Asserts the selected files contain no dependency cycles. Files that reach each other form one
   * group, and only the shortest cycle of each group is reported.
   */
  beFreeOfCycles(): ArchRule;
  /** Asserts each file references the token sequence `name` outside comments and strings. */
  reference(name: string): ArchRule;
  /** Asserts each file constructs at least one project component with `new`. */
  constructComponents(): ArchRule;
  /** Asserts each file has at most `max` lines. */
  haveAtMostLines(max: number): ArchRule;
  /** Asserts each file satisfies a custom predicate. */
  satisfy(description: string, predicate: (file: ArchFile) => boolean): ArchRule;
}

/** Negative assertions available on a {@link FileSelection}. */
export interface FileShouldNot {
  /** Asserts no selected file depends on any file in `files` (via import or injection). */
  dependOn(files: FileSelection): ArchRule;
  /** Asserts no selected file imports a package matching `glob`. */
  importPackage(glob: string): ArchRule;
  /** Asserts no selected file references the token sequence `name` outside comments and strings. */
  reference(name: string): ArchRule;
  /** Asserts no selected file constructs any project component with `new`. */
  constructComponents(): ArchRule;
  /** Asserts no selected file satisfies a custom predicate. */
  satisfy(description: string, predicate: (file: ArchFile) => boolean): ArchRule;
}

/** Immutable lazy selection of {@link ArchFile} items. */
export interface FileSelection extends BaseSelection<ArchFile, FileSelection> {
  /** Filters files matching folder `glob`. */
  inFolder(glob: string): FileSelection;
  /** Filters files whose filename (or path when `pattern` contains `/`) matches `pattern`. */
  named(pattern: string | RegExp): FileSelection;
  /** Begins a positive rule assertion on this selection. */
  should(): FileShould;
  /** Begins a negated rule assertion on this selection. */
  shouldNot(): FileShouldNot;
}

/** Positive assertions available on a {@link MethodSelection}. */
export interface MethodShould {
  /** Asserts each method is declared on a component in `components`. */
  beDeclaredIn(components: ComponentSelection): ArchRule;
  /** Asserts each method's name matches `pattern`. */
  haveNameMatching(pattern: string | RegExp): ArchRule;
  /** Asserts each method satisfies a custom predicate. */
  satisfy(description: string, predicate: (method: ArchMethod) => boolean): ArchRule;
}

/** Negative assertions available on a {@link MethodSelection}. */
export interface MethodShouldNot {
  /** Asserts no selected method is declared on a component in `components`. */
  beDeclaredIn(components: ComponentSelection): ArchRule;
  /** Asserts no selected method's name matches `pattern`. */
  haveNameMatching(pattern: string | RegExp): ArchRule;
  /** Asserts no selected method satisfies a custom predicate. */
  satisfy(description: string, predicate: (method: ArchMethod) => boolean): ArchRule;
}

/** Immutable lazy selection of {@link ArchMethod} items. */
export interface MethodSelection extends BaseSelection<ArchMethod, MethodSelection> {
  /** Filters methods belonging to components in `components`. */
  of(components: ComponentSelection): MethodSelection;
  /** Filters methods whose name matches `pattern`. */
  named(pattern: string | RegExp): MethodSelection;
  /** Filters methods carrying metadata for `key` (in a record or `Map` keyed by method name along the prototype chain). */
  withMetadata(key: symbol | string): MethodSelection;
  /** Begins a positive rule assertion on this selection. */
  should(): MethodShould;
  /** Begins a negated rule assertion on this selection. */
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
  /** Folder name, or the folder path when several modules share that name. */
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
  /** Selects all discovered components. */
  components(): ComponentSelection;
  /** Selects components tagged `'controller'`. */
  controllers(): ComponentSelection;
  /** Selects components tagged `'service'`. */
  services(): ComponentSelection;
  /** Selects components tagged `'repository'`. */
  repositories(): ComponentSelection;
  /** Selects components tagged `'middleware'`. */
  middlewares(): ComponentSelection;
  /** Selects components tagged `'validator'`. */
  validators(): ComponentSelection;
  /** Selects components tagged `'websocket'`. */
  websockets(): ComponentSelection;
  /** Selects components tagged `'schedule'`. */
  schedules(): ComponentSelection;
  /** Selects components tagged `'event'`. */
  eventServices(): ComponentSelection;
  /** Selects components tagged `'message-controller'`. */
  messageControllers(): ComponentSelection;
  /** Selects components tagged `'frontend-controller'`. */
  frontendControllers(): ComponentSelection;
  /** Selects components tagged `'exception-handler'`. */
  exceptionHandlers(): ComponentSelection;
  /** Selects components tagged `'config'`. */
  configs(): ComponentSelection;
  /** Selects components tagged `'entrypoint'`. */
  entrypoints(): ComponentSelection;
  /** Selects all discovered HTTP routes. */
  routes(): RouteSelection;
  /** Selects all scanned source files (and the configured entry file, if present). */
  files(): FileSelection;
  /** Selects all prototype methods on discovered components. */
  methods(): MethodSelection;
  /**
   * Creates a rule from a custom check, for conditions the built-in assertions do not cover.
   * `check` runs once per subject of `selection` and returns nothing when the subject is fine.
   * The result supports `because`, `ignoring`, `allowEmpty` and `freeze` like any other rule.
   *
   * @example
   * ```typescript
   * const TRANSACTIONS = Symbol.for('asena:drizzle:transaction:methods');
   *
   * app.rule('transactions start in services', app.methods().withMetadata(TRANSACTIONS), (method) =>
   *   method.component.kind === 'service'
   *     ? null
   *     : { message: `${method.component.name}.${method.name} starts a transaction outside a service` },
   * );
   * ```
   */
  rule<T extends ArchSubject>(
    description: string,
    selection: BaseSelection<T, unknown>,
    check: (subject: T) => ArchFinding | readonly ArchFinding[] | null | undefined,
  ): ArchRule;
  /** Evaluates every rule and throws a single {@link ArchRuleError} aggregating all failures. */
  verify(rules: readonly ArchRule[]): void;
  /** Creates a rule enforcing directed access between named layers. */
  layered<L extends string>(options: LayeredOptions<L>): ArchRule;
  /** Creates a rule enforcing onion architecture ring boundaries. */
  onion(options: OnionOptions): ArchRule;
  /** Creates a rule enforcing directed edges declared in a Mermaid flowchart. */
  adhereToDiagram(mermaidText: string, layers: Record<string, LayerSelection>): ArchRule;
  /** Discovers folder-based modules matching `glob` and exposes module rules and metrics. */
  modules(glob: string, options?: ArchModulesOptions): ArchModules;
  /** Exports the component dependency graph as a Mermaid flowchart. */
  toMermaid(): string;
  /** Exports the component dependency graph as a Graphviz DOT digraph. */
  toDot(): string;
  /** Exports the component and route model as a deterministic JSON-serializable object. */
  toJSON(): ArchProjectJSON;
}
