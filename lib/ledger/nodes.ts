/**
 * The network: four validating nodes, one per stakeholder.
 *
 * WHAT IS REAL HERE
 * Each node holds its own separate copy of the log, has its own signing key,
 * and validates every proposed block independently against the full rule set.
 * A block commits only when a quorum of nodes has signed it, and those
 * signatures travel inside the block, so anyone can re-check the quorum later
 * without trusting whoever served it. If the copies drift apart, that is
 * detected by comparing them. All of that is ordinary consensus machinery and
 * it genuinely runs.
 *
 * WHAT IS NOT REAL
 * One deployment operates all four nodes. Separate copies in one operator's
 * storage are not four independent organisations: whoever controls this
 * deployment controls every node, so a determined operator could still rewrite
 * all four copies at once. Independence is an operational property, not a
 * code property, and it arrives when St Mary's and the lab run their own node
 * on their own infrastructure — which this design supports and this demo does
 * not do. The UI says so plainly rather than implying otherwise.
 *
 * What the quorum does buy, even here: a single node going wrong — corrupted,
 * stale, offline or lying — is caught and survived rather than believed.
 */

import { deriveParty, type PartyKeys } from "./crypto";
import { PUBLIC_DEFAULT_PASSPHRASE } from "./parties";

export interface NodeDef {
  id: string;
  name: string;
  /** The stakeholder that would run this node in a real deployment. */
  operator: string;
  about: string;
}

export const NODES: NodeDef[] = [
  { id: "node-st-marys", name: "Node A", operator: "St Mary's Hospital", about: "Run by the treating site." },
  { id: "node-city-lab", name: "Node B", operator: "City Diagnostics Lab", about: "Run by the pathology lab." },
  { id: "node-patient-app", name: "Node C", operator: "Patient reporting app", about: "Run by the consumer app vendor." },
  { id: "node-regulator", name: "Node D", operator: "Regulatory observer", about: "A read-only stakeholder that validates but never submits." },
];

/**
 * How many nodes must endorse a block before it commits.
 *
 * 3 of 4 is the classic 2f+1 with f=1: the network keeps working while one
 * node is offline, stale or actively wrong, and stops rather than committing
 * something only a minority accepts.
 */
export const QUORUM = 3;

export function nodeDef(id: string): NodeDef | undefined {
  return NODES.find((n) => n.id === id);
}

function nodePassphrase(): string {
  return process.env.SURE_NODE_PASSPHRASE || process.env.SURE_DEMO_PASSPHRASE || PUBLIC_DEFAULT_PASSPHRASE;
}

/** A node's keys, derived per request like every other key here. */
export function nodeKeys(id: string): PartyKeys {
  if (!nodeDef(id)) throw new Error(`unknown node "${id}"`);
  return deriveParty(nodePassphrase(), `node:${id}`);
}

/** The public signing keys the network validates endorsements against. */
let pubCache: { pass: string; keys: Record<string, string> } | null = null;
export function nodePublicKeys(): Record<string, string> {
  const pass = nodePassphrase();
  if (pubCache && pubCache.pass === pass) return pubCache.keys;
  const out: Record<string, string> = {};
  for (const n of NODES) out[n.id] = nodeKeys(n.id).signPublicKey;
  pubCache = { pass, keys: out };
  return out;
}
