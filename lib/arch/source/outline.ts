import { tokenize, type Token } from './tokenizer';

/** A decorator parsed from source before a class or class member. */
export interface SourceDecorator {
  name: string;
  line: number;
}

/** A member declared inside a class body. */
export interface SourceMember {
  name: string;
  kind: 'field' | 'method' | 'getter' | 'setter' | 'constructor';
  line: number | null;
  decorators: readonly SourceDecorator[];
  isStatic: boolean;
  startTokenIndex: number;
  endTokenIndex: number;
}

/** Outline of a class declaration in a source file. */
export interface SourceClassOutline {
  name: string;
  line: number | null;
  startTokenIndex: number;
  endTokenIndex: number;
  bodyStartTokenIndex: number;
  bodyEndTokenIndex: number;
  exported: boolean;
  isDefaultExport: boolean;
  decorators: readonly SourceDecorator[];
  members: readonly SourceMember[];
  extendsName: string | null;
}

/** A `new Target(...)` expression found in source. */
export interface SourceNewExpression {
  name: string;
  qualifier: string | null;
  line: number;
}

const MEMBER_MODIFIERS = new Set([
  'public',
  'private',
  'protected',
  'readonly',
  'static',
  'abstract',
  'override',
  'async',
  'declare',
  'accessor',
]);

const CONTINUATION_PUNCTUATORS = new Set([
  ':',
  '=',
  '|',
  '&',
  ',',
  '+',
  '-',
  '*',
  '/',
  '%',
  '?',
  '.',
  '?.',
  '=>',
  '<',
  '(',
  '[',
  '{',
  '&&',
  '||',
  '??',
]);

const NON_TERMINATING_KEYWORDS = new Set([
  'extends',
  'infer',
  'keyof',
  'typeof',
  'readonly',
  'as',
  'satisfies',
  'is',
  'in',
  'instanceof',
  'new',
  'await',
  'return',
]);

/**
 * Finds the bracket that closes the one at `openIndex`.
 *
 * @param tokens - File tokens
 * @param openIndex - Index of the opening bracket
 * @param openChar - Opening bracket
 * @param closeChar - Closing bracket
 * @returns Index of the closing bracket, or of the last token when it is missing
 */
export const skipBalanced = (
  tokens: readonly Token[],
  openIndex: number,
  openChar: string,
  closeChar: string,
): number => {
  let depth = 0;

  for (let i = openIndex; i < tokens.length; i += 1) {
    const tok = tokens[i];

    if (tok.kind === 'punctuator') {
      if (tok.value === openChar) {
        depth += 1;
      } else if (tok.value === closeChar) {
        depth -= 1;

        if (depth === 0) {
          return i;
        }
      }
    }
  }

  return tokens.length - 1;
};

const skipAngleBrackets = (tokens: Token[], openIndex: number): number => {
  let depth = 0;

  for (let i = openIndex; i < tokens.length; i += 1) {
    const tok = tokens[i];

    if (tok.kind === 'punctuator') {
      if (tok.value === '<') {
        depth += 1;
      } else if (tok.value === '>') {
        depth -= 1;

        if (depth === 0) {
          return i;
        }
      } else if (tok.value === '>>') {
        depth -= 2;

        if (depth <= 0) {
          return i;
        }
      } else if (tok.value === '>>>') {
        depth -= 3;

        if (depth <= 0) {
          return i;
        }
      }
    }
  }

  return openIndex;
};

const isPunctuator = (token: Token | undefined, ...values: string[]): boolean =>
  token?.kind === 'punctuator' && values.includes(token.value);

const startsObjectType = (tokens: readonly Token[], braceIndex: number): boolean => {
  const prev = tokens[braceIndex - 1];

  return (
    isPunctuator(prev, ':', '|', '&', '=>', '?') ||
    (prev.kind === 'identifier' && (prev.value === 'is' || prev.value === 'extends'))
  );
};

