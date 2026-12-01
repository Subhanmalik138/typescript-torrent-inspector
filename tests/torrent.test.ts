import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { describe, it } from 'node:test';
import { encode } from '../src/bencode.js';
import { TorrentError } from '../src/errors.js';
import {
  extractInfoRaw,
  formatSize,
  infoHashHex,
  parseTorrent,
  pieceHashes,
  toMagnet,
} from '../src/torrent.js';
import { buildMultiFileTorrent, buildSingleFileTorrent, sha1Hex } from './fixtures.js';

describe('parseTorrent — single-file torrents', () => {
  it('parses name, size, pieces and trackers', () => {
    const content = Buffer.from('hello torrent world');
    const torrent = buildSingleFileTorrent({
      name: 'hello.txt',
      content,
      pieceLength: 8,
      announce: 'http://tracker.example/announce',
      trackers: [['http://tracker.example/announce'], ['udp://backup.example:1337']],
      comment: 'a test torrent',
      createdBy: 'torrent-inspector tests',
      creationDate: 1700000000,
    });
    const meta = parseTorrent(torrent);
    assert.equal(meta.info.name, 'hello.txt');
    assert.equal(meta.info.totalSize, content.length);
    assert.equal(meta.info.length, content.length);
    assert.equal(meta.info.pieceLength, 8);
    assert.equal(meta.info.pieceCount, Math.ceil(content.length / 8));
    assert.equal(meta.announce, 'http://tracker.example/announce');
    assert.deepEqual(meta.trackers, [
      'http://tracker.example/announce',
      'udp://backup.example:1337',
    ]);
    assert.equal(meta.comment, 'a test torrent');
    assert.equal(meta.createdBy, 'torrent-inspector tests');
    assert.equal(meta.creationDate?.toISOString(), '2023-11-14T22:13:20.000Z');
    assert.deepEqual(pieceHashes(meta.info), [
      sha1Hex(content.subarray(0, 8)),
      sha1Hex(content.subarray(8, 16)),
      sha1Hex(content.subarray(16)),
    ]);
  });

  it('computes the info-hash over the raw info bytes', () => {
    const torrent = buildSingleFileTorrent({ name: 'a.bin', content: Buffer.from('abc'), pieceLength: 16 });
    const meta = parseTorrent(torrent);
    // Our encoder is canonical, so re-encoding the parsed info dict must
    // reproduce the exact bytes that were hashed.
    const infoDict = {
      length: 3,
      name: Buffer.from('a.bin'),
      'piece length': 16,
      pieces: meta.info.pieces,
    };
    assert.equal(meta.infoHash, sha1Hex(encode(infoDict)));
    assert.equal(meta.infoHash, infoHashHex(torrent));
    assert.match(meta.infoHash, /^[0-9a-f]{40}$/);
  });

  it('hashes the raw info span even when keys are not in canonical order', () => {
    // Hand-built torrent with the info keys out of order: a re-encoding
    // would hash different bytes, so this catches naive implementations.
    // One piece (length 5, piece length 5) holding the bytes 'hello'.
    const raw = Buffer.from(
      'd8:announce3:url4:infod4:name4:file12:piece lengthi5e6:pieces20:....................6:lengthi5eee',
      'ascii',
    );
    const pieces = createHash('sha1').update(Buffer.from('hello')).digest();
    const dotAt = raw.indexOf(Buffer.from('....................'));
    pieces.copy(raw, dotAt);
    const meta = parseTorrent(raw);
    assert.equal(meta.info.name, 'file');
    assert.equal(meta.info.length, 5);
    assert.equal(meta.infoHash, sha1Hex(extractInfoRaw(raw)));
    assert.notEqual(meta.infoHash, sha1Hex(encode({
      length: 5,
      name: Buffer.from('file'),
      'piece length': 5,
      pieces,
    })));
  });

  it('builds a magnet link with name and trackers', () => {
    const torrent = buildSingleFileTorrent({
      name: 'my file.txt',
      content: Buffer.from('x'),
      announce: 'http://tracker.example/announce',
    });
    const meta = parseTorrent(torrent);
    assert.equal(
      toMagnet(meta),
      `magnet:?xt=urn:btih:${meta.infoHash}&dn=my%20file.txt&tr=http%3A%2F%2Ftracker.example%2Fannounce`,
    );
  });

  it('reads the private flag', () => {
    const torrent = buildSingleFileTorrent({
      content: Buffer.from('x'),
      private: true,
    });
    assert.equal(parseTorrent(torrent).info.private, true);
    const open = buildSingleFileTorrent({ content: Buffer.from('x') });
    assert.equal(parseTorrent(open).info.private, undefined);
  });

  it('handles an empty file (zero pieces)', () => {
    const torrent = buildSingleFileTorrent({ name: 'empty.bin', content: Buffer.alloc(0) });
    const meta = parseTorrent(torrent);
    assert.equal(meta.info.pieceCount, 0);
    assert.equal(meta.info.totalSize, 0);
    assert.equal(toMagnet(meta).includes('xt=urn:btih:'), true);
  });
});

