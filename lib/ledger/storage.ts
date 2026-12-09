/**
 * Storage for the ledger: blocks (an append-only list) and encrypted blobs.
 *
 * Two implementations, chosen by what is configured:
 *   upstash  — Upstash / Vercel KV over its REST API, with plain fetch.
 *   memory   — a map on globalThis, for local work and for a deploy with no
 *              store configured. It resets whenever the serverless instance
 *              recycles, which the UI says out loud.
 *
 * Deliberately NOT the filesystem: Vercel's is read-only at runtime and a
 * writable temp directory does not survive the next invocation, so a
 * file-backed ledger would appear to work and then silently lose blocks.
 */

/**
 * Every node keeps its own copy of the log under its own key, so the copies
 * can genuinely drift apart and be compared. Documents are kept once: a blob
 * store is shared infrastructure in the real pattern too, because replicating
 * patient documents to every node is exactly what you must not do.
 */
const BLOCKS_KEY = (nodeId: string) => `sure:ledger:node:${nodeId}:blocks`;
const BLOB_KEY = (docId: string) => `sure:ledger:blob:${docId}`;

export type StorageKind = "upstash" | "memory";

export interface LedgerStorage {
  kind: StorageKind;
  /** Human-readable note for the UI about what this storage guarantees. */
  note: string;
  /** One node's copy of the log. */
  listBlocks(nodeId: string): Promise<string[]>;
  appendBlock(nodeId: string, json: string): Promise<void>;
  /** Replaces a node's whole copy. Used to repair a node, and to corrupt one in the demo. */
  replaceBlocks(nodeId: string, lines: string[]): Promise<void>;
  putBlob(docId: string, blob: Buffer): Promise<void>;
  getBlob(docId: string): Promise<Buffer | null>;
  clear(nodeIds: string[]): Promise<void>;
}

/* ------------------------------------------------------------------ */
/* Upstash REST                                                        */
/* ------------------------------------------------------------------ */

function upstashConfig(): { url: string; token: string } | null {
  const url = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN;
  return url && token ? { url: url.replace(/\/+$/, ""), token } : null;
}

async function command<T>(cfg: { url: string; token: string }, args: (string | number)[]): Promise<T> {
  const res = await fetch(cfg.url, {
    method: "POST",
    headers: { authorization: `Bearer ${cfg.token}`, "content-type": "application/json" },
    body: JSON.stringify(args.map(String)),
    cache: "no-store",
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`ledger store ${res.status}: ${text.slice(0, 180)}`);
  const body = JSON.parse(text) as { result?: T; error?: string };
  if (body.error) throw new Error(`ledger store: ${body.error}`);
  return body.result as T;
}

function upstashStorage(cfg: { url: string; token: string }): LedgerStorage {
  return {
    kind: "upstash",
    note: "Blocks are kept in a hosted key-value store, so the ledger survives a restart and is shared between visitors.",
    async listBlocks(nodeId) {
      return (await command<string[] | null>(cfg, ["LRANGE", BLOCKS_KEY(nodeId), 0, -1])) ?? [];
    },
    async appendBlock(nodeId, json) {
      await command(cfg, ["RPUSH", BLOCKS_KEY(nodeId), json]);
    },
    async replaceBlocks(nodeId, lines) {
      await command(cfg, ["DEL", BLOCKS_KEY(nodeId)]);
      for (const l of lines) await command(cfg, ["RPUSH", BLOCKS_KEY(nodeId), l]);
    },
    async putBlob(docId, blob) {
      await command(cfg, ["SET", BLOB_KEY(docId), blob.toString("base64")]);
    },
    async getBlob(docId) {
      const v = await command<string | null>(cfg, ["GET", BLOB_KEY(docId)]);
      return v ? Buffer.from(v, "base64") : null;
    },
    async clear(nodeIds) {
      const ids = new Set<string>();
      for (const n of nodeIds) {
        for (const b of await this.listBlocks(n)) {
          const d = (JSON.parse(b) as { payload?: { docId?: string } }).payload?.docId;
          if (d) ids.add(d);
        }
        await command(cfg, ["DEL", BLOCKS_KEY(n)]);
      }
      for (const id of ids) await command(cfg, ["DEL", BLOB_KEY(id)]);
    },
  };
}

/* ------------------------------------------------------------------ */
/* In-memory                                                           */
/* ------------------------------------------------------------------ */

interface MemoryStore {
  blocks: Map<string, string[]>;
  blobs: Map<string, Buffer>;
}

const g = globalThis as unknown as { __sureLedger?: MemoryStore };

function memory(): MemoryStore {
  if (!g.__sureLedger) g.__sureLedger = { blocks: new Map(), blobs: new Map() };
  return g.__sureLedger;
}

function memoryStorage(): LedgerStorage {
  return {
    kind: "memory",
    note: "Blocks are kept in this server instance's memory. They are lost when the instance restarts, and a second instance would start an empty ledger.",
    async listBlocks(nodeId) {
      return [...(memory().blocks.get(nodeId) ?? [])];
    },
    async appendBlock(nodeId, json) {
      const m = memory();
      m.blocks.set(nodeId, [...(m.blocks.get(nodeId) ?? []), json]);
    },
    async replaceBlocks(nodeId, lines) {
      memory().blocks.set(nodeId, [...lines]);
    },
    async putBlob(docId, blob) {
      memory().blobs.set(docId, Buffer.from(blob));
    },
    async getBlob(docId) {
      const b = memory().blobs.get(docId);
      return b ? Buffer.from(b) : null;
    },
    async clear() {
      const m = memory();
      m.blocks.clear();
      m.blobs.clear();
    },
  };
}

/* ------------------------------------------------------------------ */

export function getStorage(): LedgerStorage {
  const cfg = upstashConfig();
  return cfg ? upstashStorage(cfg) : memoryStorage();
}

/** Demo only: corrupts a stored blob so the hash check has something to catch. */
export async function tamperBlob(storage: LedgerStorage, docId: string): Promise<{ ok: boolean; at?: number }> {
  const blob = await storage.getBlob(docId);
  if (!blob) return { ok: false };
  // Flip a bit inside the ciphertext body, past the iv and tag, so the change
  // is the kind a careless edit would make rather than an obvious truncation.
  const i = Math.min(blob.length - 1, 28 + Math.floor((blob.length - 28) / 2));
  blob[i] = blob[i] ^ 0x01;
  await storage.putBlob(docId, blob);
  return { ok: true, at: i };
}
