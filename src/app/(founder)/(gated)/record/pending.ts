// Browser-only: keeps the recording being made in this browser's IndexedDB, one piece a second,
// so leaving the page, a reload or the phone dropping the tab does not lose a conversation. The
// founder gets it back on /record to save or discard. One unsaved recording at a time.
// Every call fails quietly: without IndexedDB the recorder works as before, from memory.

export type PendingMeta = { mime: "audio/mp4" | "audio/webm"; seconds: number; startedAt: number };

const DB_NAME = "sic-recorder";
const META = "meta";
const CHUNKS = "chunks";
const CURRENT = "current";

function open(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === "undefined") return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        req.result.createObjectStore(META);
        req.result.createObjectStore(CHUNKS);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

/** Runs one read-write or read-only transaction; resolves with fn's result, or null on any failure. */
async function run<T>(mode: IDBTransactionMode, fn: (meta: IDBObjectStore, chunks: IDBObjectStore) => Promise<T> | T): Promise<T | null> {
  const db = await open();
  if (!db) return null;
  try {
    const tx = db.transaction([META, CHUNKS], mode);
    const result = await fn(tx.objectStore(META), tx.objectStore(CHUNKS));
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
    return result;
  } catch {
    return null;
  } finally {
    db.close();
  }
}

const request = <T>(req: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });

/** Starts a new unsaved recording, dropping any older one. */
export async function startPending(meta: PendingMeta): Promise<void> {
  await run("readwrite", (m, c) => {
    c.clear();
    m.put(meta, CURRENT);
  });
}

/** Stores one piece of audio and how long the recording is so far. */
export async function addChunk(seq: number, blob: Blob, seconds: number): Promise<void> {
  await run("readwrite", async (m, c) => {
    c.put(blob, seq);
    const meta = (await request(m.get(CURRENT))) as PendingMeta | undefined;
    if (meta) m.put({ ...meta, seconds }, CURRENT);
  });
}

/** The unsaved recording, pieces in order, or null. */
export async function loadPending(): Promise<{ meta: PendingMeta; chunks: Blob[] } | null> {
  return run("readonly", async (m, c) => {
    const meta = (await request(m.get(CURRENT))) as PendingMeta | undefined;
    if (!meta) return null;
    const keys = (await request(c.getAllKeys())) as number[];
    const values = (await request(c.getAll())) as Blob[];
    const chunks = keys.map((k, i) => [k, values[i]] as const).sort((a, b) => a[0] - b[0]).map((e) => e[1]);
    return chunks.length ? { meta, chunks } : null;
  });
}

export async function clearPending(): Promise<void> {
  await run("readwrite", (m, c) => {
    m.clear();
    c.clear();
  });
}
