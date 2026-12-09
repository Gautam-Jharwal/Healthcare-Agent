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
import { accessFor, makeBlock, partiesOf, verifyChain } from "./chain";
import { agreedChain, commit, endorsementsValid, networkStatus } from "./consensus";
import { NODES, QUORUM, nodeDef } from "./nodes";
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

/**
 * Proposes a block to the network and returns it once it has committed.
 * Throws if the nodes do not reach a quorum, in which case nothing was
 * written to any copy.
 */
async function propose(
  storage: LedgerStorage,
  keys: Parameters<typeof makeBlock>[1],
  type: Parameters<typeof makeBlock>[2],
  payload: Parameters<typeof makeBlock>[3],
) {
  const { chain } = await agreedChain(storage);
  const res = await commit(storage, makeBlock(chain, keys, type, payload));
  return res.block;
}

/** The history the network agrees on. Every read goes through this. */
async function currentChain(storage: LedgerStorage) {
  return (await agreedChain(storage)).chain;
}

/* ------------------------------------------------------------------ */
/* Registration                                                       */
/* ------------------------------------------------------------------ */

/** Registers any party that is not on the chain yet. Safe to call repeatedly. */
export async function ensureRegistered(storage: LedgerStorage = getStorage()): Promise<{ registered: string[] }> {
  const existing = new Set(partiesOf(await currentChain(storage)).map((p) => p.id));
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
    await propose(storage, keys, "REGISTER", payload);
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
  /** What the submitter can be shown afterwards: a fingerprint, never the text. */
  receipt: { docId: string; title: string; bytes: number; cipherHash: string; submitSeq: number; grantedTo: string[] }[];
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
  const agentBoxPublic = partiesOf(await currentChain(storage)).find((p) => p.id === AGENT_ID)?.boxPublicKey ?? agentKeys.boxPublicKey;

  const label = caseLabel.trim().slice(0, 80) || "Untitled case";
  const ledgerCase = `${label}#${randomBytes(2).toString("hex")}`;
  const docIds: string[] = [];
  const receipt: SubmitResult["receipt"] = [];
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
    const submitBlock = await propose(storage, sourceKeys, "SUBMIT", submit);
    blocks++;

    // The source keeps its own access, and the agent is granted a separate
    // wrapping of the same key. Revoking one does not touch the other.
    const selfGrant: GrantPayload = { docId, to: source, key: wrapKeyFor(key, sourceKeys.boxPublicKey) };
    await propose(storage, sourceKeys, "GRANT", selfGrant);
    blocks++;
    const agentGrant: GrantPayload = { docId, to: AGENT_ID, key: wrapKeyFor(key, agentBoxPublic) };
    await propose(storage, sourceKeys, "GRANT", agentGrant);
    blocks++;

    docIds.push(docId);
    receipt.push({
      docId,
      title: submit.title,
      bytes: submit.bytes,
      cipherHash: submit.cipherHash,
      submitSeq: submitBlock.seq,
      grantedTo: [def.name, "SURE agent"],
    });
  }

  return { ledgerCase, caseLabel: label, docIds, blocks, receipt };
}

/* ------------------------------------------------------------------ */
/* Access control                                                     */
/* ------------------------------------------------------------------ */

/** Re-grants a revoked document. Only the submitting party may do this. */
export async function grantAccess(docId: string, to: string, storage: LedgerStorage = getStorage()): Promise<Block> {
  const chain = await currentChain(storage);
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
  return propose(storage, ownerKeys, "GRANT", payload);
}

export async function revokeAccess(docId: string, to: string, reason?: string, storage: LedgerStorage = getStorage()): Promise<Block> {
  const chain = await currentChain(storage);
  const owner = chain.find((b) => b.type === "SUBMIT" && (b.payload as SubmitPayload).docId === docId)?.actor;
  if (!owner) throw new Error(`document "${docId}" is not on the ledger`);
  const payload: RevokePayload = { docId, to, reason: reason?.slice(0, 200) };
  return propose(storage, keysFor(owner), "REVOKE", payload);
}

/* ------------------------------------------------------------------ */
/* The agent's read                                                   */
/* ------------------------------------------------------------------ */

