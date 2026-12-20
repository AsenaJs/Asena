/** Kind of lexical token produced by {@link tokenize}. */
export type TokenKind =
  'identifier' | 'string' | 'number' | 'regex' | 'punctuator' | 'template_head' | 'template_middle' | 'template_tail';

/** A single source token with 1-based line numbers and UTF-16 offsets. */
export interface Token {
  kind: TokenKind;
  value: string;
  line: number;
  lineEnd: number;
  start: number;
  end: number;
  isTemplate?: boolean;
}

const CONTROL_KEYWORDS = new Set(['if', 'while', 'for', 'with']);

const REGEX_PRECEDING_KEYWORDS = new Set([
  'return',
  'case',
  'throw',
  'else',
  'do',
  'yield',
  'await',
  'typeof',
  'void',
  'delete',
  'in',
  'instanceof',
  'of',
  'new',
  'export',
  'default',
  'extends',
]);

const THREE_CHAR_PUNCTUATORS = new Set(['===', '!==', '...', '>>>', '<<=', '>>=', '**=', '&&=', '||=', '??=']);

const TWO_CHAR_PUNCTUATORS = new Set([
  '==',
  '!=',
  '<=',
  '>=',
  '=>',
  '++',
  '--',
  '<<',
  '>>',
  '&&',
  '||',
  '??',
  '?.',
  '**',
  '+=',
  '-=',
  '*=',
  '/=',
  '%=',
  '&=',
  '|=',
  '^=',
]);

const isLineTerminator = (code: number): boolean => code === 10 || code === 13 || code === 0x2028 || code === 0x2029;

const isWhitespace = (code: number): boolean =>
  code === 32 ||
  code === 9 ||
  code === 11 ||
  code === 12 ||
  code === 0xa0 ||
  code === 0xfeff ||
  code === 0x1680 ||
  (code >= 0x2000 && code <= 0x200a) ||
  code === 0x202f ||
  code === 0x205f ||
  code === 0x3000;

const isDigit = (code: number): boolean => code >= 48 && code <= 57;

const isHexDigit = (code: number): boolean =>
  isDigit(code) || (code >= 65 && code <= 70) || (code >= 97 && code <= 102);

const isAsciiLetter = (code: number): boolean => (code >= 65 && code <= 90) || (code >= 97 && code <= 122);

const isIdentifierStart = (code: number): boolean =>
  isAsciiLetter(code) || code === 95 || code === 36 || (code >= 128 && !isWhitespace(code) && !isLineTerminator(code));

const isIdentifierPart = (code: number): boolean => isIdentifierStart(code) || isDigit(code);

const canStartRegex = (tokens: Token[], lastClosedParenKind: 'control' | 'normal' | null): boolean => {
  if (tokens.length === 0) {
    return true;
  }

  const prev = tokens[tokens.length - 1];
  const prevPrev = tokens.length >= 2 ? tokens[tokens.length - 2] : undefined;

  if (prev.kind === 'punctuator') {
    if (prev.value === ')') {
      return lastClosedParenKind === 'control';
    }

    if (prev.value === ']' || prev.value === '++' || prev.value === '--') {
      return false;
    }

    return true;
  }

  if (prev.kind === 'identifier') {
    if (prevPrev?.kind === 'punctuator' && (prevPrev.value === '.' || prevPrev.value === '?.')) {
      return false;
    }

    return REGEX_PRECEDING_KEYWORDS.has(prev.value);
  }

  if (prev.kind === 'template_head' || prev.kind === 'template_middle') {
    return true;
  }

  return false;
};

interface ReadEscapeResult {
  char: string;
  nextIndex: number;
  lineIncrement: number;
}

