export type PlayerErrorKind = 'hevc' | 'hdr' | 'audio' | 'file' | 'playback';

/** An error the UI can show: a short message plus optional technical detail. */
export class PlayerError extends Error {
  readonly kind: PlayerErrorKind;
  readonly detail?: string;
  constructor(kind: PlayerErrorKind, message: string, detail?: string) {
    super(message);
    this.kind = kind;
    this.detail = detail;
  }
}
