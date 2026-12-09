/**
 * The chain itself: how a block is hashed, formed and verified.
 *
 * PERMISSIONED NETWORK, ONE OPERATOR. Four nodes each hold their own copy and
 * must reach a quorum before anything commits (see consensus.ts), but all four
 * run in this deployment, so independence is simulated and the operator is
 * still a single point of trust.
 *
 * What verification actually proves, and nothing more:
 *   · every block is in sequence and names the hash of the one before it,
 *   · every block's hash is the hash of its own contents, so no field was
 *     edited after the fact,
 *   · every block carries a valid signature from the key the actor REGISTERED,
 *     so one party cannot write a block in another's name,
 *   · a party registered its keys once and never swapped them,
 *   · only the party that SUBMITted a document may grant or revoke access to it.
 *
 *   · a quorum of nodes independently validated and signed it, which anyone
 *     can re-check later from the block alone.
 *
 * What it still does not prove: that the operator of all four nodes has not
 * rewritten all four copies together. Separate copies catch one bad node, not
 * one bad operator. That needs the nodes to be run by different organisations.
 */

import { sha256Hex, signHash, verifyHash, type PartyKeys } from "./crypto";
import type { LedgerStorage } from "./storage";
import {
  GENESIS_PREV,
  type Block,
  type BlockPayload,
  type BlockType,
  type ChainStatus,
  type GrantPayload,
  type LedgerParty,
  type RegisterPayload,
  type RevokePayload,
  type SubmitPayload,
} from "./types";

/** The hash covers everything in the block except the hash and the signature. */
export function blockHash(b: Omit<Block, "hash" | "sig">): string {
  return sha256Hex(JSON.stringify([b.seq, b.at, b.type, b.actor, b.payload, b.prevHash]));
}

export async function readChain(storage: LedgerStorage, nodeId: string): Promise<Block[]> {
  const raw = await storage.listBlocks(nodeId);
  const out: Block[] = [];
  for (const line of raw) {
    try {
      out.push(JSON.parse(line) as Block);
    } catch {
      // A line that is not JSON is itself evidence of tampering; keep a
      // placeholder so verification fails at the right sequence number
      // instead of silently skipping it.
      out.push({ seq: out.length + 1, at: "", type: "REGISTER", actor: "", payload: {} as BlockPayload, prevHash: "", hash: "unparseable", sig: "" });
    }
  }
  return out;
}

/**
 * Forms a block on top of a given history and signs it as the acting party.
 * It is not written anywhere: committing it to the network is consensus.ts's
 * job, and it only lands if a quorum of nodes endorses it.
 */
export function makeBlock(chain: Block[], keys: PartyKeys, type: BlockType, payload: BlockPayload): Block {
  const prev = chain[chain.length - 1];
  const base = {
    seq: chain.length + 1,
    at: new Date().toISOString(),
    type,
    actor: keys.partyId,
    payload,
    prevHash: prev ? prev.hash : GENESIS_PREV,
  };
  const hash = blockHash(base);
  return { ...base, hash, sig: signHash(hash, keys.signPrivate) };
}

/* ------------------------------------------------------------------ */
/* Verification                                                        */
/* ------------------------------------------------------------------ */

export interface VerifyOptions {
  /** Also require a quorum of valid node signatures on every block. */
  requireEndorsements?: boolean;
}

