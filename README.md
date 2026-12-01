# TorrentInspector

A zero-dependency BitTorrent `.torrent` file inspector for Node.js — parse metainfo, compute info-hashes, verify downloaded files piece by piece, and generate magnet links. No runtime dependencies, just the Node standard library.

## Install

```sh
npm install -g typescript-torrent-inspector
```

Or run it from source:

```sh
npm install
npm run build
node dist/src/cli.js --help
```

Requires Node.js 22.6 or later.

## Usage

```sh
# Show everything about a .torrent file
torrent-inspect inspect ubuntu.torrent

# Check the files on disk against the piece hashes
torrent-inspect verify ubuntu.torrent ~/Downloads

# Print the magnet link
torrent-inspect magnet ubuntu.torrent

# Machine-readable output (inspect and verify)
torrent-inspect inspect ubuntu.torrent --json
```

Example output:

```
Name:         ubuntu-24.04-desktop-amd64.iso
Info hash:    2f8c3e1a9b4d6f07a1c5e8b9d0f2a3c4b5d6e7f8
Total size:   5.7 GB (6100000000 bytes)
Piece length: 256 KB (262144 bytes)
Pieces:       23266
Private:      no
Announce:     https://torrent.ubuntu.com/announce
Tracker [0]:  https://torrent.ubuntu.com/announce
Created:      2024-04-25T00:00:00.000Z
Magnet:       magnet:?xt=urn:btih:2f8c3e1a...&dn=ubuntu-24.04-desktop-amd64.iso&tr=...
```

`verify` exits `0` when the download is complete and `1` when pieces are missing or mismatched, so it works as a CI gate. For a single-file torrent the second argument can be the file itself or the directory holding it; for a multi-file torrent it is the directory holding the torrent's root folder.

## Library API

```ts
import { parseTorrent, toMagnet, verifyTorrent } from 'typescript-torrent-inspector';
import { readFileSync } from 'node:fs';

const meta = parseTorrent(readFileSync('ubuntu.torrent'));
console.log(meta.infoHash); // SHA-1 of the raw info dict
console.log(toMagnet(meta)); // magnet:?xt=urn:btih:...

const result = await verifyTorrent(meta, '~/Downloads');
console.log(`${result.percentComplete.toFixed(1)}% complete`);
console.log(result.missingFiles); // files not downloaded yet
```

## Design decisions

- **The info-hash is computed from the raw bytes, not a re-encoding.** The spec defines the info-hash as the SHA-1 of the `info` dictionary exactly as it appears in the file. Re-encoding a parsed dict would hash different bytes whenever a torrent's keys are not in canonical order, so the parser slices the raw `info` span out of the file instead.
- **Byte strings stay `Buffer`s.** Piece hashes and other binary fields are not valid UTF-8, so the bencode decoder returns them as `Buffer` and only dictionary keys (ASCII by spec) decode to `string`. This keeps a corrupted piece hash from being silently mangled by a lossy UTF-8 conversion.
- **The bencode decoder is strict.** Leading zeros in integers and string lengths, `-0`, duplicate dictionary keys, truncated values and trailing garbage are all rejected. A malformed torrent is reported, not guessed at.
- **Verification streams.** Files are read in 64 KiB chunks and hashed incrementally, so checking a multi-gigabyte download never loads it into memory. Missing, truncated and corrupted data are reported as three different outcomes — "not downloaded yet" is not the same problem as "damaged".
- **Zero runtime dependencies.** Everything is Node's standard library (`crypto`, `fs`, `path`). The only dependencies are `typescript` and `@types/node`, used at build/test time.

## Development

```sh
npm test   # builds with tsc, then runs node:test
```

## License

MIT — see [LICENSE](LICENSE).
