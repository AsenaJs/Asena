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
  type SourceClassOutline,
  type SourceDecorator,
  type SourceMember,
  type SourceNewExpression,
} from './outline';

/** Parsed static information for a single source file. */
export interface ParsedSourceFile {
  isJsx: boolean;
  lines: number;
  tokens: readonly Token[];
  imports: readonly SourceImport[];
  classes: readonly SourceClassOutline[];
}

/**
 * Parses a source file once into line count, tokens (empty for `.tsx`/`.jsx`),
 * imports, and class outlines.
 *
 * @param source - Source text
 * @param filePath - File path used to distinguish `.tsx`/`.jsx` from `.ts`/`.js`
 * @returns Parsed source file representation
 */
export const parseSourceFile = (source: string, filePath = 'file.ts'): ParsedSourceFile => {
  const isJsx = filePath.endsWith('.tsx') || filePath.endsWith('.jsx');
  const lines = countLines(source);

  if (isJsx) {
    return {
      isJsx: true,
      lines,
      tokens: [],
      imports: extractImports(source, filePath),
      classes: extractClassOutlines(source, filePath),
    };
  }

  const tokens = tokenize(source);

  return {
    isJsx: false,
    lines,
    tokens,
    imports: extractImportsFromTokens(tokens),
    classes: extractClassOutlinesFromTokens(tokens),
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
