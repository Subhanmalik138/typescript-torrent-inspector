import { TorrentError } from './errors.js';

/**
 * Bencode (BEP 3) encoder / decoder.
 *
 * Design notes:
 * - Byte strings decode to `Buffer`, never to `string`: torrent metainfo
 *   carries raw bytes (piece hashes, peer ids) that are not valid UTF-8.
 *   Dictionary *keys* are the one exception — BEP 3 keys are ASCII, so they
 *   decode to `string`.
 * - The decoder is strict: it rejects leading zeros in integers and string
 *   lengths, `-0`, duplicate dictionary keys, truncated values and trailing
 *   garbage. Real-world .torrent files that break these rules are corrupt,
 *   and silently accepting them hides that.
 * - The encoder is canonical: dictionary keys are sorted bytewise, which is
 *   what the BitTorrent spec requires for the `info` dict.
 */

export type BencodeValue =
  | number
  | Buffer
  | BencodeValue[]
  | { [key: string]: BencodeValue };

export interface DecodedValue {
  value: BencodeValue;
  /** Offset just past the decoded value. */
  nextOffset: number;
}

const TOKEN_INT = 0x69; // 'i'
const TOKEN_LIST = 0x6c; // 'l'
const TOKEN_DICT = 0x64; // 'd'
const TOKEN_END = 0x65; // 'e'
const TOKEN_COLON = 0x3a; // ':'

function isDigit(byte: number | undefined): boolean {
  return byte !== undefined && byte >= 0x30 && byte <= 0x39;
}

function fail(message: string, code: string): never {
  throw new TorrentError(message, code);
}

/** Decode one bencode value starting at `offset`. */
export function decodeAt(buf: Buffer, offset: number): DecodedValue {
  const token = buf[offset];
  if (token === undefined) {
    fail(`Unexpected end of data at offset ${offset}`, 'E_TRUNCATED');
  }
  if (token === TOKEN_INT) return decodeInt(buf, offset);
  if (token === TOKEN_LIST) return decodeList(buf, offset);
  if (token === TOKEN_DICT) return decodeDict(buf, offset);
  if (isDigit(token)) return decodeString(buf, offset);
  fail(
    `Invalid bencode token 0x${token.toString(16)} at offset ${offset}`,
    'E_INVALID_TOKEN',
  );
}

/** Decode a whole buffer; anything after the first value is an error. */
export function decode(buf: Buffer): BencodeValue {
  const { value, nextOffset } = decodeAt(buf, 0);
  if (nextOffset !== buf.length) {
    fail(
      `Trailing data after bencode value (${buf.length - nextOffset} extra bytes)`,
      'E_TRAILING_DATA',
    );
  }
  return value;
}

/**
 * Return the end offset of the value starting at `offset`, without building
 * the value. Used to slice out the raw `info` dict bytes, whose exact
 * encoding is what the info-hash is computed over.
 */
export function valueSpan(buf: Buffer, offset: number): number {
  const token = buf[offset];
  if (token === undefined) {
    fail(`Unexpected end of data at offset ${offset}`, 'E_TRUNCATED');
  }
  if (token === TOKEN_INT) {
    const end = buf.indexOf(TOKEN_END, offset + 1);
    if (end === -1) fail('Unterminated integer', 'E_TRUNCATED');
    return end + 1;
  }
  if (token === TOKEN_LIST || token === TOKEN_DICT) {
    let cursor = offset + 1;
    while (buf[cursor] !== TOKEN_END) {
      if (cursor >= buf.length) fail('Unterminated list/dictionary', 'E_TRUNCATED');
      cursor = valueSpan(buf, cursor);
    }
    return cursor + 1;
  }
  if (isDigit(token)) {
    const colon = buf.indexOf(TOKEN_COLON, offset);
    if (colon === -1) fail('Malformed string: missing length separator', 'E_INVALID_STRING');
    const length = parseLength(buf, offset, colon);
    const end = colon + 1 + length;
    if (end > buf.length) fail('String length exceeds available data', 'E_TRUNCATED');
    return end;
  }
  fail(
    `Invalid bencode token 0x${token.toString(16)} at offset ${offset}`,
    'E_INVALID_TOKEN',
  );
}

/** Encode a value canonically (dictionary keys sorted bytewise). */
export function encode(value: BencodeValue | string): Buffer {
  const parts: Buffer[] = [];
  encodeInto(value, parts);
  return Buffer.concat(parts);
}

