// Getting at the files a person picks or drops: a folder (with its Subs/Subtitles folder), several
// files at once, or a drop of either.
import { isSubsDir, type Picked } from '../subs/files.ts';
import { MAX_SRT_BYTES } from '../subs/srt.ts';

type DirHandle = { name: string; values(): AsyncIterable<{ kind: 'file' | 'directory'; name: string; getFile?: () => Promise<File> } & Partial<DirHandle>> };

export const fromFileList = (list: Iterable<File>): Picked[] =>
  [...list].map((file) => ({ name: file.name, dir: file.webkitRelativePath.split('/').slice(1, -1).join('/'), file }));

/**
 * A .srt's bytes; one byte past the limit is enough to be told it is too big. A file that cannot be read
 * (moved, not allowed) comes back empty, so it is refused as unreadable.
 */
export const srtBytes = (file: Blob): Promise<Uint8Array<ArrayBuffer>> =>
  file.slice(0, MAX_SRT_BYTES + 1).arrayBuffer().then((b) => new Uint8Array(b), () => new Uint8Array());

export const canPickFolder = (): boolean => typeof (window as { showDirectoryPicker?: unknown }).showDirectoryPicker === 'function';

/** The folder's files and those of its Subs folders; null when the person closed the picker. */
export async function pickFolder(): Promise<Picked[] | null> {
  let dir: DirHandle;
  try {
    dir = await (window as unknown as { showDirectoryPicker(): Promise<DirHandle> }).showDirectoryPicker();
  } catch (e) {
    if ((e as Error).name === 'AbortError') return null;
    throw e;
  }
  const out: Picked[] = [];
  const read = async (d: DirHandle, path: string) => {
    for await (const entry of d.values()) {
      if (entry.kind === 'file') out.push({ name: entry.name, dir: path, file: await entry.getFile!() });
      else if (!path && isSubsDir(entry.name)) await read(entry as unknown as DirHandle, entry.name);
    }
  };
  await read(dir, '');
  return out;
}

const fileOf = (e: FileSystemFileEntry) => new Promise<File>((ok, fail) => e.file(ok, fail));

async function entriesOf(dir: FileSystemDirectoryEntry): Promise<FileSystemEntry[]> {
  const reader = dir.createReader();
  const all: FileSystemEntry[] = [];
  // readEntries hands them out in batches; an empty one is the end.
  for (;;) {
    const batch = await new Promise<FileSystemEntry[]>((ok, fail) => reader.readEntries(ok, fail));
    if (!batch.length) return all;
    all.push(...batch);
  }
}

/** Call from the drop event itself: the items are gone after it. */
export function fromDrop(data: DataTransfer): Promise<Picked[]> {
  const entries = [...data.items].flatMap((i) => i.webkitGetAsEntry?.() ?? []);
  if (!entries.length) return Promise.resolve(fromFileList(data.files));
  const out: Picked[] = [];
  const read = async (entry: FileSystemEntry, dir: string, depth: number) => {
    if (entry.isFile) out.push({ name: entry.name, dir, file: await fileOf(entry as FileSystemFileEntry) });
    else if (depth === 0 || isSubsDir(entry.name)) {
      // A dropped folder is the top; folders dropped beside other things keep their names.
      const at = isSubsDir(entry.name) ? (dir ? `${dir}/${entry.name}` : entry.name) : entries.length > 1 ? entry.name : '';
      for (const child of await entriesOf(entry as FileSystemDirectoryEntry)) await read(child, at, depth + 1);
    }
  };
  return (async () => {
    for (const e of entries) await read(e, '', 0);
    return out;
  })();
}