export function verifyChain(blocks: Block[], opts: VerifyOptions = {}): ChainStatus {
  const keyOf = new Map<string, string>(); // actor → registered signing key
  const submitter = new Map<string, string>(); // docId → the actor that submitted it
  let prev = GENESIS_PREV;

  const fail = (seq: number | null, reason: string): ChainStatus => ({ ok: false, blocks: blocks.length, problem: { seq, reason } });

  for (const [i, b] of blocks.entries()) {
    const n = i + 1;
    if (b.seq !== n) return fail(n, `block ${n} claims sequence ${b.seq}; a block has been removed, reordered or inserted`);
    if (b.prevHash !== prev) return fail(n, `block ${n} does not link to block ${n - 1}; the chain is broken here`);
    if (blockHash(b) !== b.hash) return fail(n, `block ${n} has been edited since it was written: its contents no longer hash to its recorded hash`);

    // A REGISTER block is self-signed: it is the block that introduces the key,
    // so it is checked against the key inside it and then that key is trusted.
    if (b.type === "REGISTER") {
      const p = b.payload as RegisterPayload;
      if (keyOf.has(b.actor)) return fail(n, `party "${b.actor}" registered keys more than once; a key swap is not allowed`);
      if (!p?.signPublicKey || !p?.boxPublicKey) return fail(n, `block ${n} registers "${b.actor}" without a full key pair`);
      if (!verifyHash(b.hash, b.sig, p.signPublicKey)) return fail(n, `block ${n} is not signed by the key it registers for "${b.actor}"`);
      keyOf.set(b.actor, p.signPublicKey);
    } else {
      const pub = keyOf.get(b.actor);
      if (!pub) return fail(n, `block ${n} is written by "${b.actor}", who has not registered keys on this ledger`);
      if (!verifyHash(b.hash, b.sig, pub)) return fail(n, `block ${n} is not signed by the registered key of "${b.actor}"`);
    }

    if (b.type === "SUBMIT") {
      const p = b.payload as SubmitPayload;
      if (!p?.docId) return fail(n, `block ${n} submits a document with no id`);
      if (submitter.has(p.docId)) return fail(n, `document "${p.docId}" is submitted twice`);
      submitter.set(p.docId, b.actor);
    }

    if (b.type === "GRANT" || b.type === "REVOKE") {
      const p = b.payload as GrantPayload | RevokePayload;
      const owner = submitter.get(p?.docId ?? "");
      if (!owner) return fail(n, `block ${n} changes access to "${p?.docId}", which was never submitted`);
      if (owner !== b.actor)
        return fail(n, `block ${n}: "${b.actor}" tried to change access to a document submitted by "${owner}". Only the submitting party may grant or revoke.`);
    }

    if (opts.requireEndorsements) {
      // Imported lazily: consensus.ts imports this module for its own checks.
      const { endorsementsValid } = require("./consensus") as typeof import("./consensus");
      const e = endorsementsValid(b);
      if (!e.ok)
        return fail(
          n,
          e.bad.length
            ? `block ${n} has an endorsement that does not check out — ${e.bad.join("; ")}`
            : `block ${n} carries only ${e.count} node endorsement(s); the network requires a quorum`,
        );
    }

    prev = b.hash;
  }
  return { ok: true, blocks: blocks.length, problem: null };
}

/* ------------------------------------------------------------------ */
/* Reading the chain's current state                                   */
/* ------------------------------------------------------------------ */

export function partiesOf(blocks: Block[]): LedgerParty[] {
  const out: LedgerParty[] = [];
  for (const b of blocks) {
    if (b.type !== "REGISTER") continue;
    const p = b.payload as RegisterPayload;
    out.push({ id: b.actor, role: p.role, name: p.name, signPublicKey: p.signPublicKey, boxPublicKey: p.boxPublicKey, registeredAt: b.at, seq: b.seq });
  }
  return out;
}

export function submitsOf(blocks: Block[]): SubmitPayload[] {
  return blocks.filter((b) => b.type === "SUBMIT").map((b) => b.payload as SubmitPayload);
}

/**
 * The access state of one document for one reader. The last GRANT or REVOKE
 * wins, so access can be given, taken away and given again.
 */
export function accessFor(blocks: Block[], docId: string, reader: string): { granted: boolean; key: GrantPayload["key"] | null } {
  let granted = false;
  let key: GrantPayload["key"] | null = null;
  for (const b of blocks) {
    if (b.type === "GRANT") {
      const p = b.payload as GrantPayload;
      if (p.docId === docId && p.to === reader) {
        granted = true;
        key = p.key;
      }
    } else if (b.type === "REVOKE") {
      const p = b.payload as RevokePayload;
      if (p.docId === docId && p.to === reader) {
        granted = false;
        key = null;
      }
    }
  }
  return { granted, key };
}