export interface AgentRead {
  bundle: CaseBundle;
  denied: { docId: string; title: string; reason: string }[];
  checks: {
    docId: string;
    title: string;
    submittedBy: string;
    cipherHash: string;
    hashMatched: boolean;
    /** Which GRANT entry held the key the agent used, and the ephemeral key it was wrapped with. */
    grantSeq: number | null;
    epkFingerprint: string | null;
  }[];
  accessBlocks: number[];
}

/**
 * What the agent is asked to read: a whole case as submitted, or a set of
 * documents chosen by hand — which is how a real case is assembled, since the
 * site, the lab and the patient each submit separately and nobody submits
 * "the case".
 */
export type ReadTarget = string | { ledgerCase: string } | { docIds: string[]; label?: string };

/** The GRANT entry that currently gives `reader` a key for `docId`. */
function activeGrant(chain: Block[], docId: string, reader: string): { seq: number; key: GrantPayload["key"] } | null {
  let found: { seq: number; key: GrantPayload["key"] } | null = null;
  for (const b of chain) {
    if (b.type === "GRANT") {
      const p = b.payload as GrantPayload;
      if (p.docId === docId && p.to === reader) found = { seq: b.seq, key: p.key };
    } else if (b.type === "REVOKE") {
      const p = b.payload as RevokePayload;
      if (p.docId === docId && p.to === reader) found = null;
    }
  }
  return found;
}

/**
 * Builds a CaseBundle for the pipeline out of the ledger, from a whole case or
 * from a hand-picked set of documents.
 *
 * Order matters and each step can refuse:
 *   1. verify the whole chain — a broken chain stops everything,
 *   2. resolve the documents asked for,
 *   3. require an active grant to the agent for each one,
 *   4. re-hash the stored blob and compare it with the ledger,
 *   5. unwrap the key and decrypt,
 *   6. write an ACCESS block for every document actually read.
 */
