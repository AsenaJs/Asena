import { countLines, tokenize, type Token, type TokenKind } from './tokenizer';
import {
  extractImports,
  extractImportsFromTokens,
  type SourceImport,
  type SourceImportBinding,
  type SourceReExport,
} from './imports';
import {
  extractClassOutlines,
  extractClassOutlinesFromTokens,
  findNewExpressions,
  findTokenSequenceLines,
  readMemberAccess,
  skipBalanced,
  usesInstanceField,
  type SourceClassOutline,
  type SourceDecorator,
  type SourceMember,
  type SourceNewExpression,
} from './outline';

/** Parsed static information for a single source file. */
export interface ParsedSourceFile {
  isJsx: boolean;
  lines: number;
  /**
   * For `.tsx`/`.jsx` these are the tokens of the transpiled code: their positions do not match the
   * source, and imports the file never uses as a value are gone.
   */
  tokens: readonly Token[];
  imports: readonly SourceImport[];
  classes: readonly SourceClassOutline[];
  /** Original text of a `.tsx`/`.jsx` file, `null` otherwise. */
  jsxSource: string | null;
}

const tokenizeJsx = (source: string, loader: 'tsx' | 'jsx'): Token[] =>
  tokenize(
    new Bun.Transpiler({
      loader,
      deadCodeElimination: false,
      trimUnusedImports: true,
      define: { 'process.env.NODE_ENV': 'process.env.NODE_ENV' },
      tsconfig: JSON.stringify({ compilerOptions: { experimentalDecorators: true } }),
    }).transformSync(source),
  );

const DECORATE_HELPER = '__legacyDecorateClassTS';

const findDecorateCallEnd = (tokens: readonly Token[], start: number, className: string): number | null => {
  const callee = tokens[start]?.value === className && tokens[start + 1]?.value === '=' ? start + 2 : start;

  if (!tokens[callee]?.value.startsWith(DECORATE_HELPER)) {
    return null;
  }

  return skipBalanced(tokens, callee + 1, '(', ')');
};

const withTranspiledRanges = (classes: readonly SourceClassOutline[], tokens: Token[]): SourceClassOutline[] => {
  const transpiled = extractClassOutlinesFromTokens(tokens);

  return classes.map((outline) => {
    const match = transpiled.find(({ name }) => name === outline.name);

    if (!match) {
      return outline;
    }

    let { endTokenIndex } = match;
    let next = endTokenIndex + 1;

    while (next < tokens.length) {
      const callEnd = tokens[next].value === ';' ? next : findDecorateCallEnd(tokens, next, outline.name);

      if (callEnd === null) {
        break;
      }

      endTokenIndex = callEnd;
      next = callEnd + 1;
    }

    return { ...outline, startTokenIndex: match.startTokenIndex, endTokenIndex };
  });
};

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const findSourceLines = (source: string, words: readonly string[], separator: string, count: number) => {
  const pattern = new RegExp(`(?<![\\w$.])${words.map(escapeRegExp).join(separator)}(?![\\w$])`, 'g');
  const lines = [...source.matchAll(pattern)].map((match) => countLines(source.slice(0, match.index + 1)));

  return lines.length === count ? lines : new Array<null>(count).fill(null);
};

/**
 * Finds where a file references `name`. A `.tsx`/`.jsx` match carries `null` when its source line
 * cannot be told apart from comments or text.
 *
 * @param parsed - Parsed source file
 * @param name - Reference expression such as `'process.env'`
 * @returns One entry per reference
 */
export const findReferenceLines = (parsed: ParsedSourceFile, name: string): (number | null)[] => {
  const lines = findTokenSequenceLines(parsed.tokens, name);

  return parsed.jsxSource === null
    ? lines
    : findSourceLines(parsed.jsxSource, name.split('.'), '\\s*\\.\\s*', lines.length);
};

/**
 * Finds `new X()` expressions of a file, with the same line rule as {@link findReferenceLines}.
 *
 * @param parsed - Parsed source file
 * @returns One entry per expression
 */
export const findConstructions = (
  parsed: ParsedSourceFile,
): { name: string; qualifier: string | null; line: number | null }[] => {
  const expressions = findNewExpressions(parsed.tokens);
  const { jsxSource } = parsed;

  if (jsxSource === null) {
    return expressions;
  }

  const taken = new Map<string, number>();

  return expressions.map(({ name, qualifier }) => {
    const target = qualifier === null ? name : `${qualifier}.${name}`;
    const index = taken.get(target) ?? 0;
    const count = expressions.filter((other) => other.name === name && other.qualifier === qualifier).length;

    taken.set(target, index + 1);

    return { name, qualifier, line: findSourceLines(jsxSource, ['new', target], '\\s+', count)[index] };
  });
};

/**
 * Parses a source file once into line count, tokens, imports, and class outlines.
 *
 * @param source - Source text
 * @param filePath - File path used to distinguish `.tsx`/`.jsx` from `.ts`/`.js`
 * @returns Parsed source file representation
 */
export const parseSourceFile = (source: string, filePath = 'file.ts'): ParsedSourceFile => {
  const isJsx = filePath.endsWith('.tsx') || filePath.endsWith('.jsx');
  const lines = countLines(source);

  if (isJsx) {
    const tokens = tokenizeJsx(source, filePath.endsWith('.tsx') ? 'tsx' : 'jsx');
    const transpiledImports = extractImportsFromTokens(tokens);

    return {
      isJsx: true,
      lines,
      tokens,
      imports: extractImports(source, filePath).map((imp) =>
        imp.typeOnly || imp.kind !== 'import'
          ? imp
          : {
              ...imp,
              bindings: transpiledImports.filter((t) => t.specifier === imp.specifier).flatMap((t) => t.bindings),
            },
      ),
      classes: withTranspiledRanges(extractClassOutlines(source, filePath), tokens),
      jsxSource: source,
    };
  }

  const tokens = tokenize(source);

  return {
    isJsx: false,
    lines,
    tokens,
    imports: extractImportsFromTokens(tokens),
    classes: extractClassOutlinesFromTokens(tokens),
    jsxSource: null,
  };
};

export {
  countLines,
  tokenize,
  extractImports,
  extractImportsFromTokens,
  extractClassOutlines,
  extractClassOutlinesFromTokens,
  findTokenSequenceLines,
  findNewExpressions,
  readMemberAccess,
  usesInstanceField,
};

export type {
  Token,
  TokenKind,
  SourceImport,
  SourceImportBinding,
  SourceReExport,
  SourceClassOutline,
  SourceDecorator,
  SourceMember,
  SourceNewExpression,
};
