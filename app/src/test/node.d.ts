// Minimal Node typings for the Node-side tests and vite.config.ts (the project does not depend on @types/node).
declare module 'node:fs' {
  export function existsSync(path: string): boolean;
  export function openSync(path: string, flags: string): number;
  export function closeSync(fd: number): void;
  export function fstatSync(fd: number): { size: number };
  export function readSync(fd: number, buffer: Uint8Array, offset: number, length: number, position: number): number;
  export function writeFileSync(path: string, data: Uint8Array | string): void;
  export function mkdirSync(path: string, options?: { recursive?: boolean }): void;
}

declare const process: { env: Record<string, string | undefined> };

declare module 'node:crypto' {
  interface Hash {
    update(data: Uint8Array): Hash;
    digest(): Uint8Array;
  }
  export function createHash(algorithm: string): Hash;
}
