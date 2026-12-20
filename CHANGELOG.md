# @asenajs/asena

## 0.13.2

### Patch Changes

- fb5205d: Add the `@asenajs/asena/arch` architecture testing subpath for asserting IoC dependency, route, file, method, layered/onion/diagram, module, and baseline rules in `bun test`. `app.rule()` turns a custom check into a rule, so applications and packages can ship their own.

## 0.13.1

### Patch Changes

- 6459120: Fix dependency resolution and component decorator defects:
  
  - Concurrent `resolve()` calls for the same or overlapping components no longer fail with a false `Circular dependency detected` error.
  - A boot-time circular dependency error now lists the full loop (for example `A -> B -> A`) instead of naming only one component.
  - A `@Middleware` class without `handle()` (or a `validator: true` class without a validator method) now throws a descriptive error at definition time instead of exiting the process with code 0, so broken apps and test files fail CI.
  - A `resolveAll()` called from a prototype's start hook or post-processor that would rebuild its own caller now throws `CircularDependencyError` instead of recursing until memory runs out. A `resolveAll()` inside a hook may therefore throw where it used to hang.
- 6a215e1: Compile the package under `strict` and fix what that surfaced:
  
  - A class-based `@Inject(Class)` is looked up by the dependency's registered name at boot as well as at resolve time, so a dependency listed after its dependent boots. `discoverInjectedFields()`, `discoverInjectedFieldsFromClass()`, `createWebTest()` and the devtools dependency graph report the same name.
  - `@OnStart`, `@PostConstruct` and `@OnStop` accept symbol-keyed methods and run them like string-named ones. A symbol-keyed `@OnStop` used to abort `server.stop()` with a `TypeError`.
  - `@Inject(Class)` and `@Strategy(Class)` of a class that is not a registered component fall back to the class name, as the container already does when it reads component names.
  - `AsenaWebSocketService.to()` throws `WebSocket server is not attached` when no server is attached, and a static serve class that is not a component throws `Static Serve service <name> not found.` instead of resolving an undefined key.
  
  Public type changes:
  
  - `Container.getStartHooks()` and `Container.getStopHooks()` return `(string | symbol)[]` (was `string[]`).
  - `Container.resolveAll()` is inferred as returning `null` in addition to the array; strict callers must handle it.
  - `DEFAULT_PARAMS` is typed with `middlewares`, `summary` and `description` required; `generateHandlerParams()` returns `Omit<ApiParams, 'method'>`, and fields passed as `undefined` now fall back to their defaults.
  - `defineComponent(params?)`, `IocEngine.setConfig(config?: IocConfig | null)` and `readJson(path: string)` (was `any`).
  - `prepare()` of `PrepareConfigService`, `PrepareStaticServeConfigService`, `PrepareValidatorService` and `PrepareWebsocketService` may resolve to `undefined`; `PrepareStaticServeConfigService.prepare()` accepts `undefined`.
  - Type declarations now state what the runtime already returns: `staticServe` and `validator` on route params are optional, `BaseStaticServeParams` fields are optional, `InjectableComponent.interface` may be `undefined`, `AsenaSocket.binaryType` may be `undefined`, and `AsenaWebSocketService.server` may be `null` before it is attached.

## 0.13.0

### Minor Changes

- 23ed997: Core works with `asena console`, the development console of `@asenajs/asena-cli`, which runs the app as a child process and talks to an agent inside it over IPC.

  - **Applications:** nothing to import or configure. In a process `asena console` started, the agent attaches once the server is ready. It reports the app's components and their dependencies, routes, pages, websockets, schedules, event and message handlers, exception handlers and `@Config`, sends memory, CPU, event-loop lag and readiness every second, and runs a schedule, emits an event or sends a message through the app's own dispatch path on request. It records every `@On`, `@MessagePattern` / `@EventPattern` and `@Schedule` dispatch, and every HTTP request when the adapter supports it, with the steps that handled it (middlewares, validator, controller, `@Catch`, `@Config.onError`, `@NotFound`) and what the app wrote through `console.*` and `process.stdout` / `process.stderr` while it was in scope, capped at 100 entries or 16 KiB. In a process with an IPC channel, loading `@asenajs/asena/devtools` wraps those output functions once and keeps them wrapped for the life of the process; outside a record the wrappers only pass the call on, and every write still reaches its stream. A console method the app replaced before that load is left as it is, and a line printed through it is in the record only if the replacement writes to `process.stdout` / `process.stderr`: wrapping the replacement would record the arguments before the app's own redaction, and Bun's console does not write through those streams. A console method the app replaces after that load is recorded as the replacement prints it.
  - **Several servers in one process:** each `AsenaServer` attaches under its own server id, unique in the process and fixed for the server's life. Its snapshot, its records and the results of its commands carry that id; a record is reported once, for the server whose handler, job or adapter produced it. The process numbers are sent once a second with the readiness and transports of every attached server by id. The console can address a command to one server by id, and a command without an id runs on the server that attached last. When a server stops while the process lives on, the console is told and the other servers keep reporting and answering.
  - **Without the console, nothing changes.** Core starts the agent only when the console's hook, `globalThis[Symbol.for('asena.devtools')]`, is a function and the process has an IPC channel (`process.send`). Otherwise no agent runs, no request is recorded and no handler or output function is wrapped. Under `NODE_ENV=production` core does not start the agent or record anything, even in a process `asena console` started, and logs a warning saying so.
  - **`@asenajs/asena/devtools`:** the new entry point the console loads. It exports `attachDevtoolsAgent`, the hook key `DEVTOOLS_HOOK`, `buildDevtoolsSnapshot` and the typed IPC protocol between the agent and the console.
  - **Adapter authors:** `AsenaAdapter` (from `@asenajs/asena/adapter`) gains an optional `attachDevtools?(bus)`. In a console process core calls it once with the devtools bus as that server sees it - a record opened through it is reported as that server's - right after the adapter is resolved and before any `use()`, `registerRoute()`, `onError()`, `onNotFound()`, `registerWebsocketRoute()` or `start()` call. The adapter opens a record for each HTTP request, runs the request inside it and closes it with the response status; core adds its own steps to that record, and the adapter adds only the steps that run outside them, such as its own 404 or error response. The bus is not exported: an adapter declares the members it uses (`enabled`, `open`, `run`, `step`, `close`) as a local interface. Adapters without the method work unchanged, and an adapter whose method is never called keeps its request path as it is.
  - **`RouteParams.validatorName`:** a new optional field with the component name of the route's `@Middleware({ validator: true })` validator, set on every route that has one, so an adapter can name the validator step.

