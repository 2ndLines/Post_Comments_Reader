export interface DictionaryViolation {
  readonly key: string;
  readonly value: string;
  readonly matchedAscii: readonly string[];
}

export interface ValidateDictionaryOptions {
  readonly allowlist?: ReadonlySet<string> | readonly string[];
}

export interface TsxLocalizationViolation {
  readonly filePath: string;
  readonly kind: "jsx-text" | "attribute";
  readonly line: number;
  readonly attributeName?: string;
  readonly snippet: string;
  readonly matchedAscii: readonly string[];
}

export interface TsxSourceFileInput {
  readonly filePath: string;
  readonly content: string;
}

const ASCII_LETTER_RE = /[A-Za-z]+/g;
const CHECKED_ATTR_NAMES: ReadonlySet<string> = new Set(["aria-label", "title", "placeholder"]);

function collectAsciiMatches(text: string): readonly string[] {
  const matches = text.match(ASCII_LETTER_RE);
  return matches === null ? [] : matches;
}

function normalizeAllowlist(
  raw: ReadonlySet<string> | readonly string[] | undefined,
): ReadonlySet<string> {
  if (!raw) {
    return new Set();
  }
  return raw instanceof Set ? raw : new Set(raw);
}

export function validateLocaleDictionary(
  dictionary: Readonly<Record<string, string>>,
  options: ValidateDictionaryOptions = {},
): readonly DictionaryViolation[] {
  const allowlist = normalizeAllowlist(options.allowlist);
  const violations: DictionaryViolation[] = [];

  for (const [key, value] of Object.entries(dictionary)) {
    if (allowlist.has(key)) {
      continue;
    }
    const matchedAscii = collectAsciiMatches(value);
    if (matchedAscii.length > 0) {
      violations.push({ key, value, matchedAscii });
    }
  }
  return violations;
}

interface ScanCursor {
  pos: number;
  line: number;
}

function advanceCursor(text: string, cursor: ScanCursor, targetPos: number): void {
  while (cursor.pos < targetPos && cursor.pos < text.length) {
    if (text.charCodeAt(cursor.pos) === 10) {
      cursor.line += 1;
    }
    cursor.pos += 1;
  }
}

function skipQuotedLiteral(text: string, cursor: ScanCursor, quoteChar: string): string {
  const start = cursor.pos + 1;
  advanceCursor(text, cursor, start);
  while (cursor.pos < text.length) {
    const ch = text[cursor.pos];
    if (ch === "\\") {
      advanceCursor(text, cursor, Math.min(text.length, cursor.pos + 2));
      continue;
    }
    if (ch === quoteChar) {
      const value = text.slice(start, cursor.pos);
      advanceCursor(text, cursor, cursor.pos + 1);
      return value;
    }
    advanceCursor(text, cursor, cursor.pos + 1);
  }
  return text.slice(start);
}

function skipLineComment(text: string, cursor: ScanCursor): void {
  while (cursor.pos < text.length && text[cursor.pos] !== "\n") {
    cursor.pos += 1;
  }
}

function skipBlockComment(text: string, cursor: ScanCursor): void {
  advanceCursor(text, cursor, cursor.pos + 2);
  while (cursor.pos < text.length) {
    if (text[cursor.pos] === "*" && text[cursor.pos + 1] === "/") {
      advanceCursor(text, cursor, cursor.pos + 2);
      return;
    }
    advanceCursor(text, cursor, cursor.pos + 1);
  }
}

function trySkipCommentOrQuote(text: string, cursor: ScanCursor): boolean {
  const ch = text[cursor.pos];
  const next = text[cursor.pos + 1];
  if (ch === "/" && next === "/") {
    skipLineComment(text, cursor);
    return true;
  }
  if (ch === "/" && next === "*") {
    skipBlockComment(text, cursor);
    return true;
  }
  if (ch === '"' || ch === "'" || ch === "`") {
    skipQuotedLiteral(text, cursor, ch);
    return true;
  }
  return false;
}

