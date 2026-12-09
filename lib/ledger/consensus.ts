/**
 * Consensus: how a block gets committed to a network of nodes rather than
 * written to one log.
 *
 * The flow follows Hyperledger Fabric's shape — propose, endorse, commit:
 *
 *   1. A proposer builds a block on top of the head the network agrees on.
 *   2. Every node is asked to endorse it. Each one validates independently,
 *      against its OWN copy of the log and the full rule set: does it link to
 *      my head, is it signed by the party it claims, is that party allowed to
 *      do this. A node that disagrees refuses and says why.
 *   3. If at least QUORUM nodes endorse, the block commits — with their
 *      signatures inside it — to every node that is online.
 *   4. If fewer endorse, nothing is written anywhere. A minority cannot
 *      commit, which is the entire point.
 *
 * Because the endorsements live in the block, a reader who was not present at
 * commit time can still check that a quorum signed it. That is what makes the
 * log checkable by someone who does not trust the server that served it.
 */

import { signHash, verifyHash } from "./crypto";
import { readChain, verifyChain, blockHash } from "./chain";
import { NODES, QUORUM, nodeKeys, nodePublicKeys } from "./nodes";
import type { LedgerStorage } from "./storage";
import { GENESIS_PREV, type Block, type Endorsement, type NetworkStatus, type NodeStatus } from "./types";

/* ------------------------------------------------------------------ */
/* Which nodes are reachable                                           */
/* ------------------------------------------------------------------ */

/**
 * Demo control: nodes can be taken offline to show what the quorum does.
 * Kept on globalThis rather than on the ledger, because whether a machine is
 * reachable is not a fact about the log.
 */
const g = globalThis as unknown as { __sureOffline?: Set<string> };
function offlineSet(): Set<string> {
  if (!g.__sureOffline) g.__sureOffline = new Set();
  return g.__sureOffline;
}
export function isOnline(nodeId: string): boolean {
  return !offlineSet().has(nodeId);
}
export function setOnline(nodeId: string, online: boolean) {
  if (online) offlineSet().delete(nodeId);
  else offlineSet().add(nodeId);
}
export function onlineNodes(): string[] {
  return NODES.filter((n) => isOnline(n.id)).map((n) => n.id);
}

/* ------------------------------------------------------------------ */
/* One node's view                                                     */
/* ------------------------------------------------------------------ */

export async function nodeChain(storage: LedgerStorage, nodeId: string): Promise<Block[]> {
  return readChain(storage, nodeId);
}

async function headOf(storage: LedgerStorage, nodeId: string): Promise<{ height: number; head: string }> {
  const c = await nodeChain(storage, nodeId);
  return { height: c.length, head: c.length ? c[c.length - 1].hash : GENESIS_PREV };
}

/* ------------------------------------------------------------------ */
/* Endorsement                                                         */
/* ------------------------------------------------------------------ */

export interface EndorsementResult {
  node: string;
  ok: boolean;
  sig?: string;
  reason?: string;
}

/**
 * One node's independent decision on a proposed block.
 *
 * The node does not take the proposer's word for anything: it reads its own
 * copy, appends the candidate to it, and runs the whole verifier. If the
 * result is a valid chain, it signs. This is deliberately expensive and
 * deliberately not shared between nodes.
 */
export async function endorse(storage: LedgerStorage, nodeId: string, candidate: Block): Promise<EndorsementResult> {
  if (!isOnline(nodeId)) return { node: nodeId, ok: false, reason: "node is offline" };
  const mine = await nodeChain(storage, nodeId);

  if (candidate.seq !== mine.length + 1)
    return { node: nodeId, ok: false, reason: `my copy is ${mine.length} entries long, so I expected entry ${mine.length + 1}, not ${candidate.seq}` };

  const myHead = mine.length ? mine[mine.length - 1].hash : GENESIS_PREV;
  if (candidate.prevHash !== myHead)
    return { node: nodeId, ok: false, reason: "it does not build on the head I hold — my copy and the proposer's have diverged" };

  if (blockHash(candidate) !== candidate.hash)
    return { node: nodeId, ok: false, reason: "its contents do not hash to the hash it carries" };

  // The full rule set, run against my own history: party signature,
  // registration, and who is allowed to grant or revoke.
  const check = verifyChain([...mine, candidate], { requireEndorsements: false });
  if (!check.ok) return { node: nodeId, ok: false, reason: check.problem?.reason ?? "it breaks a ledger rule" };

  return { node: nodeId, ok: true, sig: signHash(candidate.hash, nodeKeys(nodeId).signPrivate) };
}

