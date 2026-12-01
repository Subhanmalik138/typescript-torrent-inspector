import { createHash } from 'node:crypto';
import { decode, decodeAt, valueSpan, type BencodeValue } from './bencode.js';
import { TorrentError } from './errors.js';

/**
 * .torrent metainfo parsing (BEP 3).
 *
 * The one subtlety that matters: the info-hash is the SHA-1 of the *exact
 * bytes* of the `info` dictionary as they appear in the file, not of a
 * re-encoded copy. `parseTorrent` therefore slices the raw `info` span out
 * of the file with `valueSpan` instead of re-encoding, so torrents whose
 * keys are not in canonical order still hash correctly.
 */

export interface TorrentFileEntry {
  /** Path components relative to the torrent root directory. */
  path: string[];
  length: number;
}

export interface TorrentInfo {
  name: string;
  pieceLength: number;
  /** Concatenated 20-byte SHA-1 hashes, one per piece. */
  pieces: Buffer;
  /** Present only when the `private` flag is set (0 or 1). */
  private?: boolean;
  /** Single-file torrents only. */
  length?: number;
  /** Multi-file torrents only. */
  files?: TorrentFileEntry[];
  totalSize: number;
  pieceCount: number;
}

export interface TorrentMeta {
  announce?: string;
  /** Trackers grouped by tier, as listed in `announce-list`. */
  announceList?: string[][];
  comment?: string;
  createdBy?: string;
  creationDate?: Date;
  encoding?: string;
  info: TorrentInfo;
  /** Lowercase hex SHA-1 of the raw `info` dict bytes. */
  infoHash: string;
  /** All trackers, de-duplicated, `announce` first. */
  trackers: string[];
}

const SHA1_BYTES = 20;

function asRecord(value: BencodeValue | undefined, what: string): { [key: string]: BencodeValue } {
  if (value === undefined || typeof value !== 'object' || Buffer.isBuffer(value) || Array.isArray(value)) {
    throw new TorrentError(`Expected ${what} to be a dictionary`, 'E_INVALID_METAINFO');
  }
  return value;
}

function asBuffer(value: BencodeValue | undefined, what: string): Buffer {
  if (value === undefined || !Buffer.isBuffer(value)) {
    throw new TorrentError(`Expected ${what} to be a byte string`, 'E_INVALID_METAINFO');
  }
  return value;
}

function asString(value: BencodeValue | undefined, what: string): string {
  return asBuffer(value, what).toString('utf8');
}

function asInt(value: BencodeValue | undefined, what: string): number {
  if (value === undefined || typeof value !== 'number') {
    throw new TorrentError(`Expected ${what} to be an integer`, 'E_INVALID_METAINFO');
  }
  return value;
}

function asList(value: BencodeValue | undefined, what: string): BencodeValue[] {
  if (value === undefined || !Array.isArray(value)) {
    throw new TorrentError(`Expected ${what} to be a list`, 'E_INVALID_METAINFO');
  }
  return value;
}

function optionalString(dict: { [key: string]: BencodeValue }, key: string): string | undefined {
  const value = dict[key];
  return value === undefined ? undefined : asString(value, key);
}

/** Slice the raw bytes of the top-level `info` dictionary out of the file. */
export function extractInfoRaw(data: Buffer): Buffer {
  if (data[0] !== 0x64) {
    throw new TorrentError('Torrent file must start with a bencode dictionary', 'E_INVALID_METAINFO');
  }
  let cursor = 1;
  while (data[cursor] !== 0x65) {
    if (cursor >= data.length) {
      throw new TorrentError('Unterminated torrent dictionary', 'E_TRUNCATED');
    }
    const key = decodeAt(data, cursor);
    if (!Buffer.isBuffer(key.value)) {
      throw new TorrentError('Torrent dictionary key is not a byte string', 'E_INVALID_METAINFO');
    }
    const valueStart = key.nextOffset;
    const valueEnd = valueSpan(data, valueStart);
    if (key.value.toString('utf8') === 'info') {
      return data.subarray(valueStart, valueEnd);
    }
    cursor = valueEnd;
  }
  throw new TorrentError('Torrent file has no info dictionary', 'E_NO_INFO');
}