const parseDecorator = (tokens: Token[], atIndex: number): { decorator: SourceDecorator; nextIndex: number } | null => {
  const startTok = tokens[atIndex];
  let i = atIndex + 1;

  if (i >= tokens.length || tokens[i].kind !== 'identifier') {
    return null;
  }

  let name = tokens[i].value;

  i += 1;

  while (
    i + 1 < tokens.length &&
    tokens[i].kind === 'punctuator' &&
    tokens[i].value === '.' &&
    tokens[i + 1].kind === 'identifier'
  ) {
    name += `.${tokens[i + 1].value}`;
    i += 2;
  }

  if (i < tokens.length && tokens[i].kind === 'punctuator' && tokens[i].value === '(') {
    i = skipBalanced(tokens, i, '(', ')') + 1;
  }

  return {
    decorator: { name, line: startTok.line },
    nextIndex: i,
  };
};

const parseClassMembers = (tokens: Token[], bodyOpenIndex: number, bodyCloseIndex: number): SourceMember[] => {
  const members: SourceMember[] = [];
  let i = bodyOpenIndex + 1;

  while (i < bodyCloseIndex) {
    const startTok = tokens[i];

    if (startTok.kind === 'punctuator' && startTok.value === ';') {
      i += 1;
      continue;
    }

    const memberStartIndex = i;
    const decorators: SourceDecorator[] = [];

    while (i < bodyCloseIndex && tokens[i].kind === 'punctuator' && tokens[i].value === '@') {
      const parsed = parseDecorator(tokens, i);

      if (!parsed) {
        i += 1;
        break;
      }

      decorators.push(parsed.decorator);
      i = parsed.nextIndex;
    }

    if (i >= bodyCloseIndex) {
      break;
    }

    let isStatic = false;
    let isGetter = false;
    let isSetter = false;

    while (i < bodyCloseIndex && tokens[i].kind === 'identifier') {
      const val = tokens[i].value;

      if (val === 'static' && tokens[i + 1]?.kind === 'punctuator' && tokens[i + 1].value === '{') {
        i = skipBalanced(tokens, i + 1, '{', '}') + 1;
        isStatic = false;
        break;
      }

      if (MEMBER_MODIFIERS.has(val)) {
        const next = tokens[i + 1];
        const nextIsDelimiter =
          next?.kind === 'punctuator' &&
          (next.value === '(' ||
            next.value === ':' ||
            next.value === '=' ||
            next.value === ';' ||
            next.value === '?' ||
            next.value === '!');

        if (nextIsDelimiter) {
          break;
        }

        if (val === 'static') {
          isStatic = true;
        }

        i += 1;
        continue;
      }

      if ((val === 'get' || val === 'set') && i + 1 < bodyCloseIndex) {
        const next = tokens[i + 1];
        const nextIsName =
          next.kind === 'identifier' ||
          next.kind === 'string' ||
          (next.kind === 'punctuator' && (next.value === '[' || next.value === '#'));

        if (nextIsName) {
          isGetter = val === 'get';
          isSetter = val === 'set';
          i += 1;
          continue;
        }
      }

      break;
    }

    if (i >= bodyCloseIndex) {
      break;
    }

    if (tokens[i].kind === 'punctuator' && tokens[i].value === ';') {
      i += 1;
      continue;
    }

    if (tokens[i].kind === 'punctuator' && tokens[i].value === '*') {
      i += 1;
    }

    let memberName: string | null = null;
    let memberLine: number | null;

    if (
      tokens[i].kind === 'punctuator' &&
      tokens[i].value === '#' &&
      i + 1 < bodyCloseIndex &&
      tokens[i + 1].kind === 'identifier'
    ) {
      memberName = `#${tokens[i + 1].value}`;
      memberLine = tokens[i].line;
      i += 2;
    } else if (tokens[i].kind === 'identifier' || tokens[i].kind === 'string') {
      memberName = tokens[i].value;
      memberLine = tokens[i].line;
      i += 1;
    } else if (tokens[i].kind === 'punctuator' && tokens[i].value === '[') {
      const closeBracket = skipBalanced(tokens, i, '[', ']');

      memberLine = tokens[i].line;
      i = closeBracket + 1;
    } else {
      i += 1;
      continue;
    }

    if (i < bodyCloseIndex && tokens[i].kind === 'punctuator' && (tokens[i].value === '?' || tokens[i].value === '!')) {
      i += 1;
    }

    const nextTok = tokens[i];
    const isMethodLike =
      isGetter ||
      isSetter ||
      memberName === 'constructor' ||
      (nextTok?.kind === 'punctuator' && (nextTok.value === '(' || nextTok.value === '<'));

    let kind: SourceMember['kind'];

    if (memberName === 'constructor') {
      kind = 'constructor';
    } else if (isGetter) {
      kind = 'getter';
    } else if (isSetter) {
      kind = 'setter';
    } else if (isMethodLike) {
      kind = 'method';
    } else {
      kind = 'field';
    }

    if (isMethodLike) {
      if (i < bodyCloseIndex && tokens[i].kind === 'punctuator' && tokens[i].value === '<') {
        i = skipAngleBrackets(tokens, i) + 1;
      }

      if (i < bodyCloseIndex && tokens[i].kind === 'punctuator' && tokens[i].value === '(') {
        i = skipBalanced(tokens, i, '(', ')') + 1;
      }

      let parenDepth = 0;
      let bracketDepth = 0;

      while (i < bodyCloseIndex) {
        const cur = tokens[i];

        if (cur.kind === 'punctuator') {
          if (cur.value === '(') {
            parenDepth += 1;
          } else if (cur.value === ')') {
            parenDepth -= 1;
          } else if (cur.value === '[') {
            bracketDepth += 1;
          } else if (cur.value === ']') {
            bracketDepth -= 1;
          } else if (parenDepth === 0 && bracketDepth === 0) {
            if (cur.value === '<') {
              i = skipAngleBrackets(tokens, i) + 1;
              continue;
            }

            if (cur.value === '{') {
              const isType = startsObjectType(tokens, i);

              i = skipBalanced(tokens, i, '{', '}') + 1;

              if (isType) {
                continue;
              }

              break;
            }

            if (cur.value === ';') {
              i += 1;
              break;
            }
          }
        }

        i += 1;
      }
    } else {
      let parenDepth = 0;
      let bracketDepth = 0;
      let braceDepth = 0;

      while (i < bodyCloseIndex) {
        const cur = tokens[i];
        const prev = tokens[i - 1];

        if (parenDepth === 0 && bracketDepth === 0 && braceDepth === 0 && cur.line > prev.line) {
          const prevContinues =
            (prev.kind === 'punctuator' && CONTINUATION_PUNCTUATORS.has(prev.value)) ||
            (prev.kind === 'identifier' && NON_TERMINATING_KEYWORDS.has(prev.value));

          if (!prevContinues) {
            if (cur.kind === 'punctuator' && cur.value === '@') {
              break;
            }

            if (
              cur.kind === 'identifier' &&
              (MEMBER_MODIFIERS.has(cur.value) || cur.value === 'get' || cur.value === 'set')
            ) {
              break;
            }

            const afterCur = tokens[i + 1];
            const looksLikeMemberStart =
              (cur.kind === 'identifier' ||
                cur.kind === 'string' ||
                (cur.kind === 'punctuator' && cur.value === '#')) &&
              afterCur?.kind === 'punctuator' &&
              (afterCur.value === ':' ||
                afterCur.value === '=' ||
                afterCur.value === '(' ||
                afterCur.value === '?' ||
                afterCur.value === '!' ||
                afterCur.value === '<' ||
                afterCur.value === ';');

            if (looksLikeMemberStart) {
              break;
            }
          }
        }

        if (cur.kind === 'punctuator') {
          if (cur.value === '(') {
            parenDepth += 1;
          } else if (cur.value === ')') {
            if (parenDepth > 0) parenDepth -= 1;
          } else if (cur.value === '[') {
            bracketDepth += 1;
          } else if (cur.value === ']') {
            if (bracketDepth > 0) bracketDepth -= 1;
          } else if (cur.value === '{') {
            braceDepth += 1;
          } else if (cur.value === '}') {
            if (braceDepth > 0) braceDepth -= 1;
          } else if (cur.value === ';' && parenDepth === 0 && bracketDepth === 0 && braceDepth === 0) {
            i += 1;
            break;
          }
        }

        i += 1;
      }
    }

    if (memberName !== null) {
      members.push({
        name: memberName,
        kind,
        line: memberLine,
        decorators,
        isStatic,
        startTokenIndex: memberStartIndex,
        endTokenIndex: i - 1,
      });
    }
  }

  return members;
};

