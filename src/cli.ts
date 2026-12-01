#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { formatSize, parseTorrent, toMagnet } from './torrent.js';
import { verifyTorrent } from './verify.js';

const VERSION = '1.0.0';

const USAGE = `torrent-inspect ${VERSION} — inspect BitTorrent .torrent files

Usage:
  torrent-inspect inspect <file.torrent> [--json]   Show metainfo, trackers and pieces
  torrent-inspect verify <file.torrent> <path> [--json]
                                                    Check downloaded files against piece hashes
                                                    (<path> is the file itself, or the directory
                                                    holding it, for single-file torrents)
  torrent-inspect magnet <file.torrent>              Print the magnet link
  torrent-inspect --help | --version

Exit codes: 0 ok · 1 the torrent or the data is invalid/incomplete · 2 usage error`;

function fail(message: string, code = 1): never {
  console.error(`error: ${message}`);
  process.exit(code);
}

function readTorrent(path: string): Buffer {
  try {
    return readFileSync(path);
  } catch (error) {
    fail(`cannot read ${path}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function inspect(file: string, json: boolean): void {
  const meta = parseTorrent(readTorrent(file));
  if (json) {
    console.log(
      JSON.stringify(
        {
          name: meta.info.name,
          infoHash: meta.infoHash,
          totalSize: meta.info.totalSize,
          pieceLength: meta.info.pieceLength,
          pieceCount: meta.info.pieceCount,
          private: meta.info.private ?? false,
          files:
            meta.info.files ??
            [{ path: [meta.info.name], length: meta.info.length as number }],
          announce: meta.announce,
          trackers: meta.trackers,
          comment: meta.comment,
          createdBy: meta.createdBy,
          creationDate: meta.creationDate?.toISOString(),
          magnet: toMagnet(meta),
        },
        null,
        2,
      ),
    );
    return;
  }
  const { info } = meta;
  const lines = [
    `Name:         ${info.name}`,
    `Info hash:    ${meta.infoHash}`,
    `Total size:   ${formatSize(info.totalSize)} (${info.totalSize} bytes)`,
    `Piece length: ${formatSize(info.pieceLength)} (${info.pieceLength} bytes)`,
    `Pieces:       ${info.pieceCount}`,
    `Private:      ${info.private === true ? 'yes' : 'no'}`,
  ];
  if (info.files !== undefined) {
    lines.push(`Files:        ${info.files.length}`);
    for (const entry of info.files) {
      lines.push(`  ${formatSize(entry.length).padStart(10)}  ${entry.path.join('/')}`);
    }
  }
  if (meta.announce !== undefined) lines.push(`Announce:     ${meta.announce}`);
  if (meta.announceList !== undefined) {
    for (const [i, tier] of meta.announceList.entries()) {
      for (const url of tier) lines.push(`Tracker [${i}]:  ${url}`);
    }
  }
  if (meta.comment !== undefined) lines.push(`Comment:      ${meta.comment}`);
  if (meta.createdBy !== undefined) lines.push(`Created by:   ${meta.createdBy}`);
  if (meta.creationDate !== undefined) {
    lines.push(`Created:      ${meta.creationDate.toISOString()}`);
  }
  lines.push(`Magnet:       ${toMagnet(meta)}`);
  console.log(lines.join('\n'));
}

async function verify(file: string, target: string, json: boolean): Promise<void> {
  const meta = parseTorrent(readTorrent(file));
  const result = await verifyTorrent(meta, target);
  if (json) {
    console.log(
      JSON.stringify(
        {
          name: meta.info.name,
          infoHash: meta.infoHash,
          totalPieces: result.totalPieces,
          okPieces: result.okPieces,
          mismatchedPieces: result.mismatchedPieces,
          missingPieces: result.missingPieces,
          percentComplete: result.percentComplete,
          complete: result.complete,
          missingFiles: result.missingFiles,
          pieces: result.pieces,
        },
        null,
        2,
      ),
    );
  } else {
    console.log(`Name:      ${meta.info.name}`);
    console.log(`Pieces:    ${result.okPieces}/${result.totalPieces} ok`);
    console.log(`Complete:  ${result.percentComplete.toFixed(1)}%`);
    if (result.mismatchedPieces > 0) {
      const bad = result.pieces.filter((p) => p.status === 'mismatch').map((p) => p.index);
      console.log(`Mismatched pieces: ${bad.join(', ')}`);
    }
    if (result.missingFiles.length > 0) {
      console.log('Missing files:');
      for (const missing of result.missingFiles) console.log(`  ${missing}`);
    }
    console.log(result.complete ? 'Status:    complete' : 'Status:    incomplete');
  }
  if (!result.complete) process.exit(1);
}

function main(): void {
  const args = process.argv.slice(2);
  const json = args.includes('--json');
  const positional = args.filter((a) => a !== '--json');

  const command = positional[0];
  if (command === '--help' || command === '-h' || command === undefined) {
    console.log(USAGE);
    return;
  }
  if (command === '--version' || command === '-V') {
    console.log(VERSION);
    return;
  }

  if (command === 'inspect') {
    const file = positional[1];
    if (file === undefined) fail('inspect needs a .torrent file', 2);
    try {
      inspect(file, json);
    } catch (error) {
      fail(error instanceof Error ? error.message : String(error));
    }
    return;
  }

  if (command === 'verify') {
    const file = positional[1];
    const target = positional[2];
    if (file === undefined || target === undefined) {
      fail('verify needs a .torrent file and a path to the downloaded data', 2);
    }
    verify(file, target, json).catch((error: unknown) => {
      fail(error instanceof Error ? error.message : String(error));
    });
    return;
  }

  if (command === 'magnet') {
    const file = positional[1];
    if (file === undefined) fail('magnet needs a .torrent file', 2);
    try {
      console.log(toMagnet(parseTorrent(readTorrent(file))));
    } catch (error) {
      fail(error instanceof Error ? error.message : String(error));
    }
    return;
  }

  fail(`unknown command: ${command}\n${USAGE}`, 2);
}

main();
