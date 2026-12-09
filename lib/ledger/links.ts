/**
 * Submission links.
 *
 * A party's link is the only thing standing between a stranger and the right
 * to submit in that party's name, because this demo has no sign-up and no
 * login. That makes the link a **bearer credential**: whoever holds it can
 * submit as that party, and anyone they forward it to can too.
 *
 * In a real deployment this is where authentication goes — each organisation
 * signs in, holds its own key, and submits under its own identity. A link is
 * the smallest honest stand-in for that, and the UI says so wherever a link
 * is shown.
 *
 * The token is derived, not stored: sha256 over a server secret and the party
 * id. So links are stable across restarts, survive the in-memory store being
 * wiped, and nothing extra has to be persisted. Change the secret and every
 * link changes with it.
 */

import { createHash } from "node:crypto";
import { PARTIES, PUBLIC_DEFAULT_PASSPHRASE, partyDef } from "./parties";

function linkSecret(): string {
  return process.env.SURE_LINK_SECRET || process.env.SURE_DEMO_PASSPHRASE || PUBLIC_DEFAULT_PASSPHRASE;
}

/** True when the links can be worked out by anyone who read this repository. */
export function linksAreGuessable(): boolean {
  return !process.env.SURE_LINK_SECRET && !process.env.SURE_DEMO_PASSPHRASE;
}

export function tokenFor(partyId: string): string {
  return createHash("sha256").update(`${linkSecret()}|submit-link|${partyId}`).digest("hex").slice(0, 20);
}

/** The party a token admits, or null. Compared against every party, so a made-up token resolves to nothing. */
export function partyForToken(token: string): string | null {
  const t = String(token ?? "").trim().toLowerCase();
  if (t.length !== 20) return null;
  for (const p of PARTIES) if (p.role === "source" && tokenFor(p.id) === t) return p.id;
  return null;
}

export interface SubmitLink {
  partyId: string;
  name: string;
  about: string;
  token: string;
  path: string;
}

export function submitLinks(): SubmitLink[] {
  return PARTIES.filter((p) => p.role === "source").map((p) => ({
    partyId: p.id,
    name: p.name,
    about: p.about,
    token: tokenFor(p.id),
    path: `/submit/${tokenFor(p.id)}`,
  }));
}

export function linkParty(partyId: string) {
  const d = partyDef(partyId);
  if (!d) return null;
  return { id: d.id, name: d.name, about: d.about, defaultKind: d.defaultKind };
}