function parseInfo(dict: { [key: string]: BencodeValue }): TorrentInfo {
  const name = asString(dict['name'], 'info.name');
  if (name.length === 0) {
    throw new TorrentError('info.name must not be empty', 'E_INVALID_METAINFO');
  }
  const pieceLength = asInt(dict['piece length'], 'info.piece length');
  if (pieceLength <= 0) {
    throw new TorrentError('info.piece length must be positive', 'E_INVALID_METAINFO');
  }
  const pieces = asBuffer(dict['pieces'], 'info.pieces');
  if (pieces.length % SHA1_BYTES !== 0) {
    throw new TorrentError('info.pieces length must be a multiple of 20 bytes', 'E_INVALID_METAINFO');
  }

  const lengthValue = dict['length'];
  const filesValue = dict['files'];
  if (lengthValue !== undefined && filesValue !== undefined) {
    throw new TorrentError('Torrent has both info.length and info.files', 'E_INVALID_METAINFO');
  }

  let totalSize = 0;
  let length: number | undefined;
  let files: TorrentFileEntry[] | undefined;
  if (lengthValue !== undefined) {
    length = asInt(lengthValue, 'info.length');
    if (length < 0) throw new TorrentError('info.length must not be negative', 'E_INVALID_METAINFO');
    totalSize = length;
  } else if (filesValue !== undefined) {
    files = asList(filesValue, 'info.files').map((entry, i) => {
      const fileDict = asRecord(entry, `info.files[${i}]`);
      const fileLength = asInt(fileDict['length'], `info.files[${i}].length`);
      if (fileLength < 0) {
        throw new TorrentError(`info.files[${i}].length must not be negative`, 'E_INVALID_METAINFO');
      }
      const path = asList(fileDict['path'], `info.files[${i}].path`).map((component, j) =>
        asString(component, `info.files[${i}].path[${j}]`),
      );
      if (path.length === 0 || path.some((c) => c.length === 0)) {
        throw new TorrentError(`info.files[${i}].path must not be empty`, 'E_INVALID_METAINFO');
      }
      totalSize += fileLength;
      return { path, length: fileLength };
    });
    if (files.length === 0) {
      throw new TorrentError('info.files must not be empty', 'E_INVALID_METAINFO');
    }
  } else {
    throw new TorrentError('Torrent has neither info.length nor info.files', 'E_INVALID_METAINFO');
  }

  const pieceCount = Math.ceil(totalSize / pieceLength);
  if (pieces.length !== pieceCount * SHA1_BYTES) {
    throw new TorrentError(
      `info.pieces holds ${pieces.length / SHA1_BYTES} hashes but ${pieceCount} pieces are needed`,
      'E_INVALID_METAINFO',
    );
  }

  const info: TorrentInfo = { name, pieceLength, pieces, totalSize, pieceCount };
  const privateValue = dict['private'];
  if (privateValue !== undefined) {
    const flag = asInt(privateValue, 'info.private');
    if (flag !== 0 && flag !== 1) {
      throw new TorrentError('info.private must be 0 or 1', 'E_INVALID_METAINFO');
    }
    info.private = flag === 1;
  }
  if (length !== undefined) info.length = length;
  if (files !== undefined) info.files = files;
  return info;
}

/** Parse and validate a .torrent file's bytes. */
export function parseTorrent(data: Buffer): TorrentMeta {
  if (data.length === 0) {
    throw new TorrentError('Empty torrent file', 'E_EMPTY');
  }
  const root = asRecord(decode(data), 'torrent file');
  const infoRaw = extractInfoRaw(data);
  const info = parseInfo(asRecord(root['info'], 'info'));

  const announce = optionalString(root, 'announce');
  let announceList: string[][] | undefined;
  const announceListValue = root['announce-list'];
  if (announceListValue !== undefined) {
    announceList = asList(announceListValue, 'announce-list').map((tier, i) =>
      asList(tier, `announce-list[${i}]`).map((url, j) =>
        asString(url, `announce-list[${i}][${j}]`),
      ),
    );
  }
  const creationDateValue = root['creation date'];
  let creationDate: Date | undefined;
  if (creationDateValue !== undefined) {
    const seconds = asInt(creationDateValue, 'creation date');
    if (seconds < 0) throw new TorrentError('creation date must not be negative', 'E_INVALID_METAINFO');
    creationDate = new Date(seconds * 1000);
  }

  const trackers: string[] = [];
  const seen = new Set<string>();
  const addTracker = (url: string): void => {
    if (!seen.has(url)) {
      seen.add(url);
      trackers.push(url);
    }
  };
  if (announce !== undefined) addTracker(announce);
  for (const tier of announceList ?? []) {
    for (const url of tier) addTracker(url);
  }

  const meta: TorrentMeta = {
    info,
    infoHash: createHash('sha1').update(infoRaw).digest('hex'),
    trackers,
  };
  if (announce !== undefined) meta.announce = announce;
  if (announceList !== undefined) meta.announceList = announceList;
  const comment = optionalString(root, 'comment');
  if (comment !== undefined) meta.comment = comment;
  const createdBy = optionalString(root, 'created by');
  if (createdBy !== undefined) meta.createdBy = createdBy;
  if (creationDate !== undefined) meta.creationDate = creationDate;
  const encoding = optionalString(root, 'encoding');
  if (encoding !== undefined) meta.encoding = encoding;
  return meta;
}

/** SHA-1 of the raw `info` dict bytes, as lowercase hex. */
export function infoHashHex(data: Buffer): string {
  return createHash('sha1').update(extractInfoRaw(data)).digest('hex');
}

/** The 20-byte SHA-1 of each piece, as lowercase hex strings. */
export function pieceHashes(info: TorrentInfo): string[] {
  const hashes: string[] = [];
  for (let i = 0; i < info.pieceCount; i++) {
    hashes.push(info.pieces.subarray(i * SHA1_BYTES, (i + 1) * SHA1_BYTES).toString('hex'));
  }
  return hashes;
}

/** Build a magnet link (BEP 9) for the torrent. */
export function toMagnet(meta: TorrentMeta): string {
  const params = [`xt=urn:btih:${meta.infoHash}`, `dn=${encodeURIComponent(meta.info.name)}`];
  for (const tracker of meta.trackers) {
    params.push(`tr=${encodeURIComponent(tracker)}`);
  }
  return `magnet:?${params.join('&')}`;
}

/** Human-readable byte count, e.g. `1.5 MB`. */
export function formatSize(bytes: number): string {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  const text = Number.isInteger(value) ? String(value) : value.toFixed(1);
  return `${text} ${units[unit] as string}`;
}
