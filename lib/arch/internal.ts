import type { ParsedSourceFile, SourceClassOutline, SourceImport } from './source';
import type { ArchComponent, ArchFile, ArchMethod, ArchRoute } from './types';
import type { Class } from '../server/types';

/** Internal file metadata retained alongside the public {@link ArchFile}. */
export interface InternalFileRecord {
  file: ArchFile;
  absPath: string;
  isEntryFile: boolean;
  parsed: ParsedSourceFile;
  sourceImports: readonly SourceImport[];
  resolvedImportTargets: ReadonlyMap<SourceImport, string | null>;
}

/** Internal component metadata retained alongside the public {@link ArchComponent}. */
export interface InternalComponentRecord {
  component: ArchComponent;
  outline: SourceClassOutline | null;
  fileRecord: InternalFileRecord | null;
}

/** Internal project backing store shared across selections, rules, modules, and exports. */
export interface ArchProjectData {
  root: string;
  baselineDir: string;
  entryFilePath: string | null;
  components: readonly ArchComponent[];
  componentByClass: ReadonlyMap<Class, ArchComponent>;
  componentRecordByComponent: ReadonlyMap<ArchComponent, InternalComponentRecord>;
  routes: readonly ArchRoute[];
  files: readonly ArchFile[];
  fileRecordByPath: ReadonlyMap<string, InternalFileRecord>;
  /** Loaded module namespaces; the entry file is missing because it is never imported. */
  moduleExportsByPath: ReadonlyMap<string, Readonly<Record<string, unknown>>>;
  methods: readonly ArchMethod[];
  knownTags: ReadonlySet<string>;
}