function encodeInto(value: BencodeValue | string, parts: Buffer[]): void {
  if (typeof value === 'number') {
    if (!Number.isInteger(value)) {
      fail('Bencode integers must be integers', 'E_INVALID_INT');
    }
    parts.push(Buffer.from(`i${value}e`, 'ascii'));
    return;
  }
  if (typeof value === 'string') {
    const bytes = Buffer.from(value, 'utf8');
    parts.push(Buffer.from(`${bytes.length}:`, 'ascii'), bytes);
    return;
  }
  if (Buffer.isBuffer(value)) {
    parts.push(Buffer.from(`${value.length}:`, 'ascii'), value);
    return;
  }
  if (Array.isArray(value)) {
    parts.push(Buffer.from('l', 'ascii'));
    for (const item of value) encodeInto(item, parts);
    parts.push(Buffer.from('e', 'ascii'));
    return;
  }
  const keys = Object.keys(value).sort((a, b) =>
    Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8')),
  );
  parts.push(Buffer.from('d', 'ascii'));
  for (const key of keys) {
    const keyBytes = Buffer.from(key, 'utf8');
    parts.push(Buffer.from(`${keyBytes.length}:`, 'ascii'), keyBytes);
    encodeInto(value[key] as BencodeValue, parts);
  }
  parts.push(Buffer.from('e', 'ascii'));
}

/** Parse the `<digits>:` length prefix of a byte string. */
function parseLength(buf: Buffer, start: number, colon: number): number {
  const text = buf.subarray(start, colon).toString('ascii');
  if (text.length === 0) fail('Empty string length', 'E_INVALID_STRING');
  if (text.length > 1 && text.startsWith('0')) {
    fail(`String length has a leading zero: "${text}"`, 'E_INVALID_STRING');
  }
  const length = Number(text);
  if (!Number.isSafeInteger(length) || length < 0) {
    fail(`Invalid string length: "${text}"`, 'E_INVALID_STRING');
  }
  return length;
}

function decodeInt(buf: Buffer, offset: number): DecodedValue {
  const end = buf.indexOf(TOKEN_END, offset + 1);
  if (end === -1) fail('Unterminated integer', 'E_TRUNCATED');
  const text = buf.subarray(offset + 1, end).toString('ascii');
  if (text.length === 0) fail('Empty integer', 'E_INVALID_INT');
  if (text === '-0') fail('Negative zero is not allowed', 'E_INVALID_INT');
  if (text.length > 1 && text.startsWith('0')) {
    fail(`Integer has a leading zero: "${text}"`, 'E_INVALID_INT');
  }
  if (text.length > 2 && text.startsWith('-0')) {
    fail(`Integer has a leading zero: "${text}"`, 'E_INVALID_INT');
  }
  if (!/^-?\d+$/.test(text)) fail(`Invalid integer: "${text}"`, 'E_INVALID_INT');
  const value = Number(text);
  if (!Number.isSafeInteger(value)) {
    fail(`Integer out of safe range: "${text}"`, 'E_INVALID_INT');
  }
  return { value, nextOffset: end + 1 };
}

function decodeString(buf: Buffer, offset: number): DecodedValue {
  const colon = buf.indexOf(TOKEN_COLON, offset);
  if (colon === -1) fail('Malformed string: missing length separator', 'E_INVALID_STRING');
  const length = parseLength(buf, offset, colon);
  const start = colon + 1;
  const end = start + length;
  if (end > buf.length) fail('String length exceeds available data', 'E_TRUNCATED');
  return { value: buf.subarray(start, end), nextOffset: end };
}

function decodeList(buf: Buffer, offset: number): DecodedValue {
  const items: BencodeValue[] = [];
  let cursor = offset + 1;
  while (buf[cursor] !== TOKEN_END) {
    if (cursor >= buf.length) fail('Unterminated list', 'E_TRUNCATED');
    const decoded = decodeAt(buf, cursor);
    items.push(decoded.value);
    cursor = decoded.nextOffset;
  }
  return { value: items, nextOffset: cursor + 1 };
}

function decodeDict(buf: Buffer, offset: number): DecodedValue {
  const result: { [key: string]: BencodeValue } = {};
  const seen = new Set<string>();
  let cursor = offset + 1;
  while (buf[cursor] !== TOKEN_END) {
    if (cursor >= buf.length) fail('Unterminated dictionary', 'E_TRUNCATED');
    const key = decodeAt(buf, cursor);
    if (!Buffer.isBuffer(key.value)) {
      fail('Dictionary key is not a byte string', 'E_INVALID_DICT_KEY');
    }
    const keyText = key.value.toString('utf8');
    if (seen.has(keyText)) {
      fail(`Duplicate dictionary key: "${keyText}"`, 'E_DUPLICATE_KEY');
    }
    seen.add(keyText);
    cursor = key.nextOffset;
    const val = decodeAt(buf, cursor);
    result[keyText] = val.value;
    cursor = val.nextOffset;
  }
  return { value: result, nextOffset: cursor + 1 };
}