const readEscapeSequence = (source: string, index: number): ReadEscapeResult => {
  const len = source.length;

  if (index >= len) {
    return { char: '', nextIndex: index, lineIncrement: 0 };
  }

  const ch = source[index];
  const code = source.charCodeAt(index);

  if (code === 13) {
    const nextIndex = index + 1 < len && source.charCodeAt(index + 1) === 10 ? index + 2 : index + 1;

    return { char: '', nextIndex, lineIncrement: 1 };
  }

  if (isLineTerminator(code)) {
    return { char: '', nextIndex: index + 1, lineIncrement: 1 };
  }

  switch (ch) {
    case 'n':
      return { char: '\n', nextIndex: index + 1, lineIncrement: 0 };
    case 'r':
      return { char: '\r', nextIndex: index + 1, lineIncrement: 0 };
    case 't':
      return { char: '\t', nextIndex: index + 1, lineIncrement: 0 };
    case 'b':
      return { char: '\b', nextIndex: index + 1, lineIncrement: 0 };
    case 'f':
      return { char: '\f', nextIndex: index + 1, lineIncrement: 0 };
    case 'v':
      return { char: '\v', nextIndex: index + 1, lineIncrement: 0 };
    case '0':
      return { char: '\0', nextIndex: index + 1, lineIncrement: 0 };
    case 'x': {
      const hex = source.slice(index + 1, index + 3);

      if (hex.length === 2 && isHexDigit(hex.charCodeAt(0)) && isHexDigit(hex.charCodeAt(1))) {
        return { char: String.fromCharCode(parseInt(hex, 16)), nextIndex: index + 3, lineIncrement: 0 };
      }

      return { char: 'x', nextIndex: index + 1, lineIncrement: 0 };
    }
    case 'u': {
      if (source[index + 1] === '{') {
        const close = source.indexOf('}', index + 2);

        if (close !== -1) {
          const hex = source.slice(index + 2, close);
          const cp = parseInt(hex, 16);

          if (!Number.isNaN(cp) && cp <= 0x10ffff) {
            return { char: String.fromCodePoint(cp), nextIndex: close + 1, lineIncrement: 0 };
          }
        }
      } else {
        const hex = source.slice(index + 1, index + 5);

        if (hex.length === 4 && [...hex].every((c) => isHexDigit(c.charCodeAt(0)))) {
          return { char: String.fromCharCode(parseInt(hex, 16)), nextIndex: index + 5, lineIncrement: 0 };
        }
      }

      return { char: 'u', nextIndex: index + 1, lineIncrement: 0 };
    }
    default:
      return { char: ch, nextIndex: index + 1, lineIncrement: 0 };
  }
};

/**
 * Lexes TypeScript or JavaScript source into tokens, skipping comments and shebangs
 * while tracking line numbers, nested template literals, and regex literals.
 *
 * @param source - Source text to tokenize
 * @returns Ordered list of tokens
 */