/**
 * Extracts class outlines (name, decorators, token range, and members with lines)
 * from a tokenized TypeScript or JavaScript source file.
 *
 * @param tokens - Tokens produced by {@link tokenize}
 * @returns Ordered list of class outlines found at module scope
 */
export const extractClassOutlinesFromTokens = (tokens: Token[]): SourceClassOutline[] => {
  const classes: SourceClassOutline[] = [];
  const locallyExportedNames = new Set<string>();
  const defaultExportedNames = new Set<string>();

  let braceDepth = 0;
  let pendingDecorators: SourceDecorator[] = [];
  let pendingExported = false;
  let pendingDefault = false;
  let pendingDeclare = false;
  let pendingStartIndex: number | null = null;

  const resetPending = (): void => {
    pendingDecorators = [];
    pendingExported = false;
    pendingDefault = false;
    pendingDeclare = false;
    pendingStartIndex = null;
  };

  let i = 0;

  while (i < tokens.length) {
    const tok = tokens[i];

    if (braceDepth > 0) {
      if (tok.kind === 'punctuator') {
        if (tok.value === '{') {
          braceDepth += 1;
        } else if (tok.value === '}') {
          braceDepth -= 1;
        }
      }

      i += 1;
      continue;
    }

    if (tok.kind === 'punctuator' && tok.value === '@') {
      const parsed = parseDecorator(tokens, i);

      if (parsed) {
        if (pendingStartIndex === null) {
          pendingStartIndex = i;
        }

        pendingDecorators.push(parsed.decorator);
        i = parsed.nextIndex;
        continue;
      }
    }

    if (tok.kind === 'identifier') {
      if (tok.value === 'export') {
        const next = tokens[i + 1];

        if (next?.kind === 'punctuator' && next.value === '{') {
          const closeBrace = skipBalanced(tokens, i + 1, '{', '}');
          const afterClose = tokens[closeBrace + 1];

          if (!(afterClose?.kind === 'identifier' && afterClose.value === 'from')) {
            let k = i + 2;

            while (k < closeBrace) {
              if (tokens[k].kind === 'identifier' && tokens[k].value !== 'type' && tokens[k].value !== 'as') {
                locallyExportedNames.add(tokens[k].value);

                if (tokens[k + 1]?.kind === 'identifier' && tokens[k + 1].value === 'as') {
                  k += 3;
                  continue;
                }
              }

              k += 1;
            }
          }

          resetPending();
          i = closeBrace + 1;
          continue;
        }

        if (next?.kind === 'identifier' && next.value === 'default') {
          const afterDefault = tokens[i + 2];

          if (
            afterDefault?.kind === 'identifier' &&
            afterDefault.value !== 'class' &&
            afterDefault.value !== 'abstract' &&
            afterDefault.value !== 'function' &&
            afterDefault.value !== 'async'
          ) {
            const afterName = tokens[i + 3];

            if (
              !afterName ||
              (afterName.kind === 'punctuator' && afterName.value === ';') ||
              afterName.line > afterDefault.line
            ) {
              defaultExportedNames.add(afterDefault.value);
              locallyExportedNames.add(afterDefault.value);
            }
          }
        }

        if (pendingStartIndex === null) {
          pendingStartIndex = i;
        }

        pendingExported = true;
        i += 1;
        continue;
      }

      if (tok.value === 'default' && pendingExported) {
        pendingDefault = true;
        i += 1;
        continue;
      }

      if (tok.value === 'abstract') {
        if (pendingStartIndex === null) {
          pendingStartIndex = i;
        }

        i += 1;
        continue;
      }

      if (tok.value === 'declare') {
        if (pendingStartIndex === null) {
          pendingStartIndex = i;
        }

        pendingDeclare = true;
        i += 1;
        continue;
      }

      if (tok.value === 'class') {
        const classKeywordIndex = i;
        const classLine = tok.line;
        const startTokenIndex = pendingStartIndex ?? classKeywordIndex;
        const decorators = pendingDecorators;
        const exported = pendingExported;
        const isDefaultExport = pendingDefault;
        const isDeclare = pendingDeclare;

        resetPending();
        i += 1;

        let className = isDefaultExport ? 'default' : '';

        if (
          i < tokens.length &&
          tokens[i].kind === 'identifier' &&
          tokens[i].value !== 'extends' &&
          tokens[i].value !== 'implements'
        ) {
          className = tokens[i].value;
          i += 1;
        }

        if (i < tokens.length && tokens[i].kind === 'punctuator' && tokens[i].value === '<') {
          i = skipAngleBrackets(tokens, i) + 1;
        }

        let extendsName: string | null = null;

        if (i < tokens.length && tokens[i].kind === 'identifier' && tokens[i].value === 'extends') {
          i += 1;

          if (i < tokens.length && tokens[i].kind === 'identifier') {
            extendsName = tokens[i].value;
            i += 1;

            while (
              i + 1 < tokens.length &&
              tokens[i].kind === 'punctuator' &&
              tokens[i].value === '.' &&
              tokens[i + 1].kind === 'identifier'
            ) {
              extendsName += `.${tokens[i + 1].value}`;
              i += 2;
            }
          }
        }

        let parenDepth = 0;

        while (i < tokens.length) {
          const cur = tokens[i];

          if (cur.kind === 'punctuator') {
            if (cur.value === '(') {
              parenDepth += 1;
            } else if (cur.value === ')') {
              if (parenDepth > 0) parenDepth -= 1;
            } else if (cur.value === '<' && parenDepth === 0) {
              i = skipAngleBrackets(tokens, i);
            } else if (cur.value === '{' && parenDepth === 0) {
              break;
            }
          }

          i += 1;
        }

        if (i < tokens.length && tokens[i].kind === 'punctuator' && tokens[i].value === '{') {
          const bodyOpen = i;
          const bodyClose = skipBalanced(tokens, bodyOpen, '{', '}');

          if (!isDeclare && className) {
            const members = parseClassMembers(tokens, bodyOpen, bodyClose);

            classes.push({
              name: className,
              line: classLine,
              startTokenIndex,
              endTokenIndex: bodyClose,
              bodyStartTokenIndex: bodyOpen,
              bodyEndTokenIndex: bodyClose,
              exported,
              isDefaultExport,
              decorators,
              members,
              extendsName,
            });
          }

          i = bodyClose + 1;
          continue;
        }

        continue;
      }
    }

    if (tok.kind === 'punctuator' && tok.value === '{') {
      braceDepth += 1;
    }

    resetPending();
    i += 1;
  }

  if (locallyExportedNames.size > 0) {
    return classes.map((cls) =>
      locallyExportedNames.has(cls.name)
        ? { ...cls, exported: true, isDefaultExport: cls.isDefaultExport || defaultExportedNames.has(cls.name) }
        : cls,
    );
  }

  return classes;
};