- 865fc5d: `@ExceptionHandler` classes handle errors in one place across HTTP, in-process events and microservices. An `@ExceptionHandler` (from `@asenajs/asena/decorators`) is an ordinary IoC component; its `@Catch(...types)` methods receive the thrown value and an `ExceptionContext` whose `scope` is `'http'`, `'event'` (`@On`) or `'microservice'` (`@MessagePattern` / `@EventPattern`, with `kind: 'message' | 'event'`). The new `@asenajs/asena/exception` entry point exports `@Catch`, `@NotFound` and the context types (`ExceptionContext`, `HttpExceptionContext`, `EventExceptionContext`, `MicroserviceExceptionContext`, `ExceptionScope`, `ExceptionType`) - nothing else.

  - **Resolution:** most specific wins - the thrown value's prototype chain is walked upward, the same test as `instanceof` (so `util.inherits`-style errors match too), and `@Catch(ValidationError)` beats `@Catch(HttpException)` beats `@Catch(Error)`. A branded `HttpException` from another copy of the package still matches `@Catch(HttpException)`. Several `@ExceptionHandler` classes may exist, but an exception type may be caught in one place only, and there is one `@Catch()` catch-all per application; both are checked at boot.
  - **`@Catch()` is not `@Catch(Error)`:** the catch-all also receives non-`Error` throws (`throw 'boom'`). `ValidationError`, `HttpException` and the auth 401s reach `@Catch(Error)`, or the catch-all when there is none, unless a `@Catch(HttpException)` is declared - an info line at boot names the handler that will receive them.
  - **The chain:** returning `undefined` declines. On HTTP a `@Catch` answers with a `Response`; a non-`Response` value is logged as an error and treated as a decline; a `@Catch` that throws is logged and declines. After every `@Catch` declines, `@Config.onError` answers, then the adapter default. When a `@Catch` answers, the framework logs the original error at debug level only - log it in the handler if it matters.
  - **`@NotFound()`** answers a request that matched no route - a routing 404 never reaches `@Catch`. One per application; when it declines, `@Config.onNotFound` answers, then the adapter's 404.
  - **`@MessagePattern`:** a value other than `undefined` - `null` included - becomes the reply; `undefined` rethrows the original error to the transport. An error the `@Catch` throws replaces the original failure, so the caller can be sent a sanitized error. A returned `Response` is an HTTP answer: it is declined with a warning naming the `@Catch` and `@MessagePattern` methods, so the caller sees the original failure.
  - **`@EventPattern` and `@On` are observe-only:** a matching `@Catch` runs, but the original failure continues unchanged - rethrown to the transport (retry / DLQ policy applies) for `@EventPattern`, the `[EventDispatchService]` error line for `@On`. A returned value has no effect and logs a warning naming the `@Catch` method. An `@EventPattern` failure waits for the `@Catch` for 5 s at most before it goes to the transport.
  - **No feedback loops:** a failure raised by work a running `@Catch` started (an event it emitted, an in-process message it published) does not reach `@Catch` again; the framework default handles it, with a warning. The guard follows the async call chain, not a message through a real broker.
  - **`ErrorHandler` / `NotFoundHandler`** now type the decline: they return `Response | undefined` (or a promise of it).
  - **Ready-made status exceptions** in `@asenajs/asena/adapter`, one `HttpException` subclass per common status (`BadRequestException`, `UnauthorizedException`, `ForbiddenException`, `NotFoundException`, `ConflictException`, `UnprocessableEntityException`, `InternalServerErrorException`, `ServiceUnavailableException` and more), each catchable by type and defaulting its body to the reason phrase.

  `@Config.onError` and `@Config.onNotFound` are deprecated and will be removed in 1.0. They keep working as the last link of the chain and log a deprecation warning at boot.

- 005350d: `AsenaSocket.binaryType` reaches the underlying Bun socket, so setting it changes the type of the binary messages the socket receives. This is a behaviour change for an application that already set it: the setter used to have no effect, so its handlers received the default `Buffer`; they now receive the type it asked for (`ArrayBuffer`, `Uint8Array`, ...).

  `AsenaWebSocketService.onMessage` types its message as `string | Buffer | ArrayBuffer | Uint8Array | Blob`, so a handler for a socket with another `binaryType` needs no cast. An override that declares `(ws, message: Buffer | string)` still compiles.

### Patch Changes

- 7afb562: Under `bun --hot` and `bun --watch`, a shutdown signal ends the process once every `stop()` running in it has settled - an explicit `stop()` on another server included, with the exit code described below. Another listener of the same signal, such as a telemetry exporter's own hook, can finish first: the exit waits until the event loop empties, at most `shutdown.timeout` (default 5000 ms). Bun's file watcher would otherwise hold the process open after the stop. Without those flags a signal still leaves the process to the event loop, and an explicit `stop()` never exits.

  A shutdown started by a signal that fails ends the process with exit code 1, with or without those flags. It fails when `stop()` rejects - an adapter or transport that will not close - or when an `@OnStop` hook throws, rejects or runs out of `shutdown.timeout`; each failure is logged, and the remaining hooks and teardown steps still run. A supervisor or CI step that treats a non-zero exit as an error sees such a shutdown as one. A clean shutdown exits 0. In both cases a non-zero `process.exitCode` the application already set is kept, with or without the flags; without them the process still exits on its own. An explicit `server.stop()` does not set the exit code.

  A second shutdown signal while a signal-triggered stop is draining ends the process at once with `128 + signal number` (130 for SIGINT, 143 for SIGTERM), also when another listener of that signal would take the runtime's default action away, and under `bun --watch` too.

## 0.12.4

### Patch Changes

- e22f210: `AsenaWebsocketAdapter` now declares `shutdown(timeoutMs?: number): Promise<void>`, the hook an adapter's `stop()` calls to close every open WebSocket connection within `timeoutMs`. The base implementation closes nothing and logs a warning naming the adapter class, so a WebSocket adapter that does not override it keeps compiling and running; adapters that accept connections should override it. The first-party ergenecore and hono adapters already do.

## 0.12.3

### Patch Changes

- 5648a61: A failed `@OnStart` hook's boot log line now includes the cause, e.g. `@OnStart hook 'Db.open()' failed: connection refused`. `@OnStop` failure lines print the cause chain too (and no longer print `undefined` for a non-Error throw), and shutdown-step and unhandled-error lines append `Caused by: ...` after the stack. The thrown errors are unchanged.

## 0.12.2

### Patch Changes

- 77bc5eb: An `@Implements` singleton is constructed once. Its interface key now reaches the same instance as its name, so `@OnStart` / `@OnStop` run once, `@Inject` and `@Strategy` share one object, and component scans (`@On` handlers, exception handlers, the headless warning) find the component once.

  A test double passed through `overrides` under a component's name now also answers its `@Implements` interface key, so `@Strategy('IMailer')` sees the double instead of an empty slot. Overriding the interface key itself still replaces the whole slot.

  A field injected by an interface key - `@Inject('IPaymentGateway')` - now orders its implementations before the dependent, whatever the order of the component list.

## 0.12.1

### Patch Changes

- b7a87f2: Align `AsenaSocket` with `@types/bun` 1.4.4: `binaryType` accepts `'blob'`, and `cork()` passes the socket's real `ServerWebSocket<WebSocketData<T>>` to its callback with an independent return type.

## 0.12.0

### Minor Changes

- 3838857: New `@asenajs/asena/auth` export: the shared auth contract every auth implementation
  can depend on without depending on each other. It ships the provider interface
  (`AsenaAuthProvider`, `RolesResolver`), the session shapes (`AuthUser`, `AuthSession`),
  the wire constants (`AUTH_PROVIDER_KEY`, `AUTH_SESSION_CONTEXT_KEY`), the marker
  decorators `@Protected` / `@Public` / `@Roles`, the guard-mark readers
  (`collectGuardMetadata`, `effectiveGuardMark`) and the context helpers
  `getAuthSession` / `requireAuthSession` (which throws an `HttpException` 401 on
  `undefined` and `null` alike). Core itself never calls any of it.

  Guard marks are override semantics, deliberately unlike `@Transaction`'s accumulation:
  a subclass mark replaces the inherited one (a subclass `@Public` cancels a base
  `@Protected`), and a method mark never inherits `roles` from the class mark - it does
  inherit `provider`, so `@Roles('admin')` under `@Protected({ provider: 'jwt' })` still
  asks `jwt`. When two guard decorators stack on one target the one applied last wins
  entirely - with legacy decorators that is the one written above the other. The
  `AsenaVariables` context interface gains an optional `authSession` member
  (`undefined` = not resolved, `null` = anonymous), which is additive: code that
  never touches the key is unaffected.

- ca6b286: Controller-level middlewares are attached to each of the controller's own routes instead of being registered as a `/prefix/*` pattern. A controller mounted at `/`, `''` or a path with a trailing slash (`/admin/`) now runs its middlewares on every route (they never ran before), and a controller at `/api` no longer runs its middlewares for an unrelated controller at `/api/open`. Controller middlewares run only for routes the controller declares: not for unmatched paths under its prefix (404s) and not for `OPTIONS` preflight of routes without an `OPTIONS` handler — put `CorsMiddleware` in `globalMiddlewares()`. Pipeline per route: global → controller → route → validator → handler (validator-before-route-middleware on hono-adapter < 5.0.0).
- 15e6596: Duplicate-route detection compares canonical paths, so a pair that differs only in a trailing slash is caught at boot instead of registering twice with one handler silently shadowing the other. `@Controller('/api')` with `@Get('/users')` and `@Controller('/api/users')` with `@Get('/')` both resolve to `GET /api/users` and fail the boot naming both controllers and both handlers; the `@All` conflict scan uses the same canonical path. The path handed to the adapter is unchanged.

  This is a boot-time behavior change: an application that declares the same method on both `/x` and `/x/` booted before - with one handler silently answering both spellings on either adapter - and now fails to start until one of the two routes is removed.

