import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { promisify } from 'node:util';
import { buildSingleFileTorrent } from './fixtures.js';

const execFileAsync = promisify(execFile);
const CLI = new URL('../src/cli.js', import.meta.url).pathname;
const tempDirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'torrent-cli-'));
  tempDirs.push(dir);
  return dir;
}

after(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop() as string, { recursive: true, force: true });
  }
});

interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

async function runCli(args: string[]): Promise<RunResult> {
  try {
    const { stdout, stderr } = await execFileAsync(process.execPath, [CLI, ...args]);
    return { code: 0, stdout, stderr };
  } catch (error) {
    const failure = error as { code: number; stdout: string; stderr: string };
    return { code: failure.code, stdout: failure.stdout ?? '', stderr: failure.stderr ?? '' };
  }
}

describe('CLI', () => {
  it('inspect prints the metainfo report', async () => {
    const content = Buffer.from('hello cli');
    const dir = tempDir();
    const torrentFile = join(dir, 'test.torrent');
    writeFileSync(
      torrentFile,
      buildSingleFileTorrent({
        name: 'hello.txt',
        content,
        pieceLength: 4,
        announce: 'http://tracker.example/announce',
        comment: 'cli test',
      }),
    );
    const { code, stdout } = await runCli(['inspect', torrentFile]);
    assert.equal(code, 0);
    assert.match(stdout, /Name:\s+hello\.txt/);
    assert.match(stdout, /Info hash:\s+[0-9a-f]{40}/);
    assert.match(stdout, /Pieces:\s+3/);
    assert.match(stdout, /Announce:\s+http:\/\/tracker\.example\/announce/);
    assert.match(stdout, /Magnet:\s+magnet:\?xt=urn:btih:/);
  });

  it('inspect --json prints parseable JSON', async () => {
    const dir = tempDir();
    const torrentFile = join(dir, 'test.torrent');
    writeFileSync(
      torrentFile,
      buildSingleFileTorrent({ name: 'j.bin', content: Buffer.from('data'), pieceLength: 16 }),
    );
    const { code, stdout } = await runCli(['inspect', torrentFile, '--json']);
    assert.equal(code, 0);
    const parsed = JSON.parse(stdout) as { name: string; pieceCount: number; magnet: string };
    assert.equal(parsed.name, 'j.bin');
    assert.equal(parsed.pieceCount, 1);
    assert.match(parsed.magnet, /^magnet:\?xt=urn:btih:/);
  });

  it('magnet prints only the magnet link', async () => {
    const dir = tempDir();
    const torrentFile = join(dir, 'test.torrent');
    writeFileSync(
      torrentFile,
      buildSingleFileTorrent({ name: 'm.bin', content: Buffer.from('data') }),
    );
    const { code, stdout } = await runCli(['magnet', torrentFile]);
    assert.equal(code, 0);
    assert.match(stdout.trim(), /^magnet:\?xt=urn:btih:[0-9a-f]{40}&dn=m\.bin$/);
  });

  it('verify exits 0 for a complete download and 1 for an incomplete one', async () => {
    const content = Buffer.from('verify me please');
    const dir = tempDir();
    const torrentFile = join(dir, 'test.torrent');
    writeFileSync(
      torrentFile,
      buildSingleFileTorrent({ name: 'v.bin', content, pieceLength: 4 }),
    );
    const complete = await runCli(['verify', torrentFile, dir]);
    assert.equal(complete.code, 1); // data file not present yet
    assert.match(complete.stdout, /Status:\s+incomplete/);

    writeFileSync(join(dir, 'v.bin'), content);
    const done = await runCli(['verify', torrentFile, dir]);
    assert.equal(done.code, 0);
    assert.match(done.stdout, /Status:\s+complete/);
    assert.match(done.stdout, /Complete:\s+100\.0%/);
  });

  it('fails with exit code 2 on missing arguments and unknown commands', async () => {
    const noArgs = await runCli(['inspect']);
    assert.equal(noArgs.code, 2);
    const unknown = await runCli(['frobnicate']);
    assert.equal(unknown.code, 2);
    assert.match(unknown.stderr, /unknown command/);
  });

  it('fails with exit code 1 on a corrupt torrent file', async () => {
    const dir = tempDir();
    const torrentFile = join(dir, 'bad.torrent');
    writeFileSync(torrentFile, Buffer.from('this is not bencode'));
    const { code, stderr } = await runCli(['inspect', torrentFile]);
    assert.equal(code, 1);
    assert.match(stderr, /error:/);
  });

  it('--help and --version work', async () => {
    const help = await runCli(['--help']);
    assert.equal(help.code, 0);
    assert.match(help.stdout, /Usage:/);
    const version = await runCli(['--version']);
    assert.equal(version.code, 0);
    assert.match(version.stdout.trim(), /^\d+\.\d+\.\d+$/);
  });
});