/* ------------------------------------------------------------------ */
/* Commit                                                              */
/* ------------------------------------------------------------------ */

export interface CommitResult {
  block: Block;
  endorsements: Endorsement[];
  refusals: { node: string; reason: string }[];
  committedTo: string[];
}

/**
 * Asks every node to endorse, then commits only on a quorum.
 *
 * A node that refused does not receive the block. It falls behind, which is
 * visible in the network panel and repairable — rather than being silently
 * overwritten, which would defeat the point of keeping separate copies.
 */
export async function commit(storage: LedgerStorage, candidate: Block): Promise<CommitResult> {
  const results: EndorsementResult[] = [];
  for (const n of NODES) results.push(await endorse(storage, n.id, candidate));

  const endorsements: Endorsement[] = results.filter((r) => r.ok && r.sig).map((r) => ({ node: r.node, sig: r.sig! }));
  const refusals = results.filter((r) => !r.ok).map((r) => ({ node: r.node, reason: r.reason ?? "refused" }));

  if (endorsements.length < QUORUM) {
    throw new Error(
      `The network did not reach quorum: ${endorsements.length} of ${NODES.length} nodes endorsed and ${QUORUM} are required. ` +
        `Nothing was written. ${refusals.map((r) => `${r.node}: ${r.reason}`).join("; ")}`,
    );
  }

  const block: Block = { ...candidate, endorsements };
  const line = JSON.stringify(block);
  const committedTo: string[] = [];
  for (const r of results) {
    if (!r.ok) continue;
    await storage.appendBlock(r.node, line);
    committedTo.push(r.node);
  }
  return { block, endorsements, refusals, committedTo };
}

/** Verifies a block's endorsements against the nodes' registered public keys. */
export function endorsementsValid(b: Block): { count: number; ok: boolean; bad: string[] } {
  const keys = nodePublicKeys();
  const bad: string[] = [];
  let count = 0;
  const seen = new Set<string>();
  for (const e of b.endorsements ?? []) {
    if (seen.has(e.node)) { bad.push(`${e.node} endorsed twice`); continue; }
    seen.add(e.node);
    const pub = keys[e.node];
    if (!pub) { bad.push(`${e.node} is not a node on this network`); continue; }
    if (!verifyHash(b.hash, e.sig, pub)) { bad.push(`${e.node}'s signature does not check out`); continue; }
    count++;
  }
  return { count, ok: count >= QUORUM && bad.length === 0, bad };
}

/* ------------------------------------------------------------------ */
/* The network's view of itself                                        */
/* ------------------------------------------------------------------ */