- 1f25a23: Add shared Standard Schema v1 route context contracts, metadata resolution, and per-route legacy validator cache configuration. Legacy schema factories now run once at startup by default; use `validatorCache: false` for request-time factories.

### Patch Changes

- aa8e1d9: `@Controller({ middlewares: [...] })` written without a `path` threw a raw `TypeError: Cannot read properties of undefined (reading 'replace')` at decoration time, `@FrontendController({})` threw the same `TypeError`, and `@WebSocket` without a path printed a message and called `process.exit()`. All three throw the same error naming the decorator, the class and the fix: `@Controller on <Class>: "path" is required - use path: '/' for root-level routes` (with `@FrontendController` / `@WebSocket` in place of `@Controller`). The class is left unregistered. `@Controller()` and `@Controller('')` are unchanged and still mount at `/`; `@WebSocket('')` is still rejected.

## 0.11.0

### Minor Changes

- 153e5b2: Three context-contract changes, each spelled out so adapter authors can implement against them:

  1. `AsenaContext.getQuery` now returns `Promise<string | undefined>`: `undefined` when the parameter is absent (never `''`); a parameter that is present but empty (`?name=`) is `''`. Adapters whose `getQuery` returned `''` for an absent key must return `undefined` instead.
  2. `setResponseHeader` is documented to _replace_ any existing value for that header, and a new optional `appendResponseHeader(key, value)` member _appends_, keeping existing values - the semantics multi-valued headers such as `Vary` and `Link` need. Cookies still go through `setCookie`, not through either method. Both members are optional, so existing adapters keep compiling; adapters that want append semantics implement `appendResponseHeader`.
  3. `SSEMessage.data` is now optional and a new optional `comment` field emits `: <line>` lines (one per newline-separated line) that are invisible to `EventSource` clients - for keep-alive pings that must not look like an event. At least one of `data` / `comment` must be set; adapters throw when both are missing. Code that passed `data` as a required field keeps working unchanged.

- 8e636f5: Adds an `imports` option to `AsenaServerFactory.create` (and `createTestApp`) for registering ready-made components handed in by packages, and teaches the factory to consume the build-time component list published by `asena build`.

  `imports` accepts classes (or one-level-nested arrays of them) and registers them **in addition to** whatever the other sources found — the filesystem scan, an explicit `components` list, or the build list — never as a replacement. Every entry must carry its own component decorator (`@Service`, `@Controller`, `@Middleware`, ...); an undecorated entry now throws `imports entry <Name> carries no component decorator ...` instead of being silently dropped. A name collision between an import and a scanned class still fails with the existing `Duplicate component name detected` error.

  The primary component source keeps its precedence: explicit non-empty `components` first, then the list `asena build` publishes on `globalThis[Symbol.for('asena.buildComponents')]` before the entry module evaluates (also readable via the new `getBuildComponents()` export), then the `sourceFolder` scan. Imports alone — no `components`, no build list, no config — are a valid component source and are registered instead of throwing `No components or configuration found`.

  An entry that extends a component but carries no decorator of its own is rejected with a message naming the decorated ancestor — `imports entry <Sub> extends the component <Base> but carries no decorator of its own - component identity is not inherited ...` — because whoever can see `@Service` on the base class reads the generic message as a contradiction.

- 24cab82: `createTestApp` now expands the `components` list with every class reachable through `@Inject(Class)`, so a test only names its roots (typically the controllers) instead of the whole injection closure. Discovered classes are registered for real; a name in `overrides` stops the walk, and core services (`ulak(...)`, the logger, ...) are skipped as before.

  Two failure modes changed shape, both before anything boots:

  - A dependency injected by name that is neither listed nor overridden fails with `createTestApp: missing dependencies:` followed by one `<Owner>.<field> ...` line per problem, instead of the container's bare `<key> is not registered` (or, under `createWebTest`, the adapter's 500 on the first request). If you were matching the old message text, update the matcher.
  - `@Inject(SomeClass)` where `SomeClass` carries no component decorator is reported as `<Owner>.<field> injects <SomeClass>, which is not a decorated component`, instead of the old `undefined is not registered`.

  `Container`'s missing-registration failure during dependency injection now reads `'<name>' is not registered (injected into <Class>.<field>)`, with the original error attached as `cause`. `CircularDependencyError` is thrown unchanged, and a nested miss (A→B→C with C missing) is wrapped exactly once, naming the innermost dependent.

- 7817e65: Adds a `@Value(key, options?)` property decorator for configuration injection. Fields
  decorated with `@Value` are resolved from `process.env[key]` when the container builds a
  component: an optional `parse` function converts the raw string (e.g. `parse: Number`), and
  an optional `default` is used when the variable is not set — its presence is what counts, so
  `0`, `''` and `null` are honored. A variable that is not set on a field without a default
  fails the component's construction (at registration for a singleton, at the first resolve for
  a transient) with an error naming the class, the field and the key.

  `mockComponent()` applies the same resolution, and a field present in its `overrides`
  option wins over the environment without reading it. Values land as plain writable
  properties, and a field initializer keeps precedence over the environment. No breaking
  changes: existing decorators and container behaviour are untouched.

## 0.10.2

### Patch Changes

- 6fdd408: Graceful shutdown drains in-flight HTTP requests

  - A signal-triggered shutdown now stops the HTTP adapter with drain instead of force-closing active connections; an orchestrator's SIGTERM means "drain and go", and `forceExitAfter` still bounds the wait
  - New `shutdown.closeActiveConnections` (default `false` on the signal path) and `shutdown.drainTimeout` options configure the behavior; explicit `server.stop()` calls keep their own default unchanged
  - `stop()` now warns when a later call asks for a different draining mode than a shutdown already in progress, instead of silently letting the latch swallow it

## 0.10.1

### Patch Changes

- 2a8e510: `socket.publish()` excludes the sender regardless of the configured transport

  `AsenaSocket.publish()` branched between two Bun primitives and treated them as interchangeable.
  They are not: `ws.publish()` is socket-level and leaves the publishing socket out, while
  `transport.publish()` ends in `server.publish()`, which cannot exclude anything. Whether a socket
  received its own message therefore depended on whether the application defined `transport()` in
  its `@Config` — a hook documented as being about cross-pod delivery.

  The symptom in production was a duplicate frame: after a `RedisTransport` was added for multi-pod
  deployment, every `connect` event started arriving twice, with no application change to point at.
  Applications that had compensated for the exclusion with an extra `ws.send()` — the natural reading
  of Bun's semantics — were the ones that broke. `publishText()` and `publishBinary()` had the same
  divergence.

  Local delivery now always goes through `ws.publish()`, and the transport contributes the other pods
  on top of it:

  ```ts
  socket.publish(topic, data);
  // -> ws.publish(topic, data)                local, sender excluded
  // -> transport.publishRemote(topic, data)   other pods, no local delivery
  ```

  `WebSocketTransport` gains an optional `publishRemote(topic, data)` for that second half — the
  broker publish alone, with no `server.publish()`. `BunLocalTransport` implements it as a no-op,
  since there is no other pod to reach. `AsenaWebSocketServer.to()` is unchanged and still calls
  `publish()`, reaching every subscriber including the sender; that difference between the two APIs
  is now the only one, and it is deliberate.

  **Custom transports should implement `publishRemote()`.** It is optional only for backwards
  compatibility: a transport without it keeps the old behaviour — `socket.publish()` falls back to
  `publish()`, so the sender is included — and the adapter warns once at startup. Making it required
  would have been the cleaner contract, but the alternative reading of a missing method, "forward
  nowhere", drops every cross-pod message in silence, and a wrong-but-delivered message beats a lost
  one. The fallback is removed in the next major.

  Behaviour change for applications running **with** a transport: `socket.publish()` no longer
  delivers to the publishing socket. If yours relied on that, send to it explicitly with `ws.send()`,
  or use the service-level `this.to()`, which reaches everyone.

  Released as a patch deliberately. Every dependent package declares `@asenajs/asena: ^0.10.0`, and a
  caret range on a 0.x version does not cross a minor — a `0.11.0` would have made all nine of them
  uninstallable the moment core landed, and core publishes first. The cost is that the range no longer
  pins the pairing: an application can resolve core `0.10.0` alongside an adapter that expects
  `publishRemote()`, in which case `socket.publish()` takes the legacy branch (sender included) and
  the adapter warns once at startup. Loud and reversible, unlike nine broken installs.

