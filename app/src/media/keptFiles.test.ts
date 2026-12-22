import { describe, expect, it } from 'vitest';
import { KeptFiles } from './keptFiles.ts';

function world(answers: (() => Promise<Response>)[]) {
  const asked: string[] = [];
  const blobs: Blob[] = [];
  const files = new KeptFiles({
    fetch: (url) => {
      asked.push(url);
      return (answers.shift() ?? (async () => new Response('x')))();
    },
    address: (blob) => `blob:${blobs.push(blob)}`,
  });
  return { files, asked, blobs };
}

describe('files kept in memory', () => {
  it('asks the site once, however often and at once they are needed', async () => {
    const { files, asked, blobs } = world([async () => new Response('abc')]);
    const both = await Promise.all([files.get('/a.wasm', 'application/wasm'), files.get('/a.wasm', 'application/wasm')]);
    expect(both).toEqual(['blob:1', 'blob:1']);
    expect(await files.get('/a.wasm', 'application/wasm')).toBe('blob:1');
    expect(asked).toEqual(['/a.wasm']);
    expect([await blobs[0]!.text(), blobs[0]!.type]).toEqual(['abc', 'application/wasm']);
    expect(await files.get('/b.js', 'text/javascript')).toBe('blob:2');
  });

  it('a download that failed is not kept', async () => {
    const { files, asked } = world([
      async () => { throw new TypeError('Failed to fetch'); },
      async () => new Response('gone', { status: 404 }),
      async () => new Response('ok'),
    ]);
    await expect(files.get('/a', 'text/javascript')).rejects.toThrow('Failed to fetch');
    await expect(files.get('/a', 'text/javascript')).rejects.toThrow('404');
    expect(await files.get('/a', 'text/javascript')).toBe('blob:1');
    expect(asked.length).toBe(3);
  });
});
