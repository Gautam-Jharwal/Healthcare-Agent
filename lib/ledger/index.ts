/**
 * The operations a party or the agent performs on the shared document ledger.
 *
 * SINGLE-NODE DEMO LEDGER: tamper-evident, not decentralised.
 *
 * The point of this layer, in one line: a document reaches the pipeline only
 * if the party that submitted it granted the agent access, the stored bytes
 * still hash to what the ledger recorded, and the read itself is written back
 * to the log. Nothing is taken on trust from whoever is operating the UI.
 */

import { randomBytes } from "node:crypto";
import type { CaseBundle, CaseDocument, DocKind } from "../cases";
import { accessFor, appendBlock, partiesOf, readChain, verifyChain } from "./chain";
import {
  decryptDocument,
  encryptDocument,
  fingerprint,
  newDocumentKey,
  sha256Hex,
  unwrapKey,
  wrapKeyFor,
} from "./crypto";
import { AGENT_ID, keysFor, PARTIES, partyDef, passphraseState } from "./parties";
import { getStorage, tamperBlob, type LedgerStorage } from "./storage";
import type {
  AccessPayload,
  Block,
  GrantPayload,
  LedgerCaseSummary,
  RegisterPayload,
  RevokePayload,
  SubmitPayload,
} from "./types";

export const LEDGER_DISCLAIMER =
  "Single-node demo ledger: tamper-evident, not decentralised. One process appends to one log — there is no peer network and no consensus, so the log could still be truncated by whoever controls the store. Editing a block that is already written is what this detects.";

const DOC_KINDS: DocKind[] = ["physician_note", "patient_diary", "lab_report", "ae_form"];

/* ------------------------------------------------------------------ */
/* Registration                                                       */
/* ------------------------------------------------------------------ */

/** Registers any party that is not on the chain yet. Safe to call repeatedly. */
export async function ensureRegistered(storage: LedgerStorage = getStorage()): Promise<{ registered: string[] }> {
  const existing = new Set(partiesOf(await readChain(storage)).map((p) => p.id));
  const registered: string[] = [];
  for (const def of PARTIES) {
    if (existing.has(def.id)) continue;
    const keys = keysFor(def.id);
    const payload: RegisterPayload = {
      role: def.role,
      name: def.name,
      signPublicKey: keys.signPublicKey,
      boxPublicKey: keys.boxPublicKey,
    };
    await appendBlock(storage, keys, "REGISTER", payload);
    registered.push(def.id);
  }
  return { registered };
}

/* ------------------------------------------------------------------ */
/* Submission                                                         */
/* ------------------------------------------------------------------ */

export interface SubmitDocInput {
  title: string;
  kind: DocKind;
  text: string;
}

export interface SubmitResult {
  ledgerCase: string;
  caseLabel: string;
  docIds: string[];
  blocks: number;
}

/**
 * Encrypts each document under its own key, stores the ciphertext, records the
 * submission, then grants the key to the source itself and to the agent.
 *
 * Each submission gets its own ledgerCase id, so submitting the same label
 * twice produces two independent cases rather than merging them.
 */