function skipBracedExpression(
  text: string,
  cursor: ScanCursor,
  filePath: string,
  violations: TsxLocalizationViolation[],
): void {
  advanceCursor(text, cursor, cursor.pos + 1);
  let depth = 1;
  while (cursor.pos < text.length && depth > 0) {
    if (trySkipCommentOrQuote(text, cursor)) {
      continue;
    }
    const ch = text[cursor.pos];
    if (ch === "{") {
      depth += 1;
      advanceCursor(text, cursor, cursor.pos + 1);
    } else if (ch === "}") {
      depth -= 1;
      advanceCursor(text, cursor, cursor.pos + 1);
    } else if (ch === "<" && isLikelyJsxStart(text, cursor.pos)) {
      scanJsxElement(text, cursor, filePath, violations);
    } else {
      advanceCursor(text, cursor, cursor.pos + 1);
    }
  }
}

function findPrevNonSpaceChar(text: string, index: number): string {
  for (let i = index - 1; i >= 0; i -= 1) {
    const ch = text[i];
    if (ch !== undefined && !/\s/.test(ch)) {
      return ch;
    }
  }
  return "";
}

function isLikelyJsxStart(text: string, ltIndex: number): boolean {
  const after = text[ltIndex + 1];
  if (after === undefined) {
    return false;
  }
  if (after === ">") {
    return true;
  }
  if (!/[A-Za-z_]/.test(after)) {
    return false;
  }
  const prevChar = findPrevNonSpaceChar(text, ltIndex);
  if (prevChar === "" || "(=?:,[{!&|;>".includes(prevChar)) {
    return true;
  }
  const prefix = text.slice(Math.max(0, ltIndex - 16), ltIndex);
  return /\breturn\s*$/.test(prefix) || /\bcase\s+[^:]+:\s*$/.test(prefix);
}

function readIdentifier(text: string, cursor: ScanCursor): string {
  const start = cursor.pos;
  while (cursor.pos < text.length && /[A-Za-z0-9_-]/.test(text[cursor.pos] ?? "")) {
    cursor.pos += 1;
  }
  return text.slice(start, cursor.pos);
}

function skipWhitespace(text: string, cursor: ScanCursor): void {
  while (cursor.pos < text.length && /\s/.test(text[cursor.pos] ?? "")) {
    advanceCursor(text, cursor, cursor.pos + 1);
  }
}

function inspectAttributeValue(
  text: string,
  cursor: ScanCursor,
  attrName: string,
  attrLine: number,
  filePath: string,
  violations: TsxLocalizationViolation[],
): void {
  skipWhitespace(text, cursor);
  const ch = text[cursor.pos];
  if (ch === '"' || ch === "'") {
    const raw = skipQuotedLiteral(text, cursor, ch);
    recordAttrViolationIfAscii(raw, attrName, attrLine, filePath, violations);
    return;
  }
  if (ch !== "{") {
    return;
  }
  const innerSlice = text.slice(cursor.pos);
  const literalMatch = /^\{\s*(?:"([^"]*)"|'([^']*)'|`([^`$]*)`)\s*\}/.exec(innerSlice);
  if (literalMatch !== null) {
    const literalValue = literalMatch[1] ?? literalMatch[2] ?? literalMatch[3] ?? "";
    recordAttrViolationIfAscii(literalValue, attrName, attrLine, filePath, violations);
    advanceCursor(text, cursor, cursor.pos + literalMatch[0].length);
    return;
  }
  skipBracedExpression(text, cursor, filePath, violations);
}

function recordAttrViolationIfAscii(
  value: string,
  attrName: string,
  line: number,
  filePath: string,
  violations: TsxLocalizationViolation[],
): void {
  if (!CHECKED_ATTR_NAMES.has(attrName)) {
    return;
  }
  const matchedAscii = collectAsciiMatches(value);
  if (matchedAscii.length > 0) {
    violations.push({
      filePath,
      kind: "attribute",
      line,
      attributeName: attrName,
      snippet: value.trim().slice(0, 80),
      matchedAscii,
    });
  }
}

function scanSingleTagToken(
  text: string,
  cursor: ScanCursor,
  filePath: string,
  violations: TsxLocalizationViolation[],
): "self-close" | "open-end" | "continue" {
  skipWhitespace(text, cursor);
  const ch = text[cursor.pos];
  if (ch === "/" && text[cursor.pos + 1] === ">") {
    advanceCursor(text, cursor, cursor.pos + 2);
    return "self-close";
  }
  if (ch === ">") {
    advanceCursor(text, cursor, cursor.pos + 1);
    return "open-end";
  }
  if (ch === "{") {
    skipBracedExpression(text, cursor, filePath, violations);
    return "continue";
  }
  if (ch === '"' || ch === "'") {
    skipQuotedLiteral(text, cursor, ch);
    return "continue";
  }
  if (ch !== undefined && /[A-Za-z_]/.test(ch)) {
    const attrLine = cursor.line;
    const attrName = readIdentifier(text, cursor);
    skipWhitespace(text, cursor);
    if (text[cursor.pos] === "=") {
      advanceCursor(text, cursor, cursor.pos + 1);
      inspectAttributeValue(text, cursor, attrName, attrLine, filePath, violations);
    }
    return "continue";
  }
  advanceCursor(text, cursor, cursor.pos + 1);
  return "continue";
}

