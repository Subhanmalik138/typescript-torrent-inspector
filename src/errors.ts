/** Error type for malformed bencode data and invalid .torrent files. */
export class TorrentError extends Error {
  readonly code: string;

  constructor(message: string, code: string) {
    super(message);
    this.name = 'TorrentError';
    this.code = code;
  }
}