export async function networkStatus(storage: LedgerStorage): Promise<NetworkStatus> {
  const raw: { def: (typeof NODES)[number]; chain: Block[]; online: boolean }[] = [];
  for (const def of NODES) raw.push({ def, chain: await nodeChain(storage, def.id), online: isOnline(def.id) });

  // The majority head is whichever head the most nodes hold. A node that
  // disagrees with it is either behind, or has had its copy altered.
  const tally = new Map<string, number>();
  for (const r of raw) {
    if (!r.online) continue;
    const head = r.chain.length ? r.chain[r.chain.length - 1].hash : GENESIS_PREV;
    tally.set(head, (tally.get(head) ?? 0) + 1);
  }
  let majorityHead: string | null = null;
  let majorityCount = 0;
  for (const [h, n] of tally) if (n > majorityCount) { majorityHead = h; majorityCount = n; }

  const nodes: NodeStatus[] = raw.map((r) => {
    const head = r.chain.length ? r.chain[r.chain.length - 1].hash : GENESIS_PREV;
    const v = verifyChain(r.chain, { requireEndorsements: true });
    return {
      id: r.def.id,
      name: r.def.name,
      operator: r.def.operator,
      about: r.def.about,
      online: r.online,
      height: r.chain.length,
      head,
      chainOk: v.ok,
      problem: v.problem?.reason ?? null,
      agreesWithMajority: r.online && head === majorityHead,
    };
  });

  const healthy = nodes.filter((n) => n.online && n.chainOk && n.agreesWithMajority).length;
  const majorityHeight = raw.find((r) => r.online && (r.chain.length ? r.chain[r.chain.length - 1].hash : GENESIS_PREV) === majorityHead)?.chain.length ?? 0;

  return {
    nodes,
    quorum: QUORUM,
    majorityHead,
    majorityCount,
    height: majorityHeight,
    healthy,
    canCommit: healthy >= QUORUM,
    diverged: nodes.filter((n) => n.online && (!n.chainOk || !n.agreesWithMajority)).map((n) => n.id),
  };
}

/**
 * The chain the network agrees on: the copy held by a healthy node that sits
 * on the majority head. Reads go through this, so a single altered node
 * cannot feed the agent a doctored history.
 */
export async function agreedChain(storage: LedgerStorage): Promise<{ chain: Block[]; from: string; status: NetworkStatus }> {
  const status = await networkStatus(storage);
  if (!status.canCommit)
    throw new Error(
      `The network does not agree on a current state: ${status.healthy} of ${NODES.length} nodes are healthy and ${QUORUM} are required. ` +
        (status.diverged.length ? `Diverged or faulty: ${status.diverged.join(", ")}. ` : "") +
        "No document was read.",
    );
  const good = status.nodes.find((n) => n.online && n.chainOk && n.agreesWithMajority)!;
  return { chain: await nodeChain(storage, good.id), from: good.id, status };
}

/* ------------------------------------------------------------------ */
/* Repair, and the demo's sabotage                                     */
/* ------------------------------------------------------------------ */

/** Copies the agreed history over a node that fell behind or was altered. */
export async function repairNode(storage: LedgerStorage, nodeId: string): Promise<{ height: number }> {
  const { chain } = await agreedChain(storage);
  await storage.replaceBlocks(nodeId, chain.map((b) => JSON.stringify(b)));
  return { height: chain.length };
}

/** Demo only: rewrites one node's copy so the network has a liar to catch. */
export async function corruptNode(storage: LedgerStorage, nodeId: string): Promise<{ ok: boolean; what: string }> {
  const chain = await nodeChain(storage, nodeId);
  if (chain.length < 2) return { ok: false, what: "that node has too little history to alter" };
  const i = Math.max(1, chain.length - 2);
  const edited = chain.map((b, k) => (k === i ? { ...b, at: new Date(Date.parse(b.at) + 1000).toISOString() } : b));
  await storage.replaceBlocks(nodeId, edited.map((b) => JSON.stringify(b)));
  return { ok: true, what: `Entry ${i + 1} on ${nodeId} was edited, so its hash no longer matches its contents.` };
}

/** Demo only: drops a node's most recent entries, the attack a single log cannot catch. */
export async function truncateNode(storage: LedgerStorage, nodeId: string, n = 2): Promise<{ ok: boolean; what: string }> {
  const chain = await nodeChain(storage, nodeId);
  if (chain.length <= n) return { ok: false, what: "that node has too little history to truncate" };
  await storage.replaceBlocks(nodeId, chain.slice(0, chain.length - n).map((b) => JSON.stringify(b)));
  return { ok: true, what: `The last ${n} entries were deleted from ${nodeId}; the other nodes still hold them, which is how it is caught.` };
}
