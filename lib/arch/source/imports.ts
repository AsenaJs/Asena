import { tokenize, type Token } from './tokenizer';

/** A single binding created by an import statement. */
export interface SourceImportBinding {
  local: string;
  imported: string;
  typeOnly: boolean;
}

/** A single re-exported symbol from an `export ... from` statement. */
export interface SourceReExport {
  imported: string;
  exported: string;
  typeOnly: boolean;
}

/** An import, re-export, require call, or dynamic import parsed from source. */
export interface SourceImport {
  specifier: string;
  typeOnly: boolean;
  dynamic: boolean;
  line: number;
  kind: 'import' | 'export' | 'require' | 'dynamic';
  bindings: readonly SourceImportBinding[];
  reExports?: readonly SourceReExport[] | '*';
}

const PROMISE_METHODS = new Set(['then', 'catch', 'finally']);

const skipMatchingParen = (tokens: Token[], openIndex: number): number => {
  let depth = 0;

  for (let i = openIndex; i < tokens.length; i += 1) {
    const t = tokens[i];

    if (t.kind === 'punctuator') {
      if (t.value === '(') {
        depth += 1;
      } else if (t.value === ')') {
        depth -= 1;

        if (depth === 0) {
          return i;
        }
      }
    }
  }

  return -1;
};

const isMemberAccess = (tokens: Token[], index: number): boolean => {
  if (index <= 0) {
    return false;
  }

  const prev = tokens[index - 1];

  return prev.kind === 'punctuator' && (prev.value === '.' || prev.value === '?.');
};

const isTypeOnlyImportCall = (tokens: Token[], importIndex: number, closeParenIndex: number): boolean => {
  const prev = importIndex > 0 ? tokens[importIndex - 1] : undefined;

  if (prev?.kind === 'identifier' && prev.value === 'typeof') {
    return true;
  }

  const afterClose = closeParenIndex + 1 < tokens.length ? tokens[closeParenIndex + 1] : undefined;

  if (afterClose?.kind === 'punctuator' && afterClose.value === '.') {
    const member = closeParenIndex + 2 < tokens.length ? tokens[closeParenIndex + 2] : undefined;

    if (member?.kind === 'identifier' && !PROMISE_METHODS.has(member.value)) {
      return true;
    }
  }

  return false;
};

const isIdentifierOrKeyword = (token: Token | undefined): token is Token => token?.kind === 'identifier';

const isNameToken = (token: Token | undefined): token is Token =>
  token !== undefined && (token.kind === 'identifier' || token.kind === 'string');

const parseNamedImportList = (
  tokens: Token[],
  openBraceIndex: number,
  stmtTypeOnly: boolean,
): { bindings: SourceImportBinding[]; closeBraceIndex: number } | null => {
  const bindings: SourceImportBinding[] = [];
  let i = openBraceIndex + 1;

  while (i < tokens.length) {
    const tok = tokens[i];

    if (tok.kind === 'punctuator' && tok.value === '}') {
      return { bindings, closeBraceIndex: i };
    }

    if (tok.kind === 'punctuator' && tok.value === ',') {
      i += 1;
      continue;
    }

    let itemTypeOnly = false;

    if (tok.kind === 'identifier' && tok.value === 'type') {
      const next = tokens[i + 1];
      const nextNext = tokens[i + 2];
      const isModifier =
        isNameToken(next) &&
        !(
          next.kind === 'identifier' &&
          next.value === 'as' &&
          !(nextNext?.kind === 'identifier' && nextNext.value === 'as')
        );

      if (isModifier) {
        itemTypeOnly = true;
        i += 1;
      }
    }

    const importedTok = tokens[i];

    if (!isNameToken(importedTok)) {
      return null;
    }

    const imported = importedTok.value;
    let local = imported;

    i += 1;

    if (tokens[i]?.kind === 'identifier' && tokens[i].value === 'as') {
      const localTok = tokens[i + 1];

      if (!isIdentifierOrKeyword(localTok)) {
        return null;
      }

      local = localTok.value;
      i += 2;
    }

    bindings.push({ local, imported, typeOnly: stmtTypeOnly || itemTypeOnly });

    if (tokens[i]?.kind === 'punctuator' && tokens[i].value === ',') {
      i += 1;
    }
  }

  return null;
};

