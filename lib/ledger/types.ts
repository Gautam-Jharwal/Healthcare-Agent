/**
 * Types for the SURE shared document ledger.
 *
 * SINGLE-NODE DEMO LEDGER: tamper-evident, not decentralised.
 * One process appends to one log. There is no consensus, no replication and no
 * network of peers, so a block can be removed only by someone who can already
 * write to the store — and removing one is *detectable*, because every later
 * block's hash depends on it. That is the whole claim. It is not a blockchain
 * network and nothing here is immutable.
 */

import type { DocKind } from "../cases";

export type BlockType = "REGISTER" | "SUBMIT" | "GRANT" | "REVOKE" | "ACCESS";

/** Public keys a party registers once, as base64 SPKI DER. */
export interface RegisterPayload {
  role: "source" | "agent";
  name: string;
  signPublicKey: string;
  boxPublicKey: string;
}

/**
 * A document submission. The document text is NOT here: only the SHA-256 of
 * the ciphertext, so the ledger can prove later that the stored blob is the
 * one that was submitted.
 */
export interface SubmitPayload {
  docId: string;
  ledgerCase: string;
  caseLabel: string;
  title: string;
  kind: DocKind;
  /** sha256 of the encrypted blob (iv | tag | ciphertext), hex. */
  cipherHash: string;
  bytes: number;
}

/** A document key wrapped for one reader. Only that reader can unwrap it. */
export interface WrappedKey {
  /** Ephemeral X25519 public key, base64 SPKI DER. */
  epk: string;
  iv: string;
  tag: string;
  ct: string;
}

export interface GrantPayload {
  docId: string;
  to: string;
  key: WrappedKey;
}

export interface RevokePayload {
  docId: string;
  to: string;
  reason?: string;
}

/** Written by the agent when it reads a document, so every read is on the log. */
export interface AccessPayload {
  docId: string;
  ledgerCase: string;
  purpose: string;
}

export type BlockPayload =
  | RegisterPayload
  | SubmitPayload
  | GrantPayload
  | RevokePayload
  | AccessPayload;

/** One node's signature over a block's hash, collected before it commits. */
export interface Endorsement {
  node: string;
  sig: string;
}

export interface Block {
  seq: number;
  at: string;
  type: BlockType;
  actor: string;
  payload: BlockPayload;
  prevHash: string;
  hash: string;
  /** Ed25519 signature over `hash` by the acting party, base64. */
  sig: string;
  /**
   * Signatures from the nodes that independently validated this block. They
   * are not part of `hash` — they are made over it — so they can be collected
   * after the block is formed and checked by anyone afterwards.
   */
  endorsements?: Endorsement[];
}

export const GENESIS_PREV = "0".repeat(64);

export interface ChainProblem {
  seq: number | null;
  reason: string;
}

export interface ChainStatus {
  ok: boolean;
  blocks: number;
  problem: ChainProblem | null;
}

/** One node's view of the log, as the network sees it. */
export interface NodeStatus {
  id: string;
  name: string;
  operator: string;
  about: string;
  online: boolean;
  height: number;
  head: string;
  /** Does this node's own copy pass every rule on its own? */
  chainOk: boolean;
  problem: string | null;
  /** Does its head match what most nodes hold? */
  agreesWithMajority: boolean;
}

export interface NetworkStatus {
  nodes: NodeStatus[];
  quorum: number;
  /** The head hash most nodes agree on, and how many hold it. */
  majorityHead: string | null;
  majorityCount: number;
  height: number;
  /** Nodes that are online, verify locally and sit on the majority head. */
  healthy: number;
  canCommit: boolean;
  diverged: string[];
}

export interface LedgerParty {
  id: string;
  role: "source" | "agent";
  name: string;
  signPublicKey: string;
  boxPublicKey: string;
  registeredAt: string;
  seq: number;
}

export interface LedgerCaseSummary {
  ledgerCase: string;
  caseLabel: string;
  source: string;
  sourceName: string;
  at: string;
  docs: { docId: string; title: string; kind: DocKind; bytes: number; agentAccess: "granted" | "revoked" }[];
  readable: number;
  revoked: number;
  reads: number;
}
