// The one interface every consumer of windows uses: the host's own player (LocalProvider, over the
// MKV) and, from T8, the viewer's player (a RemoteProvider, over the room).
import type { SinkWindow } from '../media/mseSink.ts';
import type { StreamHeader } from '../media/streamHeader.ts';

export interface StreamInfo {
  header: StreamHeader;
  /** encodeStreamHeader(header): what is sent to the viewer. */
  encoded: Uint8Array<ArrayBuffer>;
  /** 32 hex characters, see wire.ts: changes with the movie and with every opening of the file. */
  streamId: string;
}

export interface GetOptions {
  /** A seek or a stall: goes before everything not urgent that has not started yet. */
  urgent?: boolean;
  /** Aborting drops the request if its production has not started (it rejects with an AbortError). */
  signal?: AbortSignal;
}

export interface WindowProvider {
  /** The stream header and its id. The same object for the provider's whole life. */
  header(): Promise<StreamInfo>;
  /** Window `index` (0 to header.windows.length - 1), ready for MseSink.appendWindow. */
  get(index: number, opts?: GetOptions): Promise<SinkWindow>;
}

/** Why a window could not be had. `code` is what the viewer sees as the request error. */
export type StreamErrorCode = 'bad-index' | 'unreadable' | 'production-failed' | 'closed' | 'no-stream';

export class StreamError extends Error {
  override name = 'StreamError';
  readonly code: StreamErrorCode;
  /** `cause` keeps the original error (the host's player maps encoder failures from it). */
  constructor(code: StreamErrorCode, message: string, opts?: { cause?: unknown }) {
    super(message, opts);
    this.code = code;
  }
}

export const abortError = (): DOMException => new DOMException('The request was cancelled.', 'AbortError');
export const isAbort = (e: unknown): boolean => (e as { name?: string })?.name === 'AbortError';
