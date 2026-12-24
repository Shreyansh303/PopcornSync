export const readStats: { calls: number; bytes: number; maxPos: number };
export class NodeFile {
  constructor(filePath: string, name: string);
  readonly size: number;
  readonly name: string;
}
/** The page's two converters, or the whole ffmpeg for making and checking films. */
export type Which = 'tools' | 'sound' | 'film';
export interface FFmpegCoreFS {
  writeFile(path: string, data: Uint8Array): void;
  readFile(path: string): Uint8Array;
  unlink(path: string): void;
  mkdir(path: string): void;
  mount(fs: unknown, opts: unknown, mountPoint: string): void;
  filesystems: { WORKERFS: unknown };
}
export interface FFmpegCore {
  exec(...args: string[]): number;
  reset(): void;
  FS: FFmpegCoreFS;
}
export function loadCore(opts?: { log?: boolean; which?: Which }): Promise<{ core: FFmpegCore; lines: string[]; loadMs: number }>;