export async function submitCase(
  source: string,
  caseLabel: string,
  documents: SubmitDocInput[],
  storage: LedgerStorage = getStorage(),
): Promise<SubmitResult> {
  const def = partyDef(source);
  if (!def || def.role !== "source") throw new Error(`"${source}" is not a submitting party on this ledger`);
  if (!documents.length) throw new Error("a submission needs at least one document");

  await ensureRegistered(storage);
  const sourceKeys = keysFor(source);
  const agentKeys = keysFor(AGENT_ID);
  const agentBoxPublic = partiesOf(await readChain(storage)).find((p) => p.id === AGENT_ID)?.boxPublicKey ?? agentKeys.boxPublicKey;

  const label = caseLabel.trim().slice(0, 80) || "Untitled case";
  const ledgerCase = `${label}#${randomBytes(2).toString("hex")}`;
  const docIds: string[] = [];
  let blocks = 0;

  for (const [i, d] of documents.entries()) {
    const text = String(d.text ?? "");
    if (!text.replace(/\s/g, "").length) throw new Error(`document ${i + 1} is empty`);
    const docId = `doc-${randomBytes(5).toString("hex")}`;
    const key = newDocumentKey();
    const blob = encryptDocument(text, key);
    await storage.putBlob(docId, blob);

    const submit: SubmitPayload = {
      docId,
      ledgerCase,
      caseLabel: label,
      title: String(d.title ?? "").trim().slice(0, 120) || `Document ${i + 1}`,
      kind: DOC_KINDS.includes(d.kind) ? d.kind : def.defaultKind,
      cipherHash: sha256Hex(blob),
      bytes: blob.length,
    };
    await appendBlock(storage, sourceKeys, "SUBMIT", submit);
    blocks++;

    // The source keeps its own access, and the agent is granted a separate
    // wrapping of the same key. Revoking one does not touch the other.
    const selfGrant: GrantPayload = { docId, to: source, key: wrapKeyFor(key, sourceKeys.boxPublicKey) };
    await appendBlock(storage, sourceKeys, "GRANT", selfGrant);
    blocks++;
    const agentGrant: GrantPayload = { docId, to: AGENT_ID, key: wrapKeyFor(key, agentBoxPublic) };
    await appendBlock(storage, sourceKeys, "GRANT", agentGrant);
    blocks++;

    docIds.push(docId);
  }

  return { ledgerCase, caseLabel: label, docIds, blocks };
}

/* ------------------------------------------------------------------ */
/* Access control                                                     */
/* ------------------------------------------------------------------ */

/** Re-grants a revoked document. Only the submitting party may do this. */
export async function grantAccess(docId: string, to: string, storage: LedgerStorage = getStorage()): Promise<Block> {
  const chain = await readChain(storage);
  const owner = chain.find((b) => b.type === "SUBMIT" && (b.payload as SubmitPayload).docId === docId)?.actor;
  if (!owner) throw new Error(`document "${docId}" is not on the ledger`);
  const recipient = partiesOf(chain).find((p) => p.id === to);
  if (!recipient) throw new Error(`"${to}" has not registered keys on this ledger`);

  // The document key can only be re-wrapped from an existing grant, and only
  // the owner holds one — which is the point: the server cannot mint access.
  const ownerKeys = keysFor(owner);
  const own = accessFor(chain, docId, owner);
  if (!own.granted || !own.key) throw new Error(`"${owner}" no longer holds a key for "${docId}", so access cannot be re-granted`);
  const docKey = unwrapKey(own.key, ownerKeys.boxPrivate);
  const payload: GrantPayload = { docId, to, key: wrapKeyFor(docKey, recipient.boxPublicKey) };
  return appendBlock(storage, ownerKeys, "GRANT", payload);
}

export async function revokeAccess(docId: string, to: string, reason?: string, storage: LedgerStorage = getStorage()): Promise<Block> {
  const chain = await readChain(storage);
  const owner = chain.find((b) => b.type === "SUBMIT" && (b.payload as SubmitPayload).docId === docId)?.actor;
  if (!owner) throw new Error(`document "${docId}" is not on the ledger`);
  const payload: RevokePayload = { docId, to, reason: reason?.slice(0, 200) };
  return appendBlock(storage, keysFor(owner), "REVOKE", payload);
}

/* ------------------------------------------------------------------ */
/* The agent's read                                                   */
/* ------------------------------------------------------------------ */

export interface AgentRead {
  bundle: CaseBundle;
  denied: { docId: string; title: string; reason: string }[];
  checks: { docId: string; title: string; cipherHash: string; hashMatched: boolean }[];
  accessBlocks: number[];
}

/**
 * Builds a CaseBundle for the pipeline out of the ledger.
 *
 * Order matters and each step can refuse:
 *   1. verify the whole chain — a broken chain stops everything,
 *   2. find the case's submissions,
 *   3. require an active grant to the agent for each one,
 *   4. re-hash the stored blob and compare it with the ledger,
 *   5. unwrap the key and decrypt,
 *   6. write an ACCESS block for every document actually read.
 */