const extractClassOutlinesFromJsx = (source: string): SourceClassOutline[] => {
  const lines = source.split(/\r\n|\n|\r/);
  const classes: SourceClassOutline[] = [];
  const classPattern =
    /^\s*(export\s+)?(default\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)(?:\s+extends\s+([A-Za-z_$][\w$.]*))?/;
  const decoratorPattern = /^\s*@([A-Za-z_$][\w$.]*)/;
  let inBlockComment = false;
  let pendingDecorators: SourceDecorator[] = [];

  for (let idx = 0; idx < lines.length; idx += 1) {
    const rawLine = lines[idx];
    const trimmed = rawLine.trim();

    if (inBlockComment) {
      if (trimmed.includes('*/')) {
        inBlockComment = false;
      }

      continue;
    }

    if (trimmed.startsWith('/*')) {
      if (!trimmed.includes('*/')) {
        inBlockComment = true;
      }

      continue;
    }

    if (trimmed === '' || trimmed.startsWith('//')) {
      continue;
    }

    const decMatch = decoratorPattern.exec(rawLine);

    if (decMatch) {
      pendingDecorators.push({ name: decMatch[1], line: idx + 1 });
      continue;
    }

    const clsMatch = classPattern.exec(rawLine);

    if (clsMatch) {
      classes.push({
        name: clsMatch[3],
        line: null,
        startTokenIndex: -1,
        endTokenIndex: -1,
        bodyStartTokenIndex: -1,
        bodyEndTokenIndex: -1,
        exported: Boolean(clsMatch[1]),
        isDefaultExport: Boolean(clsMatch[2]),
        decorators: pendingDecorators,
        members: [],
        extendsName: clsMatch[4] ?? null,
      });
      pendingDecorators = [];
      continue;
    }

    pendingDecorators = [];
  }

  return classes;
};

