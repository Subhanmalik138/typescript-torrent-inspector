import { createHash, type Hash } from 'node:crypto';
import { createReadStream, existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { TorrentMeta } from './torrent.js';

/**
 * Piece verification: re-hash the files on disk, piece by piece, and compare
 * against the SHA-1 hashes in the .torrent file.
 *
 * Files are streamed in 64 KiB chunks and hashed incrementally, so verifying
 * a multi-gigabyte download never loads it into memory. A piece only counts
 * as `ok` when every one of its bytes is present and the hash matches;
 * missing files, truncated files and corrupted bytes are reported separately
 * so the caller can tell "not downloaded yet" apart from "damaged".
 */

export type PieceStatus = 'ok' | 'mismatch' | 'missing';

export interface PieceResult {
  index: number;
  expected: string;
  /** Null when the piece could not be fully read. */
  actual: string | null;
  status: PieceStatus;
}

export interface VerifyResult {
  totalPieces: number;
  okPieces: number;
  mismatchedPieces: number;
  missingPieces: number;
  /** 0–100, share of pieces that are complete and correct. */
  percentComplete: number;
  complete: boolean;
  missingFiles: string[];
  pieces: PieceResult[];
}

const CHUNK_SIZE = 64 * 1024;

/** The on-disk layout a torrent's files live in. */
function resolveFilePaths(meta: TorrentMeta, basePath: string): string[] {
  const { info } = meta;
  if (info.length !== undefined) {
    // Single-file torrent: basePath may be the file itself or its directory.
    if (existsSync(basePath) && statSync(basePath).isFile()) return [basePath];
    return [join(basePath, info.name)];
  }
  const root = join(basePath, info.name);
  return (info.files ?? []).map((file) => join(root, ...file.path));
}

export async function verifyTorrent(meta: TorrentMeta, basePath: string): Promise<VerifyResult> {
  const { info } = meta;
  const expectedHashes: string[] = [];
  for (let i = 0; i < info.pieceCount; i++) {
    expectedHashes.push(info.pieces.subarray(i * 20, (i + 1) * 20).toString('hex'));
  }

  const results: PieceResult[] = [];
  const missingFiles: string[] = [];

  // State of the piece currently being filled.
  let pieceIndex = 0;
  let pieceHash: Hash = createHash('sha1');
  let pieceFilled = 0;
  let pieceMissing = false;

  const pieceSize = (index: number): number =>
    index === info.pieceCount - 1
      ? info.totalSize - index * info.pieceLength
      : info.pieceLength;

  const finishPiece = (): void => {
    const expected = expectedHashes[pieceIndex] as string;
    if (pieceMissing || pieceFilled < pieceSize(pieceIndex)) {
      results.push({ index: pieceIndex, expected, actual: null, status: 'missing' });
    } else {
      const actual = pieceHash.digest('hex');
      results.push({
        index: pieceIndex,
        expected,
        actual,
        status: actual === expected ? 'ok' : 'mismatch',
      });
    }
    pieceIndex++;
    pieceHash = createHash('sha1');
    pieceFilled = 0;
    pieceMissing = false;
  };

  /** Feed present bytes into the current piece(s). */
  const feed = (chunk: Buffer): void => {
    let offset = 0;
    while (offset < chunk.length && pieceIndex < info.pieceCount) {
      const room = pieceSize(pieceIndex) - pieceFilled;
      const take = Math.min(room, chunk.length - offset);
      pieceHash.update(chunk.subarray(offset, offset + take));
      pieceFilled += take;
      offset += take;
      if (pieceFilled === pieceSize(pieceIndex)) finishPiece();
    }
  };

  /** Advance past bytes that are not on disk; the pieces they touch fail. */
  const feedMissing = (byteCount: number): void => {
    let remaining = byteCount;
    while (remaining > 0 && pieceIndex < info.pieceCount) {
      const room = pieceSize(pieceIndex) - pieceFilled;
      const take = Math.min(room, remaining);
      pieceMissing = true;
      pieceFilled += take;
      remaining -= take;
      if (pieceFilled === pieceSize(pieceIndex)) finishPiece();
    }
  };

  const paths = resolveFilePaths(meta, basePath);
  const declaredLengths =
    info.length !== undefined
      ? [info.length]
      : (info.files ?? []).map((file) => file.length);

  for (let i = 0; i < paths.length; i++) {
    const path = paths[i] as string;
    const declared = declaredLengths[i] as number;
    if (!existsSync(path) || !statSync(path).isFile()) {
      missingFiles.push(path);
      feedMissing(declared);
      continue;
    }
    let read = 0;
    const stream = createReadStream(path, { highWaterMark: CHUNK_SIZE });
    for await (const chunk of stream) {
      const buffer = chunk as Buffer;
      // Never let bytes past the declared length bleed into the next piece.
      const remaining = declared - read;
      if (remaining <= 0) break;
      const slice = buffer.subarray(0, Math.min(remaining, buffer.length));
      read += slice.length;
      feed(slice);
    }
    if (read < declared) {
      // Truncated file: the tail of its range is missing.
      feedMissing(declared - read);
    }
  }

  // A trailing partial piece left over when the last file ended mid-piece.
  if (pieceIndex < info.pieceCount && pieceFilled > 0) finishPiece();

  const okPieces = results.filter((r) => r.status === 'ok').length;
  const mismatchedPieces = results.filter((r) => r.status === 'mismatch').length;
  const missingPieces = results.filter((r) => r.status === 'missing').length;

  return {
    totalPieces: info.pieceCount,
    okPieces,
    mismatchedPieces,
    missingPieces,
    percentComplete: info.pieceCount === 0 ? 100 : (okPieces / info.pieceCount) * 100,
    complete: info.pieceCount === 0 || (okPieces === info.pieceCount && missingFiles.length === 0),
    missingFiles,
    pieces: results,
  };
}
