import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { decode, decodeAt, encode, valueSpan } from '../src/bencode.js';
import { TorrentError } from '../src/errors.js';

describe('bencode decoding', () => {
  it('decodes integers, including zero and negatives', () => {
    assert.equal(decode(Buffer.from('i42e')), 42);
    assert.equal(decode(Buffer.from('i0e')), 0);
    assert.equal(decode(Buffer.from('i-17e')), -17);
  });

  it('decodes byte strings as Buffers, including empty ones', () => {
    assert.deepEqual(decode(Buffer.from('4:spam')), Buffer.from('spam'));
    assert.deepEqual(decode(Buffer.from('0:')), Buffer.from(''));
    // Non-UTF-8 bytes survive the round trip untouched.
    assert.deepEqual(
      decode(Buffer.from([0x33, 0x3a, 0xff, 0x00, 0x80])),
      Buffer.from([0xff, 0x00, 0x80]),
    );
  });

  it('decodes nested lists and dicts', () => {
    assert.deepEqual(decode(Buffer.from('l4:spam4:eggse')), [
      Buffer.from('spam'),
      Buffer.from('eggs'),
    ]);
    assert.deepEqual(decode(Buffer.from('d3:cow3:moo4:spam4:eggse')), {
      cow: Buffer.from('moo'),
      spam: Buffer.from('eggs'),
    });
  });

  it('rejects leading zeros in integers', () => {
    assert.throws(() => decode(Buffer.from('i03e')), TorrentError);
    assert.throws(() => decode(Buffer.from('i-03e')), TorrentError);
  });

  it('rejects negative zero', () => {
    assert.throws(() => decode(Buffer.from('i-0e')), TorrentError);
  });

  it('rejects leading zeros in string lengths', () => {
    assert.throws(() => decode(Buffer.from('03:abc')), TorrentError);
  });

  it('rejects truncated values', () => {
    assert.throws(() => decode(Buffer.from('i42')), TorrentError);
    assert.throws(() => decode(Buffer.from('l4:spam')), TorrentError);
    assert.throws(() => decode(Buffer.from('d3:cow3:moo')), TorrentError);
    assert.throws(() => decode(Buffer.from('10:short')), TorrentError);
  });

  it('rejects trailing data after the top-level value', () => {
    assert.throws(() => decode(Buffer.from('i42ei43e')), TorrentError);
  });

  it('rejects invalid tokens and non-string dict keys', () => {
    assert.throws(() => decode(Buffer.from('x')), TorrentError);
    assert.throws(() => decode(Buffer.from('di1e2:abe')), TorrentError);
  });

  it('rejects duplicate dictionary keys', () => {
    assert.throws(() => decode(Buffer.from('d1:a1:x1:a1:ye')), TorrentError);
  });

  it('decodeAt reports the offset just past the value', () => {
    const buf = Buffer.from('i42e4:spam');
    const first = decodeAt(buf, 0);
    assert.equal(first.value, 42);
    assert.equal(first.nextOffset, 4);
    const second = decodeAt(buf, first.nextOffset);
    assert.deepEqual(second.value, Buffer.from('spam'));
    assert.equal(second.nextOffset, buf.length);
  });
});

describe('bencode encoding', () => {
  it('round-trips values', () => {
    const value = {
      announce: Buffer.from('http://tracker.example/announce'),
      info: { length: 1234, name: Buffer.from('file.bin'), 'piece length': 16384 },
      list: [1, Buffer.from('x'), [2]],
    };
    assert.deepEqual(decode(encode(value)), value);
  });

  it('sorts dictionary keys bytewise (canonical form)', () => {
    const encoded = encode({ b: 1, a: 2, 'piece length': 3 }).toString('ascii');
    assert.equal(encoded, 'd1:ai2e1:bi1e12:piece lengthi3ee');
  });

  it('encodes plain strings as UTF-8 byte strings', () => {
    assert.equal(encode('hi').toString('ascii'), '2:hi');
  });

  it('valueSpan skips nested values without decoding them', () => {
    const buf = Buffer.from('d4:infod6:lengthi5e4:name4:filee8:announce3:urle');
    const infoStart = 7; // just after "d4:info"
    const infoEnd = valueSpan(buf, infoStart);
    assert.equal(buf.subarray(infoStart, infoEnd).toString('ascii'), 'd6:lengthi5e4:name4:filee');
  });
});