export async function readForAgent(target: ReadTarget, purpose = "ICSR case processing", storage: LedgerStorage = getStorage()): Promise<AgentRead> {
  const byCase = typeof target === "string" ? target : "ledgerCase" in target ? target.ledgerCase : null;
  const pickedIds = typeof target === "string" || "ledgerCase" in target ? null : target.docIds;
  const pickedLabel = typeof target === "string" || "ledgerCase" in target ? undefined : target.label;
  // agreedChain refuses unless a quorum of nodes is healthy and on the same
  // head, so a single altered node cannot feed the agent a doctored history.
  const { chain, status: net } = await agreedChain(storage);
  const status = verifyChain(chain, { requireEndorsements: true });
  if (!status.ok)
    throw new Error(
      `The agreed ledger does not verify (${status.problem?.reason ?? "unknown problem"}). No document was read and the pipeline was not started.`,
    );
  void net;

  const all = chain
    .filter((b) => b.type === "SUBMIT")
    .map((b) => ({ ...(b.payload as SubmitPayload), submittedAt: b.at, submittedBy: b.actor }));

  let submits: typeof all;
  let bundleId: string;
  let label: string;

  if (byCase) {
    submits = all.filter((s) => s.ledgerCase === byCase);
    if (!submits.length) throw new Error(`No documents are recorded on the ledger for case "${byCase}".`);
    bundleId = byCase;
    label = submits[0].caseLabel;
  } else {
    // Keep the order the caller chose, and refuse quietly-wrong input rather
    // than silently processing a smaller case than the reviewer selected.
    const wanted = pickedIds!;
    submits = wanted.map((id) => all.find((s) => s.docId === id)).filter((s): s is (typeof all)[number] => !!s);
    const missing = wanted.filter((id) => !all.some((s) => s.docId === id));
    if (missing.length) throw new Error(`${missing.length} selected document(s) are not on the ledger: ${missing.join(", ")}.`);
    if (!submits.length) throw new Error("No documents were selected.");
    const labels = [...new Set(submits.map((s) => s.caseLabel))];
    label = pickedLabel?.trim() || (labels.length === 1 ? labels[0] : `${submits.length} selected documents`);
    bundleId = `${label}#${sha256Hex(wanted.join("|")).slice(0, 4)}`;
  }

  const partyName = (id: string) => partiesOf(chain).find((p) => p.id === id)?.name ?? id;
  const agentKeys = keysFor(AGENT_ID);
  const documents: CaseDocument[] = [];
  const denied: AgentRead["denied"] = [];
  const checks: AgentRead["checks"] = [];
  const accessBlocks: number[] = [];

  for (const s of submits) {
    const grant = activeGrant(chain, s.docId, AGENT_ID);
    if (!grant) {
      denied.push({
        docId: s.docId,
        title: s.title,
        reason: `${partyName(s.submittedBy)} has not granted the agent a key, or has revoked it`,
      });
      continue;
    }

    const blob = await storage.getBlob(s.docId);
    if (!blob) throw new Error(`The stored document for "${s.title}" is missing. Pipeline halted.`);

    const actual = sha256Hex(blob);
    const hashMatched = actual === s.cipherHash;
    checks.push({
      docId: s.docId,
      title: s.title,
      submittedBy: partyName(s.submittedBy),
      cipherHash: s.cipherHash,
      hashMatched,
      grantSeq: grant.seq,
      epkFingerprint: fingerprint(grant.key.epk),
    });
    if (!hashMatched)
      throw new Error(
        `The stored bytes of "${s.title}" no longer matches the hash recorded on the ledger. Pipeline halted. Recorded ${s.cipherHash.slice(0, 16)}…, found ${actual.slice(0, 16)}….`,
      );

    // A wrapping only opens with the key it was made for. If this fails after
    // the grant verified, the agent's key is not the one the grant was wrapped
    // for — almost always because SURE_AGENT_PASSPHRASE changed since then.
    let text: string;
    try {
      text = decryptDocument(blob, unwrapKey(grant.key, agentKeys.boxPrivate));
    } catch {
      throw new Error(
        `The key granted for "${s.title}" at entry ${grant.seq} does not open with the agent's current key. ` +
          `SURE_AGENT_PASSPHRASE has almost certainly changed since the grant was written, and keys are derived from it. ` +
          `Either restore the previous passphrase, or reset the ledger and submit again. Pipeline halted.`,
      );
    }

    documents.push({
      id: s.docId,
      kind: s.kind,
      title: s.title,
      received: s.submittedAt,
      pages: [{ n: 1, text: text.replace(/\r\n?/g, "\n") }],
    });
  }

  if (!documents.length)
    throw new Error(
      byCase
        ? `The agent has no active grant for any document in "${byCase}", so there is nothing it is allowed to read.`
        : "The agent holds no key for any of the selected documents, so there is nothing it is allowed to read.",
    );

  // The ACCESS entry names the case the document was submitted under, so a
  // document's read history stays with it however it was later selected.
  for (const d of documents) {
    const s = submits.find((x) => x.docId === d.id)!;
    const payload: AccessPayload = { docId: d.id, ledgerCase: s.ledgerCase, purpose };
    const b = await propose(storage, agentKeys, "ACCESS", payload);
    accessBlocks.push(b.seq);
  }

  const parties = [...new Set(submits.map((s) => partyName(s.submittedBy)))];
  const bundle: CaseBundle = {
    id: bundleId,
    label,
    blurb: `Pulled from the shared ledger: ${documents.length} document(s) from ${parties.length} part${parties.length === 1 ? "y" : "ies"} (${parties.join(", ")}), decrypted after a hash and access check. No reference answer, so accuracy is not scored.`,
    set: "upload",
    documents,
  };
  return { bundle, denied, checks, accessBlocks };
}

/* ------------------------------------------------------------------ */
/* Key inspector                                                      */
/* ------------------------------------------------------------------ */

export interface KeyHolder {
  to: string;
  toName: string;
  seq: number;
  at: string;
  /** The one-off key this wrapping was made with. Different for every grant. */
  epkFingerprint: string;
  active: boolean;
}

export interface DocumentInspection {
  docId: string;
  title: string;
  kind: DocKind;
  ledgerCase: string;
  caseLabel: string;
  submittedBy: string;
  submittedByName: string;
  submittedAt: string;
  bytes: number;
  cipherHash: string;
  storedHash: string | null;
  hashMatches: boolean;
  agentCanRead: boolean;
  holders: KeyHolder[];
  history: { seq: number; at: string; type: string; actorName: string; detail: string }[];
  /** The actual sequence of operations, with this document's real values in it. */
  howItOpens: { step: string; detail: string; ok: boolean }[];
}