/**
 * Extracts class outlines from source text. Uses exact token ranges for `.ts`/`.js`
 * and a conservative best-effort scan (with `null` lines) for `.tsx`/`.jsx`.
 *
 * @param source - File text
 * @param filePath - File path used to detect `.tsx`/`.jsx`
 * @returns List of class outlines
 */
export const extractClassOutlines = (source: string, filePath = 'file.ts'): SourceClassOutline[] => {
  if (filePath.endsWith('.tsx') || filePath.endsWith('.jsx')) {
    return extractClassOutlinesFromJsx(source);
  }

  return extractClassOutlinesFromTokens(tokenize(source));
};

const GLOBAL_OBJECTS = new Set(['globalThis', 'global', 'window', 'self']);

const DECLARATION_KEYWORDS = new Set(['function', 'class', 'interface', 'type']);

/**
 * Reads `.name`, `?.name`, `['name']` or `?.['name']` at `index`.
 *
 * @param tokens - File tokens
 * @param index - Index of the first token after the object
 * @returns Member name and the index after the access, or `null` for anything else
 */
export const readMemberAccess = (tokens: readonly Token[], index: number): { name: string; next: number } | null => {
  if (isPunctuator(tokens[index], '.', '?.') && tokens[index + 1]?.kind === 'identifier') {
    return { name: tokens[index + 1].value, next: index + 2 };
  }

  const open = isPunctuator(tokens[index], '?.') ? index + 1 : index;

  if (isPunctuator(tokens[open], '[') && tokens[open + 1]?.kind === 'string' && isPunctuator(tokens[open + 2], ']')) {
    return { name: tokens[open + 1].value, next: open + 3 };
  }

  return null;
};

