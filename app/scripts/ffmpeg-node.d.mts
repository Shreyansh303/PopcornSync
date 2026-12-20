export const readStats: { calls: number; bytes: number; maxPos: number };
export class NodeFile {
  constructor(filePath: string, name: string);
  readonly size: number;
  readonly name: string;
}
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
export function loadCore(opts?: { log?: boolean }): Promise<{ core: FFmpegCore; lines: string[]; loadMs: number }>;
