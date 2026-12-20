import { ENTRY_FILE_PREDICATE } from './project';
import type { ArchProject, ArchRule } from './types';

/**
 * Built-in rule bundles covering common AsenaJS architectural invariants.
 * Every rule uses `.allowEmpty()` so projects without optional component types
 * (such as repositories or routes) can apply them safely.
 */
export const presets = {
  /**
   * Recommended baseline rules:
   * - entrypoints do not depend on repositories
   * - no DI cycles among components
   * - all `@Inject` targets resolve
   * - all decorated components are exported
   * - all HTTP routes are unique
   * - no project file constructs components directly with `new`
   *
   * @param app - Loaded architecture project
   * @returns Array of recommended architecture rules
   */
  recommended: (app: ArchProject): ArchRule[] => [
    app
      .entrypoints()
      .shouldNot()
      .dependOn(app.repositories())
      .because('entrypoints should delegate data access through services')
      .allowEmpty(),
    app.components().should().beFreeOfCycles().allowEmpty(),
    app.components().should().resolveInjections().allowEmpty(),
    app.components().should().beExported().allowEmpty(),
    app.routes().should().beUnique().allowEmpty(),
    app.files().shouldNot().constructComponents().allowEmpty(),
  ],

  /**
   * Strict rule set: everything in {@link presets.recommended}, plus:
   * - `POST`, `PUT`, and `PATCH` routes validate their request body
   * - `process.env` and `Bun.env` are only referenced in `@Config` files and the entry file
   * - no `console` usage in project files
   * - no file import cycles
   * - every injected field is used
   *
   * @param app - Loaded architecture project
   * @returns Array of strict architecture rules
   */
  strict: (app: ArchProject): ArchRule[] => {
    const isEntry = ENTRY_FILE_PREDICATE.get(app);
    const nonConfigNonEntryFiles = app
      .files()
      .that(
        'is neither a @Config file nor the entry file',
        (file) => !file.components.some((c) => c.kind === 'config') && !(isEntry?.(file.path) ?? false),
      );

    return [
      ...presets.recommended(app),
      app.routes().method('POST', 'PUT', 'PATCH').should().validateBody().allowEmpty(),
      ...['process.env', 'Bun.env'].map((env) =>
        nonConfigNonEntryFiles
          .shouldNot()
          .reference(env)
          .because('environment variables should be read in @Config components or the entry file')
          .allowEmpty(),
      ),
      app.files().shouldNot().reference('console').because('use the injected logger instead of console').allowEmpty(),
      app.files().should().beFreeOfCycles().allowEmpty(),
      app.components().should().useEveryInjection().allowEmpty(),
    ];
  },
};