const isDestructuredFrom = (tokens: readonly Token[], expressionStart: number, name: string): boolean => {
  if (!isPunctuator(tokens[expressionStart - 1], '=') || !isPunctuator(tokens[expressionStart - 2], '}')) {
    return false;
  }

  let depth = 1;

  for (let i = expressionStart - 3; i >= 0 && depth > 0; i -= 1) {
    if (isPunctuator(tokens[i], '}')) {
      depth += 1;
    } else if (isPunctuator(tokens[i], '{')) {
      depth -= 1;
    } else if (depth === 1 && tokens[i].value === name && isPunctuator(tokens[i - 1], '{', ',')) {
      return true;
    }
  }

  return false;
};

/**
 * Tells whether a class body reads an instance field: as a member access or destructured from `this`.
 * The declaration of the field itself does not count.
 *
 * @param tokens - File tokens
 * @param outline - Class to search
 * @param name - Field name
 * @returns `true` when the field is used
 */
export const usesInstanceField = (tokens: readonly Token[], outline: SourceClassOutline, name: string): boolean => {
  const declaration = outline.members.find((member) => member.name === name && member.kind === 'field');

  for (let i = outline.bodyStartTokenIndex; i <= outline.bodyEndTokenIndex; i += 1) {
    if (declaration && i >= declaration.startTokenIndex && i <= declaration.endTokenIndex) {
      continue;
    }

    if (readMemberAccess(tokens, i)?.name === name) {
      return true;
    }

    if (tokens[i].kind === 'identifier' && tokens[i].value === 'this') {
      let start = i;

      while (isPunctuator(tokens[start - 1], '(')) {
        start -= 1;
      }

      if (isDestructuredFrom(tokens, start, name)) {
        return true;
      }
    }
  }

  return false;
};