export async function readForAgent(ledgerCase: string, purpose = "ICSR case processing", storage: LedgerStorage = getStorage()): Promise<AgentRead> {
  const chain = await readChain(storage);
  const status = verifyChain(chain);
  if (!status.ok)
    throw new Error(
      `The ledger does not verify (${status.problem?.reason ?? "unknown problem"}). No document was read and the pipeline was not started.`,
    );

  const submits = chain
    .filter((b) => b.type === "SUBMIT" && (b.payload as SubmitPayload).ledgerCase === ledgerCase)
    .map((b) => ({ ...(b.payload as SubmitPayload), submittedAt: b.at }));
  if (!submits.length) throw new Error(`No documents are recorded on the ledger for case "${ledgerCase}".`);

  const agentKeys = keysFor(AGENT_ID);
  const documents: CaseDocument[] = [];
  const denied: AgentRead["denied"] = [];
  const checks: AgentRead["checks"] = [];
  const accessBlocks: number[] = [];

  for (const s of submits) {
    const access = accessFor(chain, s.docId, AGENT_ID);
    if (!access.granted || !access.key) {
      denied.push({ docId: s.docId, title: s.title, reason: "access to this document has been revoked for the agent" });
      continue;
    }

    const blob = await storage.getBlob(s.docId);
    if (!blob) throw new Error(`The stored document for "${s.title}" is missing. Pipeline halted.`);

    const actual = sha256Hex(blob);
    const hashMatched = actual === s.cipherHash;
    checks.push({ docId: s.docId, title: s.title, cipherHash: s.cipherHash, hashMatched });
    if (!hashMatched)
      throw new Error(
        `The stored bytes of "${s.title}" no longer matches the hash recorded on the ledger. Pipeline halted. Recorded ${s.cipherHash.slice(0, 16)}…, found ${actual.slice(0, 16)}….`,
      );

    const key = unwrapKey(access.key, agentKeys.boxPrivate);
    const text = decryptDocument(blob, key);

    documents.push({
      id: s.docId,
      kind: s.kind,
      title: s.title,
      received: s.submittedAt,
      pages: [{ n: 1, text: text.replace(/\r\n?/g, "\n") }],
    });
  }

  if (!documents.length)
    throw new Error(`The agent has no active grant for any document in "${ledgerCase}", so there is nothing it is allowed to read.`);

  for (const d of documents) {
    const payload: AccessPayload = { docId: d.id, ledgerCase, purpose };
    const b = await appendBlock(storage, agentKeys, "ACCESS", payload);
    accessBlocks.push(b.seq);
  }

  const label = submits[0].caseLabel;
  const bundle: CaseBundle = {
    id: ledgerCase,
    label,
    blurb: `Pulled from the shared ledger: ${documents.length} document(s) decrypted after a hash and access check. No reference answer, so accuracy is not scored.`,
    set: "upload",
    documents,
  };
  return { bundle, denied, checks, accessBlocks };
}

/* ------------------------------------------------------------------ */
/* Views for the UI                                                   */
/* ------------------------------------------------------------------ */

export function caseSummaries(blocks: Block[]): LedgerCaseSummary[] {
  const parties = partiesOf(blocks);
  const nameOf = (id: string) => parties.find((p) => p.id === id)?.name ?? id;
  const byCase = new Map<string, LedgerCaseSummary>();

  for (const b of blocks) {
    if (b.type !== "SUBMIT") continue;
    const s = b.payload as SubmitPayload;
    if (!byCase.has(s.ledgerCase))
      byCase.set(s.ledgerCase, {
        ledgerCase: s.ledgerCase,
        caseLabel: s.caseLabel,
        source: b.actor,
        sourceName: nameOf(b.actor),
        at: b.at,
        docs: [],
        readable: 0,
        revoked: 0,
        reads: 0,
      });
    const c = byCase.get(s.ledgerCase)!;
    const access = accessFor(blocks, s.docId, AGENT_ID);
    c.docs.push({ docId: s.docId, title: s.title, kind: s.kind, bytes: s.bytes, agentAccess: access.granted ? "granted" : "revoked" });
  }

  for (const c of byCase.values()) {
    c.readable = c.docs.filter((d) => d.agentAccess === "granted").length;
    c.revoked = c.docs.filter((d) => d.agentAccess === "revoked").length;
  }
  for (const b of blocks) {
    if (b.type !== "ACCESS") continue;
    const p = b.payload as AccessPayload;
    const c = byCase.get(p.ledgerCase);
    if (c) c.reads++;
  }
  return [...byCase.values()].reverse();
}

