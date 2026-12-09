/**
 * The simulated parties on the demo ledger.
 *
 * Three sources submit documents and one agent reads them. Every key is
 * derived from a passphrase at the moment it is needed, so there is no key
 * file and nothing secret in the store.
 *
 * The passphrases come from the environment. When one is unset the code falls
 * back to a published default so the demo still runs — and says so, loudly,
 * everywhere it is shown. A default passphrase means anyone reading this
 * repository can forge a signature from that party, which is fine for a demo
 * and worth nothing as a security control.
 */

import { deriveParty, type PartyKeys } from "./crypto";
import type { DocKind } from "../cases";

export const PUBLIC_DEFAULT_PASSPHRASE = "sure-demo-do-not-use-in-production";
export const PUBLIC_DEFAULT_AGENT_PASSPHRASE = "sure-agent-demo-do-not-use-in-production";

export const AGENT_ID = "sure-agent";

export interface PartyDef {
  id: string;
  name: string;
  role: "source" | "agent";
  /** What this party would be in a real deployment. */
  about: string;
  /** Document kind this source typically submits, used to prefill the form. */
  defaultKind: DocKind;
}

export const PARTIES: PartyDef[] = [
  {
    id: "st-marys",
    name: "St Mary's Hospital",
    role: "source",
    about: "Treating site. Submits the investigator note.",
    defaultKind: "physician_note",
  },
  {
    id: "city-lab",
    name: "City Diagnostics Lab",
    role: "source",
    about: "Pathology lab. Submits the laboratory report.",
    defaultKind: "lab_report",
  },
  {
    id: "patient-app",
    name: "Patient reporting app",
    role: "source",
    about: "Consumer app. Submits the patient's own diary.",
    defaultKind: "patient_diary",
  },
  {
    id: AGENT_ID,
    name: "SURE agent",
    role: "agent",
    about: "Reads granted documents and writes an ACCESS block for every read.",
    defaultKind: "physician_note",
  },
];

export function partyDef(id: string): PartyDef | undefined {
  return PARTIES.find((p) => p.id === id);
}

export function isSource(id: string): boolean {
  return partyDef(id)?.role === "source";
}

export interface PassphraseState {
  sourcesUsingDefault: boolean;
  agentUsingDefault: boolean;
}

export function passphraseState(): PassphraseState {
  return {
    sourcesUsingDefault: !process.env.SURE_DEMO_PASSPHRASE,
    agentUsingDefault: !process.env.SURE_AGENT_PASSPHRASE,
  };
}

function passphraseFor(partyId: string): string {
  return partyId === AGENT_ID
    ? process.env.SURE_AGENT_PASSPHRASE || PUBLIC_DEFAULT_AGENT_PASSPHRASE
    : process.env.SURE_DEMO_PASSPHRASE || PUBLIC_DEFAULT_PASSPHRASE;
}

/** Derives a party's keys for the length of one request. */
export function keysFor(partyId: string): PartyKeys {
  if (!partyDef(partyId)) throw new Error(`unknown party "${partyId}"`);
  return deriveParty(passphraseFor(partyId), partyId);
}
