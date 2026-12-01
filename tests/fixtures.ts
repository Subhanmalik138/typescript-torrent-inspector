import { createHash } from 'node:crypto';
import { encode, type BencodeValue } from '../src/bencode.js';

/** Build a valid single-file .torrent for `content`, split into pieces. */
export function buildSingleFileTorrent(options: {
  name?: string;
  content: Buffer;
  pieceLength?: number;
  announce?: string;
  trackers?: string[][];
  comment?: string;
  createdBy?: string;
  creationDate?: number;
  private?: boolean;
}): Buffer {
  const pieceLength = options.pieceLength ?? 16384;
  const pieces = pieceHashes(options.content, pieceLength);
  const info: { [key: string]: BencodeValue } = {
    name: Buffer.from(options.name ?? 'file.bin', 'utf8'),
    'piece length': pieceLength,
    pieces,
    length: options.content.length,
  };
  if (options.private !== undefined) info['private'] = options.private ? 1 : 0;
  const root: { [key: string]: BencodeValue } = { info };
  if (options.announce !== undefined) root['announce'] = Buffer.from(options.announce, 'utf8');
  if (options.trackers !== undefined) {
    root['announce-list'] = options.trackers.map((tier) =>
      tier.map((url) => Buffer.from(url, 'utf8')),
    );
  }
  if (options.comment !== undefined) root['comment'] = Buffer.from(options.comment, 'utf8');
  if (options.createdBy !== undefined) root['created by'] = Buffer.from(options.createdBy, 'utf8');
  if (options.creationDate !== undefined) root['creation date'] = options.creationDate;
  return encode(root);
}

/** Build a valid multi-file .torrent for the given files. */
export function buildMultiFileTorrent(options: {
  name?: string;
  files: { path: string[]; content: Buffer }[];
  pieceLength?: number;
  announce?: string;
}): Buffer {
  const pieceLength = options.pieceLength ?? 16384;
  const joined = Buffer.concat(options.files.map((f) => f.content));
  const info: { [key: string]: BencodeValue } = {
    name: Buffer.from(options.name ?? 'bundle', 'utf8'),
    'piece length': pieceLength,
    pieces: pieceHashes(joined, pieceLength),
    files: options.files.map((f) => ({
      length: f.content.length,
      path: f.path.map((p) => Buffer.from(p, 'utf8')),
    })),
  };
  const root: { [key: string]: BencodeValue } = { info };
  if (options.announce !== undefined) root['announce'] = Buffer.from(options.announce, 'utf8');
  return encode(root);
}

/** Concatenated SHA-1 of each `pieceLength` chunk of `data`. */
export function pieceHashes(data: Buffer, pieceLength: number): Buffer {
  const parts: Buffer[] = [];
  for (let offset = 0; offset < data.length; offset += pieceLength) {
    parts.push(createHash('sha1').update(data.subarray(offset, offset + pieceLength)).digest());
  }
  return Buffer.concat(parts);
}

/** SHA-1 hex of a buffer. */
export function sha1Hex(data: Buffer): string {
  return createHash('sha1').update(data).digest('hex');
}