## 0.10.0

### Minor Changes

- Component lifecycle: `@OnStart` and `@OnStop`, run by the server rather than the container

  `@PostConstruct` used to run inside `Container.register()`, in the middle of the component scan.
  That put a component's initialisation in a half-built graph, before the microservice transports
  existed — and it had no counterpart, so nothing the hook acquired was ever released. Every
  framework package that opens a connection leaked it past `server.stop()`.

  Both halves now live in a `LifecycleService` driven by `start()` and `stop()`.

  **`@OnStart`** is the new name for `@PostConstruct`, which remains as a deprecated alias writing
  the same metadata key — no migration needed beyond the import. It runs during `server.start()`,
  once every component is constructed and **before application setup**, so a `@Config` reading
  its own injected dependencies — building a microservice transport from an injected service, the
  pattern the redis and kafka packages document — finds them started. It is also long before the
  HTTP socket binds, so no request can reach a component whose hook has not run. Hooks run in
  registration order, which is the topological order the IoC engine computed, so dependencies
  start first.

  As in `0.9.x`, `ulak.send`/`emit` still cannot be used from a start hook: the transports are
  wired during application setup, which is after this point.

  **`@OnStop`** is new. It runs during `server.stop()` in the reverse order, with the HTTP surface
  already down and the transports still up, so a component can finish in-flight work and publish a
  last message. A hook that throws or exceeds its timeout is logged and skipped — one component
  failing to let go must not strand the rest. Only components whose start hook completed are
  stopped.

  **Breaking:**

  - Start hooks no longer run during registration. A component resolved from a server that was
    created but never started is no longer initialised.
  - A failing start hook no longer calls `process.exit(1)`. It throws, naming the hook, with the
    original error as `cause`, and `start()` rejects. That is what turned one broken component
    into a suite reporting `0 pass / 1 fail` with no indication of why.
  - `SIGTERM`, `SIGINT` and `SIGHUP` are handled by default and translated into `stop()`. Pass
    `shutdown: { signals: false }` to own them yourself.

  `@PostProcessor` components keep the old construction-time timing, because `postProcess()` reads
  what their own start hook sets up.

  Also in this release:

  - `stop()` takes `{ closeActiveConnections, drainTimeout, hookTimeout }`; the boolean form still
    works. `drainTimeout` was previously unreachable from `stop()` even though both broker
    transports supported it. The sequence is contained step by step, so one failure cannot strand
    the steps behind it, and `ulak.dispose()` is now called for you.
  - `shutdown` and `keepAlive` options on the factory. `keepAlive` holds the event loop open for a
    headless process, so a worker component can start its loop in `@OnStart`, return, and have the
    process stay alive — the entry file no longer has to block on it.
  - `server.resolve(name)`, the same signature the test harness exposes as `app.resolve()`.
  - The headless health endpoint now serves `{path}/live` and `{path}/ready` alongside `{path}`.
    Readiness is wired to the lifecycle state and the health server outlives the drain, so
    `/ready` answers 503 for the whole shutdown rather than for the instant before the process
    exits.
  - Assigning to an `@Inject` or `@Strategy` field now names the field and the class and points at
    `overrides` / `mockComponent()`, instead of the engine's bare "Attempted to assign to readonly
    property."

### Patch Changes

- Add `HttpException` to `@asenajs/asena/adapter`, so both adapters throw one class

  Until now each adapter declared its own. `@asenajs/ergenecore` exported an `HttpException` taking
  `(status, body, options)`; `@asenajs/hono-adapter` re-exported `HTTPException` from
  `hono/http-exception`, taking `(status, { message })`. Two classes, two constructors, two response
  bodies for the same intent - so an application could not move between adapters, and the
  documentation could not show one example.

  The class now lives in core and both adapters accept it:

  ```typescript
  import { HttpException } from '@asenajs/asena/adapter';

  throw new HttpException(404, { error: 'User not found' });
  ```

  `import { HttpException } from '@asenajs/ergenecore'` still works and resolves to the _same class
  object_, so nothing breaks. `@asenajs/hono-adapter` deliberately does not re-export it - it
  already exports hono's `HTTPException`, and two throwable classes differing by the case of two
  letters is a trap for autocomplete. Hono's `HTTPException` remains fully supported, so
  `hono/basic-auth`, `hono/bearer-auth`, `hono/jwt` and hono's own validator are unaffected.

  `HttpExceptionLike` gains an optional `getResponse?: () => Response`. The brand only ever
  guaranteed `status`, and both adapters called `getResponse()` on anything branded - a foreign
  exception carrying only the brand threw a `TypeError` from inside the error path, where nothing
  can catch it. Declaring the member optional makes the capability check type-safe.

  **Branch on `isHttpException`, not `instanceof`.** This release makes that advice stronger rather
  than weaker: `@asenajs/asena` is a peer dependency of every adapter, so two resolved copies now
  produce two `HttpException` classes exactly as two adapter copies used to. The registered-symbol
  brand crosses copies; `instanceof` does not.

  Released as a patch on purpose. A new export would ordinarily be a minor, but eight packages
  declare `@asenajs/asena: ^0.9.0` - a caret range on a 0.x version does not cross to `0.10.0`, and
  core is published first, so a minor would make every one of them uninstallable the moment it hit
  npm.

## 0.9.1

### Patch Changes

- `@Strategy` now behaves the same at every cardinality

  `@Strategy` is multi-valued by construction — that is the whole difference from `@Inject`. It was
  correct at exactly one cardinality:

  | implementations       | before                                                   | now                      |
  | --------------------- | -------------------------------------------------------- | ------------------------ |
  | 0                     | boot aborted with `<key> is not registered`              | injected as `[]`         |
  | 1                     | field held a **bare instance**, not `[instance]`         | injected as `[instance]` |
  | 1, with an expression | reading the field threw `strategy.map is not a function` | expression applied       |
  | 2+                    | correct                                                  | unchanged                |

  One root cause. `Container.register()` stores a key's first registration as a bare
  `ContainerService` and only converts to an array on the second, so `_services[key]` has three
  shapes — absent, object, array — which `resolve()` maps to throw / `T` / `T[]`. That is right for
  `@Inject`, whose dependency is single-valued: it is either there or the component is broken.
  `resolveStrategy` was a cast over that same lookup, so it declared `T[]` for all three.

  The single-implementation case was the more dangerous half. Zero died loudly at boot; one passed
  boot and failed later at the first `.length`, `for...of` or `.map()`, far from the cause. And
  because the bug disappears as implementations are added — write the registry (boot dies), add the
  first plugin (silently wrong), add the second (suddenly works) — it tends to get "fixed" by
  accident and never diagnosed.

  A strategy key with no implementations is a plugin point before its first plugin, which is the
  ordinary starting condition of one, not a misconfiguration. This also fixes mocking a strategy key
  through `createTestApp`'s `overrides`, which produced the same single-implementation shape.

  **API note:** `Container.resolveStrategy` is now `Promise<T[]>` instead of `Promise<T[] | null>`.
  The `null` half was never reachable — `resolve()` threw instead — so this narrows the type to what
  the method actually did.

  **New diagnostic:** because an empty key is now silently `[]`, a typo'd interface name no longer
  fails at boot; it surfaces later as a collection that is always empty. `IocEngine` therefore logs
  `Strategy key '<key>' has no implementations - <Component>.<field> will be injected as []` once per
  injection site at boot, at `debug` level, so a deliberate plugin point stays quiet. Keys supplied
  through `overrides` are not reported.

