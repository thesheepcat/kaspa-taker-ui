/**
 * Python-compatible canonical JSON (spec §3.2).
 *
 * Makers sign `json.dumps(payload, separators=(',', ':'))`. Incoming payloads are never re-serialized: their text is
 * cut out of the raw response with jsonc-parser and only the whitespace between tokens is dropped, so Python's key
 * order, number formatting and escapes are kept byte for byte. Outgoing payloads use JSON.stringify, restricted to the
 * values for which JS and Python print the same text.
 */
import { createScanner, parseTree, type Node, type ParseError } from 'jsonc-parser';

// jsonc-parser's `SyntaxKind` is an ambient const enum, which isolated modules cannot read.
const LINE_COMMENT = 12;
const BLOCK_COMMENT = 13;
const LINE_BREAK = 14;
const TRIVIA = 15;
const UNKNOWN = 16;
const EOF = 17;

export class CanonicalJsonError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CanonicalJsonError';
  }
}

/** The JSON text with the whitespace outside strings removed. Every other token is copied verbatim. */
export function compactJson(text: string): string {
  const scanner = createScanner(text, false);
  let out = '';
  for (let kind: number = scanner.scan(); kind !== EOF; kind = scanner.scan()) {
    if (kind === LINE_COMMENT || kind === BLOCK_COMMENT) {
      throw new CanonicalJsonError('Comments are not JSON');
    }
    if (kind === UNKNOWN) throw new CanonicalJsonError('Invalid JSON token');
    if (kind === TRIVIA || kind === LINE_BREAK) continue;
    out += text.substr(scanner.getTokenOffset(), scanner.getTokenLength());
  }
  return out;
}

export interface TopLevelMembers {
  /** Compact raw text of each top-level member value, by key. */
  text: Map<string, string>;
  /** Parsed value of each top-level member. */
  value: Map<string, unknown>;
}

/**
 * Splits a raw JSON object into its top-level members, keeping each value's raw text.
 * Rejects anything that is not strict JSON, and duplicate top-level keys (a signature could otherwise cover one
 * `payload` while another one is read).
 */
export function topLevelMembers(raw: string): TopLevelMembers {
  const errors: ParseError[] = [];
  const tree = parseTree(raw, errors, { allowTrailingComma: false, disallowComments: true });
  if (errors.length > 0 || !tree) throw new CanonicalJsonError('Malformed JSON');
  if (tree.type !== 'object') throw new CanonicalJsonError('Expected a JSON object');
  // jsonc-parser is lenient in places; the strict parser must agree that this is JSON.
  try {
    JSON.parse(raw);
  } catch {
    throw new CanonicalJsonError('Malformed JSON');
  }
  const text = new Map<string, string>();
  const value = new Map<string, unknown>();
  for (const prop of tree.children ?? []) {
    const [keyNode, valueNode] = prop.children ?? [];
    if (!keyNode || !valueNode || typeof keyNode.value !== 'string') throw new CanonicalJsonError('Malformed member');
    const key = keyNode.value;
    if (text.has(key)) throw new CanonicalJsonError(`Duplicate key "${key}"`);
    const memberText = compactJson(nodeText(raw, valueNode));
    text.set(key, memberText);
    value.set(key, JSON.parse(memberText));
  }
  return { text, value };
}

function nodeText(raw: string, node: Node): string {
  return raw.slice(node.offset, node.offset + node.length);
}

const INDEX_LIKE_KEY = /^(0|[1-9]\d*)$/;

/**
 * `JSON.stringify(payload)`, guaranteed to equal Python's `json.dumps(json.loads(text), separators=(',', ':'))`.
 * Throws for values where the two would differ.
 */
export function canonicalOutgoing(payload: Record<string, unknown>): string {
  assertPortable(payload, 'payload');
  return JSON.stringify(payload);
}

function assertPortable(value: unknown, path: string): void {
  if (value === null || typeof value === 'boolean') return;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new CanonicalJsonError(`${path}: not a finite number`);
    const abs = Math.abs(value);
    // Integers print the same digits in both languages (JSON.stringify switches to exponents only at 1e21).
    if (Number.isInteger(value) && abs < 1e21) return;
    // Non-integers: same shortest repr only in [1e-4, 1e16).
    if (abs >= 1e-4 && abs < 1e16) return;
    throw new CanonicalJsonError(`${path}: number ${value} has no common JS/Python form`);
  }
  if (typeof value === 'string') {
    if (!/^[\x20-\x7e]*$/.test(value)) throw new CanonicalJsonError(`${path}: only printable ASCII strings are signed`);
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((v, i) => assertPortable(v, `${path}[${i}]`));
    return;
  }
  if (typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
    for (const [k, v] of Object.entries(value)) {
      // JS objects move integer-like keys first, Python keeps insertion order.
      if (INDEX_LIKE_KEY.test(k)) throw new CanonicalJsonError(`${path}: integer-like key "${k}"`);
      if (!/^[\x20-\x7e]*$/.test(k)) throw new CanonicalJsonError(`${path}: non-ASCII key`);
      assertPortable(v, `${path}.${k}`);
    }
    return;
  }
  throw new CanonicalJsonError(`${path}: unsupported value`);
}