function scanJsxOpeningTag(
  text: string,
  cursor: ScanCursor,
  filePath: string,
  violations: TsxLocalizationViolation[],
): { readonly selfClosing: boolean } {
  advanceCursor(text, cursor, cursor.pos + 1);
  if (text[cursor.pos] === ">") {
    advanceCursor(text, cursor, cursor.pos + 1);
    return { selfClosing: false };
  }
  readIdentifier(text, cursor);

  while (cursor.pos < text.length) {
    const status = scanSingleTagToken(text, cursor, filePath, violations);
    if (status === "self-close") {
      return { selfClosing: true };
    }
    if (status === "open-end") {
      return { selfClosing: false };
    }
  }
  return { selfClosing: true };
}

function skipJsxClosingTag(text: string, cursor: ScanCursor): void {
  while (cursor.pos < text.length && text[cursor.pos] !== ">") {
    advanceCursor(text, cursor, cursor.pos + 1);
  }
  if (text[cursor.pos] === ">") {
    advanceCursor(text, cursor, cursor.pos + 1);
  }
}

function flushJsxTextChunk(
  chunk: string,
  line: number,
  filePath: string,
  violations: TsxLocalizationViolation[],
): void {
  const trimmed = chunk.trim();
  if (trimmed.length === 0) {
    return;
  }
  const matchedAscii = collectAsciiMatches(trimmed);
  if (matchedAscii.length > 0) {
    violations.push({
      filePath,
      kind: "jsx-text",
      line,
      snippet: trimmed.slice(0, 80),
      matchedAscii,
    });
  }
}

function scanJsxElement(
  text: string,
  cursor: ScanCursor,
  filePath: string,
  violations: TsxLocalizationViolation[],
): void {
  const { selfClosing } = scanJsxOpeningTag(text, cursor, filePath, violations);
  if (selfClosing) {
    return;
  }

  let textStart = cursor.pos;
  let textStartLine = cursor.line;

  while (cursor.pos < text.length) {
    const ch = text[cursor.pos];
    if (ch === "<") {
      flushJsxTextChunk(text.slice(textStart, cursor.pos), textStartLine, filePath, violations);
      if (text[cursor.pos + 1] === "/") {
        skipJsxClosingTag(text, cursor);
        return;
      }
      scanJsxElement(text, cursor, filePath, violations);
      textStart = cursor.pos;
      textStartLine = cursor.line;
      continue;
    }
    if (ch === "{") {
      flushJsxTextChunk(text.slice(textStart, cursor.pos), textStartLine, filePath, violations);
      skipBracedExpression(text, cursor, filePath, violations);
      textStart = cursor.pos;
      textStartLine = cursor.line;
      continue;
    }
    advanceCursor(text, cursor, cursor.pos + 1);
  }
}

export function scanTsxSourceForAsciiViolations(
  sourceText: string,
  filePath = "<inline>.tsx",
): readonly TsxLocalizationViolation[] {
  const violations: TsxLocalizationViolation[] = [];
  const cursor: ScanCursor = { pos: 0, line: 1 };

  while (cursor.pos < sourceText.length) {
    if (trySkipCommentOrQuote(sourceText, cursor)) {
      continue;
    }
    if (sourceText[cursor.pos] === "<" && isLikelyJsxStart(sourceText, cursor.pos)) {
      scanJsxElement(sourceText, cursor, filePath, violations);
      continue;
    }
    advanceCursor(sourceText, cursor, cursor.pos + 1);
  }

  return violations;
}

export function scanTsxFilesForAsciiViolations(
  files: readonly TsxSourceFileInput[],
): readonly TsxLocalizationViolation[] {
  const all: TsxLocalizationViolation[] = [];
  for (const file of files) {
    all.push(...scanTsxSourceForAsciiViolations(file.content, file.filePath));
  }
  return all;
}
