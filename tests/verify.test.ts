import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { parseTorrent } from '../src/torrent.js';
import { verifyTorrent } from '../src/verify.js';
import { buildMultiFileTorrent, buildSingleFileTorrent } from './fixtures.js';

const tempDirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'torrent-inspect-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop() as string, { recursive: true, force: true });
  }
});

describe('verifyTorrent — single-file torrents', () => {
  it('reports a complete download as 100% ok', async () => {
    const content = Buffer.from('The quick brown fox jumps over the lazy dog. '.repeat(20));
    const torrent = buildSingleFileTorrent({ name: 'fox.txt', content, pieceLength: 64 });
    const dir = tempDir();
    writeFileSync(join(dir, 'fox.txt'), content);
    const result = await verifyTorrent(parseTorrent(torrent), dir);
    assert.equal(result.complete, true);
    assert.equal(result.percentComplete, 100);
    assert.equal(result.okPieces, result.totalPieces);
    assert.equal(result.mismatchedPieces, 0);
    assert.equal(result.missingPieces, 0);
    assert.deepEqual(result.missingFiles, []);
  });

  it('accepts the file itself as the target path', async () => {
    const content = Buffer.from('abc'.repeat(10));
    const torrent = buildSingleFileTorrent({ name: 'data.bin', content, pieceLength: 7 });
    const dir = tempDir();
    const file = join(dir, 'data.bin');
    writeFileSync(file, content);
    const result = await verifyTorrent(parseTorrent(torrent), file);
    assert.equal(result.complete, true);
  });

  it('flags exactly the corrupted piece', async () => {
    const content = Buffer.from('A'.repeat(100));
    const torrent = buildSingleFileTorrent({ name: 'a.bin', content, pieceLength: 32 });
    const dir = tempDir();
    const corrupted = Buffer.from(content);
    corrupted[40] = 'B'.charCodeAt(0); // inside piece 1
    writeFileSync(join(dir, 'a.bin'), corrupted);
    const result = await verifyTorrent(parseTorrent(torrent), dir);
    assert.equal(result.complete, false);
    assert.equal(result.okPieces, 3);
    assert.equal(result.mismatchedPieces, 1);
    assert.equal(result.pieces[1]?.status, 'mismatch');
    assert.notEqual(result.pieces[1]?.actual, null);
  });

  it('reports a missing file with all pieces missing', async () => {
    const content = Buffer.from('hello world, this is a test');
    const torrent = buildSingleFileTorrent({ name: 'gone.bin', content, pieceLength: 8 });
    const dir = tempDir();
    const result = await verifyTorrent(parseTorrent(torrent), dir);
    assert.equal(result.complete, false);
    assert.equal(result.missingPieces, result.totalPieces);
    assert.equal(result.percentComplete, 0);
    assert.equal(result.missingFiles.length, 1);
    assert.ok(result.missingFiles[0]?.endsWith('gone.bin'));
  });

  it('treats a truncated file as missing pieces, not mismatches', async () => {
    const content = Buffer.from('0123456789'.repeat(10));
    const torrent = buildSingleFileTorrent({ name: 'cut.bin', content, pieceLength: 16 });
    const dir = tempDir();
    writeFileSync(join(dir, 'cut.bin'), content.subarray(0, 40)); // 2 full pieces + partial
    const result = await verifyTorrent(parseTorrent(torrent), dir);
    assert.equal(result.okPieces, 2);
    assert.equal(result.mismatchedPieces, 0);
    assert.equal(result.missingPieces, 5);
    assert.equal(result.complete, false);
  });

  it('ignores bytes past the declared length', async () => {
    const content = Buffer.from('short');
    const torrent = buildSingleFileTorrent({ name: 's.bin', content, pieceLength: 16 });
    const dir = tempDir();
    writeFileSync(join(dir, 's.bin'), Buffer.concat([content, Buffer.from('EXTRA TRAILING JUNK')]));
    const result = await verifyTorrent(parseTorrent(torrent), dir);
    assert.equal(result.complete, true);
  });
});

describe('verifyTorrent — multi-file torrents', () => {
  it('verifies files in order across piece boundaries', async () => {
    const files = [
      { path: ['a.txt'], content: Buffer.from('AAAA') },
      { path: ['sub', 'b.txt'], content: Buffer.from('BBBBBBBB') },
    ];
    const torrent = buildMultiFileTorrent({ name: 'bundle', files, pieceLength: 5 });
    const dir = tempDir();
    mkdirSync(join(dir, 'bundle', 'sub'), { recursive: true });
    writeFileSync(join(dir, 'bundle', 'a.txt'), files[0]?.content as Buffer);
    writeFileSync(join(dir, 'bundle', 'sub', 'b.txt'), files[1]?.content as Buffer);
    const result = await verifyTorrent(parseTorrent(torrent), dir);
    assert.equal(result.complete, true);
    assert.equal(result.totalPieces, 3); // 12 bytes at 5 bytes/piece, spanning files
  });

  it('reports a missing file mid-bundle as missing pieces only', async () => {
    const files = [
      { path: ['a.txt'], content: Buffer.from('AAAA') },
      { path: ['b.txt'], content: Buffer.from('BBBBBBBB') },
    ];
    const torrent = buildMultiFileTorrent({ name: 'bundle', files, pieceLength: 4 });
    const dir = tempDir();
    mkdirSync(join(dir, 'bundle'), { recursive: true });
    writeFileSync(join(dir, 'bundle', 'a.txt'), files[0]?.content as Buffer);
    // b.txt is not downloaded yet.
    const result = await verifyTorrent(parseTorrent(torrent), dir);
    assert.equal(result.okPieces, 1);
    assert.equal(result.missingPieces, 2);
    assert.equal(result.mismatchedPieces, 0);
    assert.equal(result.missingFiles.length, 1);
  });
});