export const tokenize = (source: string): Token[] => {
  const tokens: Token[] = [];
  const len = source.length;
  let i = 0;
  let line = 1;

  const braceStack: ('brace' | 'template')[] = [];
  const parenStack: ('control' | 'normal')[] = [];
  let lastClosedParenKind: 'control' | 'normal' | null = null;

  const advanceLineBreak = (): void => {
    const code = source.charCodeAt(i);

    if (code === 13 && i + 1 < len && source.charCodeAt(i + 1) === 10) {
      i += 2;
    } else {
      i += 1;
    }

    line += 1;
  };

  const scanTemplateChunk = (startOffset: number, startLine: number, isHead: boolean): void => {
    let value = '';

    while (i < len) {
      const ch = source[i];
      const code = source.charCodeAt(i);

      if (ch === '`') {
        i += 1;
        tokens.push({
          kind: isHead ? 'string' : 'template_tail',
          value,
          line: startLine,
          lineEnd: line,
          start: startOffset,
          end: i,
          ...(isHead ? { isTemplate: true } : {}),
        });
        return;
      }

      if (ch === '$' && i + 1 < len && source[i + 1] === '{') {
        i += 2;
        braceStack.push('template');
        tokens.push({
          kind: isHead ? 'template_head' : 'template_middle',
          value,
          line: startLine,
          lineEnd: line,
          start: startOffset,
          end: i,
        });
        return;
      }

      if (ch === '\\') {
        const escaped = readEscapeSequence(source, i + 1);

        value += escaped.char;
        i = escaped.nextIndex;
        line += escaped.lineIncrement;
        continue;
      }

      if (isLineTerminator(code)) {
        value += '\n';
        advanceLineBreak();
        continue;
      }

      value += ch;
      i += 1;
    }

    tokens.push({
      kind: isHead ? 'string' : 'template_tail',
      value,
      line: startLine,
      lineEnd: line,
      start: startOffset,
      end: i,
      ...(isHead ? { isTemplate: true } : {}),
    });
  };

  if (source.startsWith('#!')) {
    i = 2;

    while (i < len && !isLineTerminator(source.charCodeAt(i))) {
      i += 1;
    }
  }

  while (i < len) {
    const code = source.charCodeAt(i);

    if (isLineTerminator(code)) {
      advanceLineBreak();
      continue;
    }

    if (isWhitespace(code)) {
      i += 1;
      continue;
    }

    const ch = source[i];

    if (ch === '/' && i + 1 < len) {
      const next = source[i + 1];

      if (next === '/') {
        i += 2;

        while (i < len && !isLineTerminator(source.charCodeAt(i))) {
          i += 1;
        }

        continue;
      }

      if (next === '*') {
        i += 2;

        while (i < len) {
          if (source[i] === '*' && i + 1 < len && source[i + 1] === '/') {
            i += 2;
            break;
          }

          if (isLineTerminator(source.charCodeAt(i))) {
            advanceLineBreak();
          } else {
            i += 1;
          }
        }

        continue;
      }
    }

    const start = i;
    const startLine = line;

    if (ch === '"' || ch === "'") {
      const quote = ch;
      let value = '';

      i += 1;

      while (i < len) {
        const cur = source[i];
        const curCode = source.charCodeAt(i);

        if (cur === quote) {
          i += 1;
          break;
        }

        if (cur === '\\') {
          const escaped = readEscapeSequence(source, i + 1);

          value += escaped.char;
          i = escaped.nextIndex;
          line += escaped.lineIncrement;
          continue;
        }

        if (curCode === 10 || curCode === 13) {
          break;
        }

        value += cur;
        i += 1;
      }

      tokens.push({ kind: 'string', value, line: startLine, lineEnd: line, start, end: i });
      continue;
    }

    if (ch === '`') {
      i += 1;
      scanTemplateChunk(start, startLine, true);
      continue;
    }

    if (ch === '}' && braceStack.length > 0 && braceStack[braceStack.length - 1] === 'template') {
      braceStack.pop();
      i += 1;
      scanTemplateChunk(start, startLine, false);
      continue;
    }

    if (ch === '/' && canStartRegex(tokens, lastClosedParenKind)) {
      let j = i + 1;
      let inClass = false;
      let closed = false;

      while (j < len) {
        const rc = source[j];
        const rCode = source.charCodeAt(j);

        if (isLineTerminator(rCode)) {
          break;
        }

        if (rc === '\\') {
          j += 2;
          continue;
        }

        if (rc === '[') {
          inClass = true;
          j += 1;
          continue;
        }

        if (rc === ']' && inClass) {
          inClass = false;
          j += 1;
          continue;
        }

        if (rc === '/' && !inClass) {
          j += 1;
          closed = true;
          break;
        }

        j += 1;
      }

      if (closed) {
        while (j < len && isAsciiLetter(source.charCodeAt(j))) {
          j += 1;
        }

        const value = source.slice(start, j);

        i = j;
        tokens.push({ kind: 'regex', value, line: startLine, lineEnd: line, start, end: i });
        continue;
      }
    }

    if (isDigit(code) || (ch === '.' && i + 1 < len && isDigit(source.charCodeAt(i + 1)))) {
      if (ch === '0' && i + 1 < len) {
        const prefix = source[i + 1];

        if (prefix === 'x' || prefix === 'X') {
          i += 2;

          while (i < len && (isHexDigit(source.charCodeAt(i)) || source[i] === '_')) {
            i += 1;
          }

          if (i < len && source[i] === 'n') {
            i += 1;
          }

          tokens.push({ kind: 'number', value: source.slice(start, i), line: startLine, lineEnd: line, start, end: i });
          continue;
        }

        if (prefix === 'b' || prefix === 'B' || prefix === 'o' || prefix === 'O') {
          i += 2;

          while (i < len && (isDigit(source.charCodeAt(i)) || source[i] === '_')) {
            i += 1;
          }

          if (i < len && source[i] === 'n') {
            i += 1;
          }

          tokens.push({ kind: 'number', value: source.slice(start, i), line: startLine, lineEnd: line, start, end: i });
          continue;
        }
      }

      while (i < len && (isDigit(source.charCodeAt(i)) || source[i] === '_')) {
        i += 1;
      }

      if (i < len && source[i] === '.' && source[i + 1] !== '.') {
        i += 1;

        while (i < len && (isDigit(source.charCodeAt(i)) || source[i] === '_')) {
          i += 1;
        }
      }

      if (i < len && (source[i] === 'e' || source[i] === 'E')) {
        i += 1;

        if (i < len && (source[i] === '+' || source[i] === '-')) {
          i += 1;
        }

        while (i < len && (isDigit(source.charCodeAt(i)) || source[i] === '_')) {
          i += 1;
        }
      }

      if (i < len && source[i] === 'n') {
        i += 1;
      }

      tokens.push({ kind: 'number', value: source.slice(start, i), line: startLine, lineEnd: line, start, end: i });
      continue;
    }

    if (isIdentifierStart(code)) {
      i += 1;

      while (i < len && isIdentifierPart(source.charCodeAt(i))) {
        i += 1;
      }

      tokens.push({
        kind: 'identifier',
        value: source.slice(start, i),
        line: startLine,
        lineEnd: line,
        start,
        end: i,
      });
      continue;
    }

    const four = source.slice(i, i + 4);

    if (four === '>>>=') {
      i += 4;
      tokens.push({ kind: 'punctuator', value: four, line: startLine, lineEnd: line, start, end: i });
      continue;
    }

    const three = source.slice(i, i + 3);

    if (THREE_CHAR_PUNCTUATORS.has(three)) {
      i += 3;
      tokens.push({ kind: 'punctuator', value: three, line: startLine, lineEnd: line, start, end: i });
      continue;
    }

    const two = source.slice(i, i + 2);

    if (TWO_CHAR_PUNCTUATORS.has(two)) {
      if (two === '?.' && i + 2 < len && isDigit(source.charCodeAt(i + 2))) {
        i += 1;
        tokens.push({ kind: 'punctuator', value: '?', line: startLine, lineEnd: line, start, end: i });
        continue;
      }

      i += 2;
      tokens.push({ kind: 'punctuator', value: two, line: startLine, lineEnd: line, start, end: i });
      continue;
    }

    if (ch === '{') {
      braceStack.push('brace');
    } else if (ch === '}') {
      if (braceStack.length > 0) {
        braceStack.pop();
      }
    } else if (ch === '(') {
      const prev = tokens.length > 0 ? tokens[tokens.length - 1] : undefined;
      const prevPrev = tokens.length >= 2 ? tokens[tokens.length - 2] : undefined;
      const isControl =
        prev?.kind === 'identifier' &&
        CONTROL_KEYWORDS.has(prev.value) &&
        prevPrev?.value !== '.' &&
        prevPrev?.value !== '?.';

      parenStack.push(isControl ? 'control' : 'normal');
    } else if (ch === ')') {
      lastClosedParenKind = parenStack.pop() ?? null;
    }

    i += 1;
    tokens.push({ kind: 'punctuator', value: ch, line: startLine, lineEnd: line, start, end: i });
  }

  return tokens;
};

/**
 * Counts the number of lines in a source string.
 *
 * @param source - Source text
 * @returns Line count (0 for empty string)
 */
export const countLines = (source: string): number => {
  if (source.length === 0) {
    return 0;
  }

  let count = 1;

  for (let i = 0; i < source.length; i += 1) {
    const code = source.charCodeAt(i);

    if (code === 13) {
      if (i + 1 < source.length && source.charCodeAt(i + 1) === 10) {
        i += 1;
      }

      count += 1;
    } else if (code === 10) {
      count += 1;
    }
  }

  return count;
};