/**
 * Explains, for one document, exactly which key opens it and what the agent
 * does to get at the text. Every fingerprint and hash below is read off this
 * ledger, not illustrative.
 */
export async function inspectDocument(docId: string, storage: LedgerStorage = getStorage()): Promise<DocumentInspection> {
  const chain = await currentChain(storage);
  const status = verifyChain(chain, { requireEndorsements: true });
  const submitBlock = chain.find((b) => b.type === "SUBMIT" && (b.payload as SubmitPayload).docId === docId);
  if (!submitBlock) throw new Error(`Document "${docId}" is not on the ledger.`);
  const s = submitBlock.payload as SubmitPayload;

  const registered = partiesOf(chain);
  const nameOf = (id: string) => registered.find((p) => p.id === id)?.name ?? id;

  const holders: KeyHolder[] = [];
  const history: DocumentInspection["history"] = [];
  for (const b of chain) {
    const p = b.payload as GrantPayload & RevokePayload & AccessPayload;
    if (p?.docId !== docId) continue;
    if (b.type === "SUBMIT")
      history.push({ seq: b.seq, at: b.at, type: b.type, actorName: nameOf(b.actor), detail: `submitted "${s.title}", ${s.bytes} encrypted bytes` });
    if (b.type === "GRANT") {
      const i = holders.findIndex((h) => h.to === p.to);
      const entry: KeyHolder = { to: p.to, toName: nameOf(p.to), seq: b.seq, at: b.at, epkFingerprint: fingerprint(p.key.epk), active: true };
      if (i >= 0) holders[i] = entry;
      else holders.push(entry);
      history.push({ seq: b.seq, at: b.at, type: b.type, actorName: nameOf(b.actor), detail: `wrapped the document key for ${nameOf(p.to)}` });
    }
    if (b.type === "REVOKE") {
      const i = holders.findIndex((h) => h.to === p.to);
      if (i >= 0) holders[i] = { ...holders[i], active: false, seq: b.seq, at: b.at };
      history.push({ seq: b.seq, at: b.at, type: b.type, actorName: nameOf(b.actor), detail: `revoked ${nameOf(p.to)}'s key${p.reason ? ` — ${p.reason}` : ""}` });
    }
    if (b.type === "ACCESS")
      history.push({ seq: b.seq, at: b.at, type: b.type, actorName: nameOf(b.actor), detail: `read it for ${p.purpose}` });
  }

  const blob = await storage.getBlob(docId);
  const storedHash = blob ? sha256Hex(blob) : null;
  const hashMatches = storedHash === s.cipherHash;
  const grant = activeGrant(chain, docId, AGENT_ID);
  const agentBox = registered.find((p) => p.id === AGENT_ID)?.boxPublicKey;
  // Does the passphrase in this environment still rebuild the key the agent
  // registered? If not, every grant written before the change is unopenable.
  const agentKeyMatches = agentBox ? keysFor(AGENT_ID).boxPublicKey === agentBox : null;

  const howItOpens: DocumentInspection["howItOpens"] = [
    {
      step: "1 · Verify the whole log",
      detail: status.ok
        ? `${status.blocks} entries check out on ${QUORUM}+ of ${NODES.length} nodes: order, hash links, party signatures, who may grant what, and a quorum of node endorsements.`
        : `The log does not verify — ${status.problem?.reason}. Nothing is read.`,
      ok: status.ok,
    },
    {
      step: "2 · Find a key the agent may use",
      detail: grant
        ? `Entry ${grant.seq} wrapped this document's key for the SURE agent, using one-off key ${fingerprint(grant.key.epk)}.`
        : `${nameOf(submitBlock.actor)} has not granted the agent a key, or has revoked it. The agent cannot open this document.`,
      ok: !!grant,
    },
    {
      step: "3 · Re-hash the stored bytes",
      detail: !blob
        ? "The stored document is missing."
        : hashMatches
          ? `sha256 of the stored ciphertext is ${s.cipherHash.slice(0, 20)}…, matching what entry ${submitBlock.seq} recorded.`
          : `Recorded ${s.cipherHash.slice(0, 16)}…, found ${storedHash?.slice(0, 16)}…. The run halts here.`,
      ok: hashMatches,
    },
    {
      step: "4 · Rebuild the agent's own key",
      detail:
        `scrypt(SURE_AGENT_PASSPHRASE, "sure-ledger|${AGENT_ID}|box") gives the agent's X25519 private key${agentBox ? `, whose public half is ${fingerprint(agentBox)}` : ""}. ` +
        (agentKeyMatches === false
          ? "This does NOT match the key registered at the start of the log, so the passphrase has changed and nothing granted before the change will open."
          : "It is derived for this request and then discarded."),
      ok: agentKeyMatches !== false,
    },
    {
      step: "5 · Agree a shared secret",
      detail: grant
        ? `X25519 between that private key and the one-off public key ${fingerprint(grant.key.epk)} from entry ${grant.seq}. Only the agent's key produces the same secret.`
        : "Skipped: no key to agree against.",
      ok: !!grant,
    },
    {
      step: "6 · Derive the wrapping key",
      detail: "HKDF-SHA256 over that shared secret, salted with both public keys, gives the AES key that the document key was wrapped under.",
      ok: !!grant,
    },
    {
      step: "7 · Unwrap the document key",
      detail: "AES-256-GCM opens the 32-byte key that this document — and no other — was encrypted with at submission.",
      ok: !!grant,
    },
    {
      step: "8 · Decrypt the document",
      detail: `AES-256-GCM over the stored blob, laid out iv(12) | tag(16) | ciphertext(${Math.max(s.bytes - 28, 0)}). The tag fails if a single byte was altered.`,
      ok: !!grant && hashMatches,
    },
    {
      step: "9 · Record the read",
      detail: "An ACCESS entry is appended, signed by the agent, naming the document and why it was opened.",
      ok: true,
    },
  ];

  return {
    docId,
    title: s.title,
    kind: s.kind,
    ledgerCase: s.ledgerCase,
    caseLabel: s.caseLabel,
    submittedBy: submitBlock.actor,
    submittedByName: nameOf(submitBlock.actor),
    submittedAt: submitBlock.at,
    bytes: s.bytes,
    cipherHash: s.cipherHash,
    storedHash,
    hashMatches,
    agentCanRead: !!grant && hashMatches && status.ok && agentKeyMatches !== false,
    holders,
    history,
    howItOpens,
  };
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
  /** Every node's height and head, and whether the network agrees. */
  network: Awaited<ReturnType<typeof networkStatus>>;
  /** Stored bytes re-hashed against the log, so the page can say so honestly. */
  integrity: { checked: number; mismatched: string[] };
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
    /** Which nodes signed off on this entry, and whether those signatures check out. */
    endorsedBy: string[];
    endorsementsOk: boolean;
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
  const net = await networkStatus(storage);
  const blocks = net.canCommit ? await currentChain(storage) : [];
  const registered = partiesOf(blocks);
  const nameOf = (id: string) => registered.find((p) => p.id === id)?.name ?? id;

  // Re-hash every stored document so the page can say, truthfully, whether the
  // bytes still match the log. Capped so a large ledger cannot stall the page.
  const submits = blocks.filter((b) => b.type === "SUBMIT").map((b) => b.payload as SubmitPayload);
  const mismatched: string[] = [];
  for (const s of submits.slice(0, 40)) {
    const blob = await storage.getBlob(s.docId);
    if (!blob || sha256Hex(blob) !== s.cipherHash) mismatched.push(s.docId);
  }

  return {
    integrity: { checked: Math.min(submits.length, 40), mismatched },
    disclaimer: LEDGER_DISCLAIMER,
    storage: { kind: storage.kind, note: storage.note },
    passphrases: passphraseState(),
    chain: verifyChain(blocks, { requireEndorsements: true }),
    network: net,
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
      endorsedBy: (b.endorsements ?? []).map((e) => nodeDef(e.node)?.name ?? e.node),
      endorsementsOk: endorsementsValid(b).ok,
    })),
  };
}

/** Demo only. Corrupts a stored blob so the hash check has something to catch. */
export async function tamperDocument(docId: string, storage: LedgerStorage = getStorage()): Promise<{ ok: boolean; at?: number }> {
  return tamperBlob(storage, docId);
}

export { getStorage } from "./storage";
export { AGENT_ID, PARTIES } from "./parties";