export interface LedgerPartyView {
  id: string;
  name: string;
  role: string;
  about: string;
  signFingerprint: string;
  boxFingerprint: string;
  registered: boolean;
}

export interface LedgerState {
  disclaimer: string;
  storage: { kind: string; note: string };
  passphrases: { sourcesUsingDefault: boolean; agentUsingDefault: boolean };
  chain: ReturnType<typeof verifyChain>;
  parties: LedgerPartyView[];
  cases: LedgerCaseSummary[];
  blocks: {
    seq: number;
    at: string;
    type: string;
    actor: string;
    actorName: string;
    hash: string;
    prevHash: string;
    sig: string;
    summary: string;
  }[];
}

function describe(b: Block, nameOf: (id: string) => string): string {
  switch (b.type) {
    case "REGISTER": {
      const p = b.payload as RegisterPayload;
      return `${p.name} registered its signing and key-exchange public keys`;
    }
    case "SUBMIT": {
      const p = b.payload as SubmitPayload;
      return `submitted "${p.title}" to ${p.ledgerCase} — ${p.bytes} encrypted bytes, sha256 ${p.cipherHash.slice(0, 12)}…`;
    }
    case "GRANT": {
      const p = b.payload as GrantPayload;
      return `wrapped the key for ${p.docId} to ${nameOf(p.to)}`;
    }
    case "REVOKE": {
      const p = b.payload as RevokePayload;
      return `revoked ${nameOf(p.to)}'s access to ${p.docId}${p.reason ? ` — ${p.reason}` : ""}`;
    }
    case "ACCESS": {
      const p = b.payload as AccessPayload;
      return `read ${p.docId} from ${p.ledgerCase} for ${p.purpose}`;
    }
    default:
      return b.type;
  }
}

export async function ledgerState(storage: LedgerStorage = getStorage()): Promise<LedgerState> {
  const blocks = await readChain(storage);
  const registered = partiesOf(blocks);
  const nameOf = (id: string) => registered.find((p) => p.id === id)?.name ?? id;
  return {
    disclaimer: LEDGER_DISCLAIMER,
    storage: { kind: storage.kind, note: storage.note },
    passphrases: passphraseState(),
    chain: verifyChain(blocks),
    parties: PARTIES.map((def) => {
      const r = registered.find((p) => p.id === def.id);
      return {
        id: def.id,
        name: def.name,
        role: def.role,
        about: def.about,
        signFingerprint: r ? fingerprint(r.signPublicKey) : "—",
        boxFingerprint: r ? fingerprint(r.boxPublicKey) : "—",
        registered: !!r,
      };
    }),
    cases: caseSummaries(blocks),
    blocks: blocks.map((b) => ({
      seq: b.seq,
      at: b.at,
      type: b.type,
      actor: b.actor,
      actorName: nameOf(b.actor),
      hash: b.hash,
      prevHash: b.prevHash,
      sig: b.sig,
      summary: describe(b, nameOf),
    })),
  };
}

/** Demo only. Corrupts a stored blob so the hash check has something to catch. */
export async function tamperDocument(docId: string, storage: LedgerStorage = getStorage()): Promise<{ ok: boolean; at?: number }> {
  return tamperBlob(storage, docId);
}

export { getStorage } from "./storage";
export { AGENT_ID, PARTIES } from "./parties";