const parseNamedExportList = (
  tokens: Token[],
  openBraceIndex: number,
  stmtTypeOnly: boolean,
): { reExports: SourceReExport[]; closeBraceIndex: number } | null => {
  const reExports: SourceReExport[] = [];
  let i = openBraceIndex + 1;

  while (i < tokens.length) {
    const tok = tokens[i];

    if (tok.kind === 'punctuator' && tok.value === '}') {
      return { reExports, closeBraceIndex: i };
    }

    if (tok.kind === 'punctuator' && tok.value === ',') {
      i += 1;
      continue;
    }

    let itemTypeOnly = false;

    if (tok.kind === 'identifier' && tok.value === 'type') {
      const next = tokens[i + 1];
      const nextNext = tokens[i + 2];
      const isModifier =
        isNameToken(next) &&
        !(
          next.kind === 'identifier' &&
          next.value === 'as' &&
          !(nextNext?.kind === 'identifier' && nextNext.value === 'as')
        );

      if (isModifier) {
        itemTypeOnly = true;
        i += 1;
      }
    }

    const importedTok = tokens[i];

    if (!isNameToken(importedTok)) {
      return null;
    }

    const imported = importedTok.value;
    let exported = imported;

    i += 1;

    if (tokens[i]?.kind === 'identifier' && tokens[i].value === 'as') {
      const exportedTok = tokens[i + 1];

      if (!isNameToken(exportedTok)) {
        return null;
      }

      exported = exportedTok.value;
      i += 2;
    }

    reExports.push({ imported, exported, typeOnly: stmtTypeOnly || itemTypeOnly });

    if (tokens[i]?.kind === 'punctuator' && tokens[i].value === ',') {
      i += 1;
    }
  }

  return null;
};

/**
 * Extracts all static imports, re-exports, `require()` calls, and dynamic `import()` calls
 * from a tokenized TypeScript or JavaScript source file.
 *
 * @param tokens - Tokens produced by {@link tokenize}
 * @returns Ordered list of parsed imports with 1-based line numbers
 */