## 0.9.0

### Minor Changes

- Decorators declared on a base class are now inherited by the decorated subclass

  Method-level decorators write their metadata to the class where the method is _declared_, but
  the readers did not walk the prototype chain. `@Get`/`@Post`/… and `@Page` were read with
  `getOwnMetadata`, so routes and pages on a base class were never registered — the route simply
  did not exist, with no error and no log line. `@On`, `@MessagePattern` and `@EventPattern` were
  read with `getMetadata`, which returns the nearest ancestor's record whole, so a single handler
  declared on the subclass silently discarded every handler it inherited.

  The rule is now the one Spring (`MethodIntrospector.selectMethods` scans the hierarchy) and
  JAX-RS §3.6 use, and it has two halves:

  > **What changes the behaviour of a request travels with the route. What says where the route
  > lives, or what a class is, belongs to the concrete class.**

  **Inherited:** `@Get`/`@Post`/`@Put`/`@Delete`/`@Patch`/`@Options`/`@Head`/`@All`, `@Page`,
  `@On`, `@MessagePattern`, `@EventPattern`, `@Override`, and a controller's class-level
  `middlewares`. A subclass overrides an inherited handler **by method name** and keeps the rest.

  **Not inherited:** `@Controller`/`@WebSocket`/`@FrontendController` paths, component names,
  scopes, event and message prefixes, and the component-type markers.

  The same merge is applied to `extractControllerRouteInfo` — which `@asenajs/asena-openapi` uses
  to build its schema — and to the `createWebTest` slice harness, so the schema, the tests and the
  running server all report the same route set.

  ## Breaking changes
  1. **Routes, pages and handlers on a base class now register.** Decorated methods that were
     previously dead become live endpoints and subscriptions. An inherited `@EventPattern` opens a
     real subscription on the configured transport. Each component logs what it inherited at
     startup.
  2. **Two methods resolving to the same path now throw** `Duplicate route detected` (the
     equivalent of Spring's `Ambiguous mapping`) instead of one silently winning. The message names
     both methods, because with inheritance the other one is usually in a file you are not looking
     at. Rename the subclass method to match the inherited one to turn the conflict back into an
     override. The same applies to two controllers extending one route-carrying base and sharing a
     `@Controller` prefix.
  3. **A subclass inherits its base's controller-level `middlewares`.** `@Controller` writes that
     key unconditionally — an empty array when none are declared — so reading it own-only let a
     subclass shadow its base's guards while still inheriting the base's routes: the route
     registered, the guard did not. A subclass may add middlewares; it can no longer silently drop
     an inherited one. To publish routes without a base's guards, move them to an _undecorated_
     base class.
  4. **An undecorated subclass of a component is no longer registered**, and the engine now
     **warns**, naming both classes. Component identity is read own-only. Previously such a class
     was registered under its _base's_ name, the container promoted the entry to an array, and
     every `@Inject(Base)` handed out `[Base, Sub]` — failing on first property access, far from
     the cause. Silently skipping it would have been worse: with `@Schedule` the cron would simply
     never fire. The same check now also applies to components passed explicitly to
     `AsenaServerFactory.create({ components: [...] })`, which used to bypass validation entirely.
  5. **`NotFoundError`, `NOT_FOUND_ERROR` and `isNotFoundError` are removed.** An unmatched route
     is no longer modelled as an error; see `onNotFound` below.
  6. **Eight unused `ComponentConstants` keys are removed** (`TypeKey`, `ControllerConfigKey`,
     `MethodKey`, `RoutePathKey`, `RouteMiddlewaresKey`, `RouteValidatorKey`, `WebSocketPathKey`,
     `WebSocketMiddlewaresKey`). None had a writer or a reader anywhere in the framework.
  7. **Two components can no longer share a name.** It is now a startup error naming both classes,
     where it was a warning on the scan path and nothing at all on the explicit
     `components: [...]` path. The resolution was silent and arbitrary: both classes survived
     deduplication, `initializeGraph` then keyed them by name in a `Map`, and whichever came last
     in scan order overwrote the other. Only the winner was registered — so a route naming the
     loser ran the winner's handler, and `@Inject(Loser)` returned an instance of the winner:

     ```typescript
     const makeGuard = (token: string) => {
       @Middleware()
       class FactoryGuard extends AsenaMiddlewareService {
         /* … */
       }
       return FactoryGuard;
     };
     const ReadGuard = makeGuard('read'); // both classes are named 'FactoryGuard',
     const AdminGuard = makeGuard('admin'); // and nothing in the source looks duplicated
     ```

     A component name is an identity, so two classes claiming one is a conflict rather than a
     preference — the same reasoning as `Duplicate route detected`, one layer down. Give one of
     them an explicit name (`@Service({ name: '…' })`) to resolve it. Listing the same class twice
     is still deduplicated, not rejected.

  8. **A middleware or validator that is not itself a component now fails at startup**, naming the
     class, instead of resolving to its base class. `PrepareMiddlewareService` and
     `PrepareValidatorService` looked the component name up off the prototype chain, so an
     _undecorated_ subclass — no longer registered under the own-only identity rule above —
     resolved to its **ancestor's** name and the ancestor's handler ran in its place:

     ```typescript
     @Middleware() class ReadGuard extends MiddlewareService { /* permissive */ }
     class AdminGuard extends ReadGuard { /* strict */ }        // @Middleware() forgotten

     @Delete({ path: '/:id', middlewares: [AdminGuard] })       // ran ReadGuard, answered 200
     ```

     The route registered, the request was authorized by the **weaker** guard, and nothing was
     logged: the undecorated-subclass warning above only fires for classes the scan sees, and a
     guard used solely from a `middlewares` array is usually not exported. The same applied to
     validators, where the permissive base schema silently replaced the stricter one. Both now
     throw, and `defineMiddleware` records the soft dependency under the class's own name.

     Deleting the decorator used to be caught — 0.8.1 refused to boot with a spurious
     `Circular dependency detected`, because the subclass registered under its base's name and
     `getDependencies` turned that into a self-edge. Fixing that self-edge is what turned a noisy
     boot failure into a silent one, so this is a regression introduced _within_ this release, not
     a pre-existing hazard.

  ## New: `AsenaConfig.onNotFound(context, request)`

  `onError` is for errors your code threw. `onNotFound` is for requests that matched no route — a
  routing outcome, not a failure — so neither handler has to ask which it is looking at:

  ```typescript
  public onNotFound(context: Context, request: NotFoundRequest) {
    return context.send({ title: 'Not Found', status: 404, instance: request.path }, 404);
  }
  ```

  `request.path` and `request.method` are normalised by the adapter, so the same body works on
  either one. With no handler declared, both adapters answer `{"error":"Not Found"}` with a 404.
  `AsenaAdapter.onNotFound` is optional, and the server warns at startup when a config declares
  the hook but the adapter in use cannot honour it.

  ## New: `isHttpException()` and the `HTTP_EXCEPTION` brand

  `ValidationError` was branded from the start; the base class users actually throw was not. With
  two resolved copies of an adapter, `error instanceof HttpException` answers false and every
  deliberate 401/403/404 collapses to a generic 500 — silently, because the API still responds.

  ## Other fixes
  - `@MessagePattern` now throws when two handlers resolve to the same pattern on the same
    transport — request/response has no way to decide which one replies. `@EventPattern` and `@On`
    are exempt, where several handlers on one pattern is fan-out.
  - `IocEngine.getDependencies` no longer reports a circular dependency when a component's parent
    class resolves to the component's own registered name. A decorator that returns a subclass of
    the class it decorates (`@Repository`, `@Database`, `@Redis`, `@Kafka`) made every such
    component depend on itself.
  - `IocEngine.getStrategyDependencies` recursed on `parentClass.constructor`, which for a class is
    always `Function`, so a `@Strategy` field declared on a base class was missing from the
    dependency graph and the component resolved before its implementations were registered.
  - `Container.injectStrategies` guarded on the _existence_ of an own property descriptor while
    `injectDependencies` guards on its _value_. A base class's `@Strategy` won over the subclass's
    override, and under `useDefineForClassFields` (the default at ES2022+) an initializer-less
    field was never injected at all — invisible when running under Bun, which uses Set semantics.
  - `defineMiddleware` read the soft-dependency record off `target.constructor` while writing it to
    `target`, so each call overwrote the previous one and route-level middlewares never made it
    into the dependency graph.
  - `mockFactory` detected methods on the own prototype only, so a service inheriting from a base
    class was mocked without them and slice tests failed inside the harness with
    `… is not a function`.
  - `hasInjectedFields`, `getFieldServiceName` and `getFieldExpression` in the test metadata
    helpers read record-shaped metadata with `getMetadata`, which the `{}` seed written by
    `defineComponent` guaranteed would shadow the base class's record.
  - The headless-mode startup warning read the component-type marker off the chain — the only
    reader in the framework that still did — so a `@Service` extending a `@Controller` was listed
    as an HTTP-only component that "will be ignored", while being registered and working normally.

  **New exports:** `getChainedTypedMetadata`, `getChainedTypedMetadataList`, `getPrototypeChainOf`
  from `@asenajs/asena/utils`; `NotFoundHandler`, `NotFoundRequest`, `HTTP_EXCEPTION`,
  `HttpExceptionLike`, `isHttpException` from `@asenajs/asena/adapter`.

## 0.8.1

### Patch Changes

- 8230e9c: Fix a startup deadlock: the component scan no longer imports the application entry file

  `IocEngine.loadComponents()` imported every file under `sourceFolder`, including the entry
  file itself. While the entry awaits `AsenaServerFactory.create()` at module scope it is in
  the _evaluating-async_ state, so that self-import is a cyclic dynamic import which can only
  settle once the scan returns. Bun 1.3.14 follows the specification here and waits, so every
  application booted from source with the documented top-level-await bootstrap hung after the
  banner - no error, no log, no exit. Earlier Bun versions short-circuited it, which is why
  this went unnoticed since 0.3.0.

  The scan now excludes both the configured `rootFile` and the module actually being executed
  (`Bun.main`). **Declaring components directly in the entry file keeps working**: component
  decorators register their class in a registry as they run, and the scan reads entry-file
  components from there instead of importing the file. Components declared _below_ the
  bootstrap call have not been evaluated in time to be registered, and are now reported by
  name at startup rather than silently missing.

  Also in this release:

  - A component file that fails to import now aborts startup instead of being skipped with a
    `console.error`, which used to leave the server running with components silently absent.
    Import errors and other engine diagnostics go through the framework logger.
  - An import that has not settled after 10s is reported by file name, so a never-resolving
    top-level await in application code is diagnosable instead of an unexplained hang. Tunable
    via `importTimeout` in `asena-config.ts`.
  - `asena-config.ts` is looked up directly in the project root before falling back to a walk,
    and the walk now skips `node_modules` and dotfolders and is ordered. Previously every boot
    stat'ed the entire project - tens of thousands of files - and the first match won in
    undefined directory order, so a dependency shipping a matching filename could be picked up
    instead of the project's own config.
  - An absolute `sourceFolder` no longer breaks the scan: paths were joined onto `process.cwd()`
    unconditionally, so every import failed and the boot ended with a generic
    `No components found`.
  - New `isValidationError()` guard and `ValidationErrorLike` contract in `@asenajs/asena/adapter`,
    used by the adapters to report request validation failures through `ConfigService.onError`.

## 0.8.0

### Minor Changes

- 732f7cf: ### Microservice messaging

  Asena services can now talk to each other over a message broker, supporting both **orchestration** (request/response) and **choreography** (fire-and-forget events). The core ships the broker-agnostic SPI and an in-process reference transport; real brokers live in separate packages ([`@asenajs/asena-redis`](https://www.npmjs.com/package/@asenajs/asena-redis) Redis Streams, [`@asenajs/asena-kafka`](https://www.npmjs.com/package/@asenajs/asena-kafka) Kafka).
  - **`@MessageController(prefix?)`** — a new component type holding message handlers. Accepts a prefix string or `{ prefix, transport, name }`.
  - **`@MessagePattern(pattern)`** — request/response handler; the method's return value is sent back as the reply. Wildcards are rejected at decoration time (exact routing is required).
  - **`@EventPattern(pattern)`** — fire-and-forget handler; wildcards supported (`payment.*`, `*.completed`, `user.*.created`).
  - Both accept `{ pattern, prefix?, skip? }`, and every handler receives `(data, context: MessageContext)` with `pattern`, `messageId`, `correlationId`, `headers`, `timestamp` and `attempt`.

  **Client API on `Ulak`:**
  - `ulak.send(pattern, data, options?)` — request/response, awaits the remote reply, honors a timeout.
  - `ulak.emit(pattern, data, options?)` — fire-and-forget event.
  - `ulak.messages(prefix?, { transport? })` and the `ulak.messages('order')` injection helper — a pattern-scoped view so callers don't repeat the prefix: `orders.send('create', dto)` → `order.create`.
  - New `UlakErrorCode` members: `NO_TRANSPORT`, `TRANSPORT_NOT_FOUND`, `TIMEOUT`, `REMOTE_ERROR`.

  **Transport SPI** (`@asenajs/asena/microservice`, a new export subpath):
  - `MicroserviceTransport` — implement `init`, `registerMessageHandler`, `registerEventHandler`, `listen`, `send`, `emit`, `destroy` to plug in any broker.
  - `InMemoryTransport` — zero-dependency in-process transport for development and tests.
  - `MessagingInterceptor` (`onSend` / `onReceive`) — wrapper hooks around outgoing and incoming messages, registered via `transport() { return { microservice, interceptors: [...] } }`. This is how [`@asenajs/asena-otel`](https://www.npmjs.com/package/@asenajs/asena-otel) propagates trace context.
  - **Multiple named transports** — `transport()` accepts a record, and `@MessageController({ transport: 'kafka' })` binds a controller to one of them, so a single service can bridge two brokers. A single unnamed transport registers as `default`.

  Transports are connected and start consuming before the HTTP adapter binds, so handlers are live the moment the service is reachable. Controllers found with no transport configured fail the boot with a clear message, and a transport with zero handlers starts no consumer loop (client-only mode).

  ### Headless mode

  An Asena service no longer needs an HTTP server. `AsenaServerFactory.create({ headless: true })` boots the container, IoC, message controllers, the event system and schedules without an adapter — for workers driven purely by messages. Omitting the adapter _without_ `headless: true` still fails, so the intent must be explicit. Adapter-only features (`globalMiddlewares`, `onError`, WebSocket transport) log a warning and are skipped instead of crashing.

  ### Health endpoint

  `AsenaServerFactory.create({ health: { port, path? } })` starts a small standalone health server (default path `/healthz`), mainly for headless deployments and Kubernetes probes. It reports each named transport separately and returns `503` while any configured transport is disconnected.

  ### Also
  - **`PatternHandlerIndex`** (`@asenajs/asena/event`) — the shared exact-map + wildcard-array lookup used by the event system and every transport, now a reusable export.
  - `AsenaAdapter.start()` accepts an optional `AsenaStartOptions`. The parameter is optional, so existing adapters keep compiling and may ignore it.

- 732f7cf: Fix `mockComponent` crash for services with `@Inject(ulak(...))` dependencies and improve expression handling:
  - **Fix:** `mockComponent` no longer throws `TypeError: ulak.namespace is not a function` for expression-based injections (e.g. the `ulak()` helper). Expressions are now evaluated against a deep mock, so injected namespaces work out of the box and their methods are assertable Bun mocks.
  - **Behavior change:** a field present in `overrides` is now used as the FINAL injected value — its `@Inject` expression is skipped instead of being applied on top of the override.
  - **Behavior change:** override presence is checked with `Object.hasOwn`, so falsy override values (`0`, `''`, `null`, `undefined`) are injected as-is instead of being silently ignored.
  - **New:** `createDeepMock()` exported from `@asenajs/asena/test` — Proxy-based deep mock where any property access yields a Bun mock and any call returns a chainable deep mock.
  - **New:** `createTestUlakStub(path)` exported from `@asenajs/asena/test` — fully typed `Ulak.NameSpace` stub with all methods mocked.

- 732f7cf: Add an integration test harness to `@asenajs/asena/test` and fix `mockComponent` auto-mocking:
  - **Fix:** `mockComponent` now generates real method mocks for class-based injections (`@Inject(UserService)`). Previously every non-expression field received an empty object, so the documented "auto-generates mocks for all methods" behavior only worked when you passed `overrides`. String injections (`@Inject('UserService')`) still degrade to `{}` — a string carries no class reference — and continue to need an explicit override.
  - **New:** `createTestApp(options)` — boots a full application (container, all bootstrap phases, real adapter and routing) for testing. Spring's `@SpringBootTest` equivalent. Supports `overrides` to replace any registered service with a double, `await using` cleanup, and an ephemeral `port: 0` binding that removes random-port collisions.
  - **New:** `createWebTest(options)` — boots only the web layer. Controllers, their middlewares and their validators are real; every other injected dependency is auto-mocked from its class shape. Spring's `@WebMvcTest` equivalent. `mocks` is keyed by service name, with one shared double per service.
  - **New:** `TestHttpCall` / `TestHttpResponse` — supertest-style fluent assertions (`expectStatus`, `expectHeader`, `expectJson`, `expectJsonContains`, `expectBody`, `expect`). Requests are lazy and memoized; the response body is buffered once so it can be read repeatedly.
  - **New:** `silentLogger` and `createCapturingLogger()` — a no-op `ServerLogger` and a recording variant for asserting on warnings.
  - **New:** `dispatch: 'socket'` — runs the adapter's real routing pipeline over a unix domain socket instead of a TCP port, so parallel suites cannot collide. Use `app.wsUrl(path)` to build WebSocket URLs that work in both dispatch modes.
  - **New:** `Container.overrideInstance(key, instance)` and `Container.isOverridden(key)`. Overrides are seeded before user components register, so the real class is never constructed (no `@PostConstruct` side effects) and dependents capture the double. `AsenaServerFactory.create({ overrides })` exposes this; overriding a core service throws.
  - **New:** `AsenaServer.httpServer` getter exposes the Bun server the adapter bound, which is the only way to read the actual port when starting on port 0.
  - **New:** `discoverInjectedFieldsFromClass(Class)` exported from `@asenajs/asena/test`, plus `FieldMetadata.serviceClass`.
  - **Fix:** `AsenaServerFactory.create({ port: 0 })` is no longer silently ignored (`if (port)` treated 0 as absent).
  - `AsenaAdapter.start()` now accepts an optional `AsenaStartOptions` argument. The parameter is optional, so existing adapters keep compiling and may ignore it.

- 732f7cf: ### Breaking Changes
  - **The `@MessageController` prefix is now applied to `@EventPattern` too.** Previously it was joined onto `@MessagePattern` patterns only and event patterns were always absolute. The prefix is now joined onto **every** handler in the controller, and a handler opts out with `prefix: false`.

    ```typescript
    // Before (0.7)
    @MessageController('order')
    class OrderHandler {
      @MessagePattern('create')          // -> 'order.create'
      @EventPattern('payment.completed') // -> 'payment.completed'
    }

    // After (0.8)
    @MessageController('order')
    class OrderHandler {
      @MessagePattern('create')          // -> 'order.create'   (unchanged)
      @EventPattern('created')           // -> 'order.created'  (prefix now applied)
      @EventPattern({ pattern: 'payment.completed', prefix: false }) // -> 'payment.completed'
    }
    ```

    **Why:** the outbound client side already prefixed events. `ulak.messages('order').emit('created')` publishes `order.created`, but `@MessageController('order') @EventPattern('created')` subscribed to bare `created` — sender and listener disagreed, and the message was silently lost. One rule now governs both directions, and it matches the in-process `@EventService`/`@On` system.

    **Migration:** every `@EventPattern` on a **prefixed** controller must be either rewritten relative to the prefix or given `prefix: false`. Controllers without a prefix are unaffected. Asena logs the resolved patterns for each controller at boot so the result is visible immediately:

    ```
    [Microservice] OrderHandler → "default" (prefix "order") msg: order.create | evt: order.created
    ```

  - **`@EventPattern('*')` under a prefix is no longer a global catch-all** — it resolves to `order.*`, which matches `order.created` and `order.item.added` but not `payment.completed` or the bare `order`. Audit and logging listeners that must see every event need `prefix: false`.
  - **A wildcard `@MessageController` prefix is now a boot error.** `@MessageController('order.*')` previously only failed if the controller had a `@MessagePattern` (the transport vetoed the joined result); on the event side it would now silently produce subscriptions like `order.*.created`. It is rejected at boot with the controller name and the `prefix: false` escape hatch in the message.
  - **Kafka external topics:** a handler for a foreign topic on a prefixed controller now registers under the joined name and **stops consuming**, while the service still boots green and reports healthy. Add `prefix: false` to those `@EventPattern`s. `@asenajs/asena-kafka` prints a hint at `listen()` naming the shadowed handler.

  ### New
  - **`prefix: false` on `@MessagePattern` and `@EventPattern`** — registers the pattern verbatim, ignoring the controller prefix. `prefix: false` does not relax the `@MessagePattern` wildcard ban; request/response still requires exact routing.
  - **`prefix: false` on `@On`** — the in-process event system gains the same opt-out. Previously an `@EventService('user')` class could not listen to an absolute pattern at all without a second, prefix-less service. Purely additive; the default stays `true`.
  - **`PatternHandlerIndex.patterns()`** (`@asenajs/asena/event`) — lists registered patterns, exact first then wildcard. Diagnostics only; used by transports to explain why an expected source matched no handler.
  - Message and event pattern validation errors in `InMemoryTransport` now mention the `prefix: false` escape hatch.

## 0.7.1

### Patch Changes

- ### Features
  - **Context**: Added `routePattern` property to `AsenaContext` interface. Provides the matched route pattern (e.g., `/users/:id`) instead of the raw URL, enabling low-cardinality identifiers for OpenTelemetry and middleware.

  ### Improvements
  - **FrontendController Registration**: `registerHTMLRoute()` now accepts `controllerName` and `controllerBasePath` parameters, allowing adapters to properly log and track FrontendController routes.
  - **Internal**: Switched to barrel export for CronRunner import in PrepareScheduleService.

## 0.7.0

### Minor Changes

- e94d59f: ### New Features
  - **Frontend Controller**: `@FrontendController` and `@Page` decorators for serving Bun HTML bundles directly via `Bun.serve()`, bypassing the middleware chain
  - **Cron/Scheduled Tasks**: `@Schedule` decorator with `CronRunner` service using Bun's native `Bun.cron.parse()` for scheduled job execution
  - **Component Post-Processor**: `@PostProcessor` decorator for hooking into component lifecycle after initialization (instance transformation, metadata collection)
  - **WebSocket Transport Layer**: `WebSocketTransport` abstraction for multi-pod deployments with pluggable transports (Redis, NATS etc.), default `BunLocalTransport` for single-pod
  - **@All decorator**: Handle all HTTP methods on a single route
  - **@Route decorator**: Support for custom/non-standard HTTP methods (e.g., PURGE, LINK)
  - **SSE/Streaming types**: `AsenaStreamWriter` and `AsenaSSEStreamWriter` for streaming responses
  - **Metadata Extractor utilities**: Public API for reading controller metadata (`extractControllerRouteInfo`, `extractComponentName`, type checkers)
  - **Graceful shutdown**: `server.stop()` method with cron job cleanup

  ### Improvements
  - **OpenAPI preparation**: `summary` field added to all HTTP method decorators and controller params; `response()` method on validators for response schema documentation
  - **Controller description**: Optional `description` metadata on `@Controller` for documentation generators
  - **Duplicate route detection**: Prevents accidental route conflicts at startup with detailed error messages
  - **WebSocket heartbeat**: Configurable `sendPingStrategy` (`'adapter'` | `'native'`) and `heartbeatInterval` options
  - **Cross-pod messaging in Ulak**: Fallback to transport-based delivery when direct socket send fails

  ### Breaking Changes
  - Package export paths reorganized (`./web` → `./decorators/http`, `./server` → `./decorators`, `./ioc` → `./decorators/ioc`, `./ioc/system` split into `./ioc/types` and `./ioc/constants`)
  - `AsenaSocket.publish()` return type changed from `ServerWebSocketSendStatus` to `void`
  - `AsenaWebSocketServer` now wraps `WebSocketTransport` instead of Bun `Server`
  - `./utlis` export path typo fixed to `./utils`

## 0.6.3

### Patch Changes

- Improve type safety and documentation for server configuration
  - Add type-safe AsenaServerOptions excluding framework-managed properties (fetch, routes, websocket, error)
  - Add comprehensive Config.md documentation with Bun serve and WebSocket configuration examples
  - Improve async PostConstruct tests with 6 additional test cases for inheritance scenarios

## 0.6.2

### Patch Changes

- Added testing utilities with `mockComponent` and `mockComponentAsync` functions for automated dependency mocking in component tests.

## 0.6.1

### Patch Changes

- Add WebSocket subscriptions support for Bun 1.3.2
  - Exposed `subscriptions` property in `AsenaSocket` class to support Bun's native ServerWebSocket subscriptions feature
  - Upgraded to Bun 1.3.2 to utilize new WebSocket subscription capabilities
  - Maintained zero-dependency philosophy by leveraging Bun's native WebSocket implementation

## 0.6.0

### Minor Changes

- d1fd783: ## Event System

  Added Spring-like event-driven architecture.

  ```typescript
  @EventService({ prefix: 'user' })
  export class UserEventService {
    @On('created')
    handleUserCreated(eventName: string, data: any) {
      console.log('User created:', data);
    }

    @On('*.error') // Wildcard support
    handleErrors(eventName: string, data: any) {
      console.error('Error:', eventName);
    }
  }
  ```

  **Features:**
  - `@EventService` and `@On` decorators
  - Wildcard pattern support (`user.*`, `*.error`)
  - Fire-and-forget pattern
  - Async/sync handler support
  - Error isolation
  - Event chaining

  **Exports:**

  ```typescript
  import { EventService, On } from '@asenajs/asena/decorators';
  import { EventEmitter } from '@asenajs/asena/event';
  ```

  ## Breaking Changes (Adapter Developers Only)

  **WebSocket Refactoring - Circular Dependency Removal**

  `AsenaSocket` no longer holds a reference to `AsenaWebSocketService`.

  **Changes:**
  - `AsenaSocket` constructor: removed `websocketService` parameter, added `namespace: string`
  - Removed `cleanup()` method
  - Removed manual `rooms` management (using Bun native pub/sub)
  - Removed `getSocketsByRoom()` method from `AsenaWebSocketService`

  **Impact:**
  - ⚠️ HTTP/WebSocket adapter developers must update their code
  - ✅ End users are not affected

  **For adapter developers:**

  ```typescript
  // Before
  new AsenaSocket(ws, websocketService);

  // After
  new AsenaSocket(ws, namespace);
  ```

### Patch Changes

- ## Windows Path Compatibility Fix

  Fixed route path joining issue on Windows by normalizing backslashes to forward slashes.

  **Issue:** `path.join()` was using Windows backslashes (`\`) for route paths, causing adapter registration failures on Windows.

  **Solution:** Route paths are now normalized using `.replace(/\\/g, '/')` to ensure cross-platform compatibility.

  **Impact:**
  - ✅ Routes now work correctly on Windows
  - ✅ No breaking changes for users or adapter developers
  - ✅ Test coverage added for path normalization

  **Related:** Fixes #41

## 0.5.0

### Minor Changes

- # Ulak WebSocket Messaging System

  Add centralized WebSocket message broker (Ulak) that eliminates circular dependencies in WebSocket communication.

  **Features:**
  - Namespace-based routing for WebSocket messages
  - Type-safe messaging with full TypeScript support
  - Bulk operations for efficient multi-namespace broadcasting
  - Comprehensive error handling with UlakError
  - Pattern matching for exact and wildcard namespaces

  **Breaking Changes:**
  - `AsenaWebSocketServer` constructor no longer accepts `topic` parameter
  - `AsenaWebSocketServer.websocketCount` getter removed
  - Custom adapter implementations need to update their constructor calls

  **Bug Fixes:**
  - Fix IocEngine empty dependency error in non-minified codebases

  **Enhanced Features:**
  - @Inject decorator now supports tuple injection pattern for advanced DI scenarios

## 0.4.0

### Minor Changes

- a87c530: Core IoC migration with full dependency injection support

  ### Features
  - **Full IoC Container**: All core services now managed by IoC container
  - **AsenaServerFactory**: New factory pattern for server creation (replaces `new AsenaServer()`)
  - **Field-based Injection**: All services use `@Inject` decorator for clean dependency management
  - **Circular Dependency Detection**: Runtime detection with detailed error messages
  - **Symbol-based Metadata**: Type-safe metadata keys preventing external manipulation
  - **CoreContainer**: Framework-level container managing bootstrap sequence
  - **Lifecycle Hooks**: `onInit()` and `onDestroy()` support for core services

  ### Breaking Changes
  - `new AsenaServer()` is replaced with `AsenaServerFactory.create()`
  - Server configuration now uses options object instead of builder pattern

  **Before (v0.3.x):**

  ```typescript
  await new AsenaServer(adapter, logger).port(3000).start();
  ```

  **After (v0.4.x):**

  ```typescript
  const server = await AsenaServerFactory.create({
    adapter,
    logger,
    port: 3000,
  });
  await server.start();
  ```

  ### Internal Improvements
  - All 5 prepare services migrated to field injection
  - IocEngine now receives Container via injection
  - Bootstrap process split into 9 deterministic phases
  - 235 tests passing with 90%+ coverage
  - PrepareService base class removed (field injection pattern)

## 0.3.3

### Patch Changes

-
- 647b8d5: Fix WebSocket cleanup and unsubscribe mechanism
  - Fixed topic format inconsistency in subscribe/unsubscribe calls
  - Improved AsenaSocket cleanup to avoid modification during iteration
  - Enhanced unsubscribe method with safer filtering approach
  - Added comprehensive test coverage for memory leak prevention and topic format consistency

## 0.3.2

### Patch Changes

- d488206: Fix critical PostConstruct issues in IoC Container
  - Fixed PostConstruct methods being executed multiple times in inheritance chains
  - Fixed async PostConstruct not being awaited during singleton registration
  - Added comprehensive test coverage for PostConstruct behavior
  - Code cleanup: Removed debug console.log statements

  **Breaking Change:** Container.register() is now async - all register calls must be awaited

## 0.3.1

### Patch Changes

- fc9e310: Config service name undefined bug fixed

## 0.3.0

### Minor Changes

- b7aae6c: - Removed Winston dependency to reduce external dependencies. -
  - Implemented a new WebSocket adapter system for enhanced real-time communication capabilities.
  - Introduced a static serve API and configuration for serving static files.
  - Addressed various minor bugs. - Improved and fixed existing tests.
  - Added new tests to increase code coverage and ensure stability.
  - Performed general code cleanup and refactoring.

## 0.2.1

### Patch Changes

- da1d732: minor bugs on inheritance system fixed

## 0.2.0

### Minor Changes

- 2924af1: Inheritance bugs fixed. Hono adapter removed from asenajs.