describe('parseTorrent — multi-file torrents', () => {
  it('parses the file list and sums the total size', () => {
    const torrent = buildMultiFileTorrent({
      name: 'album',
      files: [
        { path: ['01 - intro.mp3'], content: Buffer.from('AAA') },
        { path: ['disc 2', '02 - outro.mp3'], content: Buffer.from('BBBBB') },
      ],
      pieceLength: 4,
    });
    const meta = parseTorrent(torrent);
    assert.equal(meta.info.length, undefined);
    assert.equal(meta.info.totalSize, 8);
    assert.equal(meta.info.pieceCount, 2);
    assert.deepEqual(meta.info.files, [
      { path: ['01 - intro.mp3'], length: 3 },
      { path: ['disc 2', '02 - outro.mp3'], length: 5 },
    ]);
  });
});

describe('parseTorrent — invalid torrents', () => {
  it('rejects empty input, non-dicts and missing info', () => {
    assert.throws(() => parseTorrent(Buffer.alloc(0)), TorrentError);
    assert.throws(() => parseTorrent(Buffer.from('l1:a1:be')), TorrentError);
    assert.throws(() => parseTorrent(encode({ announce: Buffer.from('x') })), TorrentError);
  });

  it('rejects a pieces field that does not match the piece count', () => {
    // 1 hash supplied, but 3 pieces are needed for 10 bytes at length 4.
    const tampered = encode({
      info: {
        length: 10,
        name: Buffer.from('file.bin'),
        'piece length': 4,
        pieces: Buffer.alloc(20),
      },
    });
    assert.throws(() => parseTorrent(tampered), /pieces holds 1 hashes but 3 pieces/);
  });

  it('rejects torrents with both length and files, or neither', () => {
    const both = encode({
      info: {
        length: 1,
        files: [{ length: 1, path: [Buffer.from('a')] }],
        name: Buffer.from('x'),
        'piece length': 1,
        pieces: Buffer.alloc(20),
      },
    });
    assert.throws(() => parseTorrent(both), /both info.length and info.files/);
    const neither = encode({
      info: {
        name: Buffer.from('x'),
        'piece length': 1,
        pieces: Buffer.alloc(0),
      },
    });
    assert.throws(() => parseTorrent(neither), /neither info.length nor info.files/);
  });

  it('rejects bad piece length, bad private flag and empty names', () => {
    const badLength = encode({
      info: { length: 1, name: Buffer.from('x'), 'piece length': 0, pieces: Buffer.alloc(20) },
    });
    assert.throws(() => parseTorrent(badLength), /piece length must be positive/);
    const badPrivate = encode({
      info: {
        length: 1,
        name: Buffer.from('x'),
        'piece length': 1,
        pieces: Buffer.alloc(20),
        private: 2,
      },
    });
    assert.throws(() => parseTorrent(badPrivate), /private must be 0 or 1/);
    const emptyName = encode({
      info: { length: 1, name: Buffer.from(''), 'piece length': 1, pieces: Buffer.alloc(20) },
    });
    assert.throws(() => parseTorrent(emptyName), /name must not be empty/);
  });
});

describe('formatSize', () => {
  it('formats bytes with sensible units', () => {
    assert.equal(formatSize(0), '0 B');
    assert.equal(formatSize(512), '512 B');
    assert.equal(formatSize(1536), '1.5 KB');
    assert.equal(formatSize(5 * 1024 * 1024), '5 MB');
    assert.equal(formatSize(2.5 * 1024 ** 3), '2.5 GB');
  });
});