export const extractImportsFromTokens = (tokens: Token[]): SourceImport[] => {
  const imports: SourceImport[] = [];
  let braceDepth = 0;
  let ambientBraceDepth: number | null = null;
  let pendingAmbientBlock = false;
  let i = 0;

  while (i < tokens.length) {
    const tok = tokens[i];

    if (tok.kind === 'punctuator') {
      if (tok.value === '{') {
        braceDepth += 1;

        if (pendingAmbientBlock && ambientBraceDepth === null) {
          ambientBraceDepth = braceDepth;
          pendingAmbientBlock = false;
        }
      } else if (tok.value === '}') {
        if (ambientBraceDepth !== null && braceDepth === ambientBraceDepth) {
          ambientBraceDepth = null;
        }

        if (braceDepth > 0) {
          braceDepth -= 1;
        }
      } else if (tok.value === ';') {
        pendingAmbientBlock = false;
      }

      i += 1;
      continue;
    }

    const inAmbient = ambientBraceDepth !== null;

    if (
      braceDepth === 0 &&
      !inAmbient &&
      tok.kind === 'identifier' &&
      tok.value === 'declare' &&
      !isMemberAccess(tokens, i)
    ) {
      const next = tokens[i + 1];

      if (
        next?.kind === 'identifier' &&
        (next.value === 'module' || next.value === 'namespace' || next.value === 'global')
      ) {
        pendingAmbientBlock = true;
      }

      i += 1;
      continue;
    }

    if (tok.kind === 'identifier' && tok.value === 'import' && !isMemberAccess(tokens, i)) {
      const next = tokens[i + 1];

      if (next?.kind === 'punctuator' && next.value === '(') {
        const closeIndex = skipMatchingParen(tokens, i + 1);
        const arg = tokens[i + 2];
        const afterArg = tokens[i + 3];

        if (
          !inAmbient &&
          closeIndex !== -1 &&
          arg?.kind === 'string' &&
          (afterArg === tokens[closeIndex] || (afterArg?.kind === 'punctuator' && afterArg.value === ',')) &&
          !isTypeOnlyImportCall(tokens, i, closeIndex)
        ) {
          imports.push({
            specifier: arg.value,
            typeOnly: false,
            dynamic: true,
            line: tok.line,
            kind: 'dynamic',
            bindings: [],
          });
        }

        i += 1;
        continue;
      }

      if (braceDepth === 0 && next && !(next.kind === 'punctuator' && next.value === '.')) {
        let j = i + 1;
        let stmtTypeOnly = false;

        if (tokens[j]?.kind === 'identifier' && tokens[j].value === 'type') {
          const afterType = tokens[j + 1];

          if (
            afterType &&
            !(afterType.kind === 'identifier' && afterType.value === 'from') &&
            !(afterType.kind === 'punctuator' && afterType.value === ',')
          ) {
            stmtTypeOnly = true;
            j += 1;
          }
        }

        if (tokens[j]?.kind === 'string') {
          imports.push({
            specifier: tokens[j].value,
            typeOnly: stmtTypeOnly || inAmbient,
            dynamic: false,
            line: tok.line,
            kind: 'import',
            bindings: [],
          });
          i = j + 1;
          continue;
        }

        if (isIdentifierOrKeyword(tokens[j]) && tokens[j + 1]?.kind === 'punctuator' && tokens[j + 1].value === '=') {
          const localName = tokens[j].value;

          if (
            tokens[j + 2]?.kind === 'identifier' &&
            tokens[j + 2].value === 'require' &&
            tokens[j + 3]?.kind === 'punctuator' &&
            tokens[j + 3].value === '(' &&
            tokens[j + 4]?.kind === 'string' &&
            tokens[j + 5]?.kind === 'punctuator' &&
            tokens[j + 5].value === ')'
          ) {
            imports.push({
              specifier: tokens[j + 4].value,
              typeOnly: stmtTypeOnly || inAmbient,
              dynamic: false,
              line: tok.line,
              kind: 'require',
              bindings: [{ local: localName, imported: '*', typeOnly: stmtTypeOnly }],
            });
            i = j + 6;
            continue;
          }

          i = j + 2;
          continue;
        }

        const bindings: SourceImportBinding[] = [];
        let hasDefaultOrNamespace = false;
        let namedCount = 0;

        if (isIdentifierOrKeyword(tokens[j]) && tokens[j].value !== 'from') {
          bindings.push({ local: tokens[j].value, imported: 'default', typeOnly: stmtTypeOnly });
          hasDefaultOrNamespace = true;
          j += 1;

          if (tokens[j]?.kind === 'punctuator' && tokens[j].value === ',') {
            j += 1;
          }
        }

        if (
          tokens[j]?.kind === 'punctuator' &&
          tokens[j].value === '*' &&
          tokens[j + 1]?.kind === 'identifier' &&
          tokens[j + 1].value === 'as' &&
          isIdentifierOrKeyword(tokens[j + 2])
        ) {
          bindings.push({ local: tokens[j + 2].value, imported: '*', typeOnly: stmtTypeOnly });
          hasDefaultOrNamespace = true;
          j += 3;
        } else if (tokens[j]?.kind === 'punctuator' && tokens[j].value === '{') {
          const parsed = parseNamedImportList(tokens, j, stmtTypeOnly);

          if (parsed) {
            namedCount = parsed.bindings.length;
            bindings.push(...parsed.bindings);
            j = parsed.closeBraceIndex + 1;
          }
        }

        if (tokens[j]?.kind === 'identifier' && tokens[j].value === 'from' && tokens[j + 1]?.kind === 'string') {
          const allNamedTypeOnly = !hasDefaultOrNamespace && namedCount > 0 && bindings.every((b) => b.typeOnly);

          imports.push({
            specifier: tokens[j + 1].value,
            typeOnly: stmtTypeOnly || inAmbient || allNamedTypeOnly,
            dynamic: false,
            line: tok.line,
            kind: 'import',
            bindings,
          });
          i = j + 2;
          continue;
        }
      }
    }

    if (braceDepth === 0 && tok.kind === 'identifier' && tok.value === 'export' && !isMemberAccess(tokens, i)) {
      let j = i + 1;
      let stmtTypeOnly = false;

      if (tokens[j]?.kind === 'identifier' && tokens[j].value === 'type') {
        const afterType = tokens[j + 1];

        if (afterType?.kind === 'punctuator' && (afterType.value === '{' || afterType.value === '*')) {
          stmtTypeOnly = true;
          j += 1;
        }
      }

      if (tokens[j]?.kind === 'punctuator' && tokens[j].value === '*') {
        let reExports: readonly SourceReExport[] | '*' = '*';

        j += 1;

        if (tokens[j]?.kind === 'identifier' && tokens[j].value === 'as' && isIdentifierOrKeyword(tokens[j + 1])) {
          reExports = [{ imported: '*', exported: tokens[j + 1].value, typeOnly: stmtTypeOnly }];
          j += 2;
        }

        if (tokens[j]?.kind === 'identifier' && tokens[j].value === 'from' && tokens[j + 1]?.kind === 'string') {
          imports.push({
            specifier: tokens[j + 1].value,
            typeOnly: stmtTypeOnly || inAmbient,
            dynamic: false,
            line: tok.line,
            kind: 'export',
            bindings: [],
            reExports,
          });
          i = j + 2;
          continue;
        }
      } else if (tokens[j]?.kind === 'punctuator' && tokens[j].value === '{') {
        const parsed = parseNamedExportList(tokens, j, stmtTypeOnly);

        if (
          parsed &&
          tokens[parsed.closeBraceIndex + 1]?.kind === 'identifier' &&
          tokens[parsed.closeBraceIndex + 1].value === 'from' &&
          tokens[parsed.closeBraceIndex + 2]?.kind === 'string'
        ) {
          const allTypeOnly = parsed.reExports.length > 0 && parsed.reExports.every((entry) => entry.typeOnly);

          imports.push({
            specifier: tokens[parsed.closeBraceIndex + 2].value,
            typeOnly: stmtTypeOnly || inAmbient || allTypeOnly,
            dynamic: false,
            line: tok.line,
            kind: 'export',
            bindings: [],
            reExports: parsed.reExports,
          });
          i = parsed.closeBraceIndex + 3;
          continue;
        }
      }
    }

    if (
      !inAmbient &&
      tok.kind === 'identifier' &&
      tok.value === 'require' &&
      !isMemberAccess(tokens, i) &&
      !(
        i > 0 &&
        tokens[i - 1].kind === 'identifier' &&
        (tokens[i - 1].value === 'function' || tokens[i - 1].value === 'class')
      ) &&
      tokens[i + 1]?.kind === 'punctuator' &&
      tokens[i + 1].value === '(' &&
      tokens[i + 2]?.kind === 'string' &&
      tokens[i + 3]?.kind === 'punctuator' &&
      tokens[i + 3].value === ')'
    ) {
      imports.push({
        specifier: tokens[i + 2].value,
        typeOnly: false,
        dynamic: false,
        line: tok.line,
        kind: 'require',
        bindings: [],
      });
      i += 4;
      continue;
    }

    i += 1;
  }

  return imports;
};