const findLiteralSequenceLines = (tokens: readonly Token[], needle: readonly Token[]): number[] =>
  tokens
    .filter(
      (_, i) =>
        !isPunctuator(tokens[i - 1], '.', '?.') &&
        needle.every((tok, j) => tokens[i + j]?.kind === tok.kind && tokens[i + j].value === tok.value),
    )
    .map((tok) => tok.line);

/**
 * Finds 1-based line numbers where a dotted name (e.g. `'process.env'` or `'console'`) is referenced
 * in tokenized source, ignoring comments and string literals. `process?.env`, `process['env']`,
 * `globalThis.process.env` and `const { env } = process` all count as `process.env`. Any other
 * expression (e.g. `'new Date'`) is matched token by token.
 *
 * @param tokens - File tokens
 * @param name - Dotted name or expression to match
 * @returns Matching 1-based line numbers
 */
export const findTokenSequenceLines = (tokens: readonly Token[], name: string): number[] => {
  const needle = tokenize(name);
  const isDottedName =
    needle.length % 2 === 1 &&
    needle.every((tok, index) => (index % 2 === 0 ? tok.kind === 'identifier' : isPunctuator(tok, '.')));

  if (!isDottedName) {
    return needle.length === 0 ? [] : findLiteralSequenceLines(tokens, needle);
  }

  const [head, ...members] = needle.filter((tok) => tok.kind === 'identifier').map((tok) => tok.value);
  const lines: number[] = [];

  for (let i = 0; i < tokens.length; i += 1) {
    if (tokens[i].kind !== 'identifier' || tokens[i].value !== head) {
      continue;
    }

    const prev = tokens[i - 1];
    let start = i;

    if (isPunctuator(prev, '.', '?.')) {
      if (!GLOBAL_OBJECTS.has(tokens[i - 2]?.value) || isPunctuator(tokens[i - 3], '.', '?.')) {
        continue;
      }

      start = i - 2;
    }

    let cursor = i + 1;
    let matched = 0;

    while (matched < members.length) {
      const access = readMemberAccess(tokens, cursor);

      if (access?.name !== members[matched]) {
        break;
      }

      cursor = access.next;
      matched += 1;
    }

    if (matched < members.length) {
      if (
        matched === members.length - 1 &&
        !isPunctuator(tokens[cursor], '.', '?.', '[', '(') &&
        isDestructuredFrom(tokens, start, members[matched])
      ) {
        lines.push(tokens[i].line);
      }

      continue;
    }

    if (members.length === 0) {
      if (prev?.kind === 'identifier' && DECLARATION_KEYWORDS.has(prev.value)) {
        continue;
      }

      if (isPunctuator(tokens[i + 1], ':') && isPunctuator(prev, '{', ',', '(')) {
        continue;
      }
    }

    lines.push(tokens[i].line);
  }

  return lines;
};

/**
 * Finds `new Target(...)` and `new ns.Target(...)` expressions in tokenized source.
 *
 * @param tokens - File tokens
 * @returns Matching constructor call descriptors with 1-based line numbers
 */
export const findNewExpressions = (tokens: readonly Token[]): SourceNewExpression[] => {
  const results: SourceNewExpression[] = [];

  for (let i = 0; i < tokens.length - 1; i += 1) {
    const tok = tokens[i];

    if (tok.kind !== 'identifier' || tok.value !== 'new') {
      continue;
    }

    const prev = i > 0 ? tokens[i - 1] : undefined;

    if (prev?.kind === 'punctuator' && (prev.value === '.' || prev.value === '?.')) {
      continue;
    }

    const wrapped = isPunctuator(tokens[i + 1], '(');
    const targetIndex = wrapped ? i + 2 : i + 1;
    const target = tokens[targetIndex];

    if (target?.kind !== 'identifier') {
      continue;
    }

    const member = readMemberAccess(tokens, targetIndex + 1);

    if (wrapped && !isPunctuator(tokens[member?.next ?? targetIndex + 1], ')')) {
      continue;
    }

    if (member) {
      results.push({ qualifier: target.value, name: member.name, line: tok.line });
    } else {
      results.push({ qualifier: null, name: target.value, line: tok.line });
    }
  }

  return results;
};