const findSpecifierLine = (
  lines: string[],
  specifier: string,
  startLineIndex: number,
  requireCall: boolean,
): number | null => {
  const quoted = [`'${specifier}'`, `"${specifier}"`, `\`${specifier}\``];

  const matchesLine = (lineText: string): boolean => {
    if (!quoted.some((q) => lineText.includes(q))) {
      return false;
    }

    if (requireCall && !lineText.includes('require')) {
      return false;
    }

    return true;
  };

  for (let idx = startLineIndex; idx < lines.length; idx += 1) {
    if (matchesLine(lines[idx])) {
      return idx + 1;
    }
  }

  return null;
};

const extractImportsFromJsx = (source: string, loader: 'tsx' | 'jsx'): SourceImport[] => {
  const transpiler = new Bun.Transpiler({
    loader,
    tsconfig: JSON.stringify({ compilerOptions: { verbatimModuleSyntax: true } }),
  });

  const scanned = transpiler.scanImports(source);
  const lines = source.split(/\r\n|\n|\r/);
  const result: SourceImport[] = [];
  let cursor = 0;

  for (const entry of scanned) {
    const isRequire = entry.kind === 'require-call' || entry.kind === 'require-resolve';
    const line = findSpecifierLine(lines, entry.path, cursor, isRequire);

    if (line === null) {
      continue;
    }

    cursor = line;

    const kind: SourceImport['kind'] = entry.kind === 'dynamic-import' ? 'dynamic' : isRequire ? 'require' : 'import';

    result.push({
      specifier: entry.path,
      typeOnly: false,
      dynamic: entry.kind === 'dynamic-import',
      line,
      kind,
      bindings: [],
    });
  }

  const typeImportPattern = /^\s*(?:import|export)\s+type\b[^'"`]*(['"`])([^'"`]+)\1/;

  for (let idx = 0; idx < lines.length; idx += 1) {
    const match = typeImportPattern.exec(lines[idx]);

    if (match) {
      const lineNumber = idx + 1;
      const specifier = match[2];
      const alreadyRecorded = result.some((item) => item.line === lineNumber && item.specifier === specifier);

      if (!alreadyRecorded) {
        result.push({
          specifier,
          typeOnly: true,
          dynamic: false,
          line: lineNumber,
          kind: lines[idx].trimStart().startsWith('export') ? 'export' : 'import',
          bindings: [],
        });
      }
    }
  }

  return result.sort((a, b) => a.line - b.line);
};

/**
 * Extracts imports from a source file. Uses the tokenizer for `.ts`/`.js`/`.mjs`/`.cjs`
 * and `Bun.Transpiler` with line lookup for `.tsx`/`.jsx`.
 *
 * @param source - File text
 * @param filePath - File path used to select `.tsx`/`.jsx` vs `.ts`/`.js` handling
 * @returns Ordered list of parsed imports
 */
export const extractImports = (source: string, filePath = 'file.ts'): SourceImport[] => {
  if (filePath.endsWith('.tsx')) {
    return extractImportsFromJsx(source, 'tsx');
  }

  if (filePath.endsWith('.jsx')) {
    return extractImportsFromJsx(source, 'jsx');
  }

  return extractImportsFromTokens(tokenize(source));
};
