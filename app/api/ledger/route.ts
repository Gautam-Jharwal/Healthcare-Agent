import { NextRequest } from "next/server";
import {
  ensureRegistered,
  grantAccess,
  inspectDocument,
  ledgerState,
  revokeAccess,
  submitCase,
  tamperDocument,
  getStorage,
  AGENT_ID,
  PARTIES,
  type SubmitDocInput,
} from "@/lib/ledger";
import { linkParty, linksAreGuessable, partyForToken, submitLinks } from "@/lib/ledger/links";
import { NODES } from "@/lib/ledger/nodes";
import { corruptNode, repairNode, setOnline, truncateNode } from "@/lib/ledger/consensus";
import type { DocKind } from "@/lib/cases";
import { rateLimited, clientKey } from "@/lib/ratelimit";

export const runtime = "nodejs";
export const maxDuration = 60;
export const dynamic = "force-dynamic";

const KINDS: DocKind[] = ["physician_note", "patient_diary", "lab_report", "ae_form"];
const LIMITS = { docs: 4, chars: 20000, total: 60000 };

function bad(message: string, status = 400) {
  return Response.json({ error: message }, { status });
}

/**
 * GET /api/ledger             → parties, cases, every block, chain status
 * GET /api/ledger?doc=<id>    → which key opens that document, and every step
 * GET /api/ledger?token=<t>   → which party a submission link acts as
 */
export async function GET(req: NextRequest) {
  try {
    const doc = req.nextUrl.searchParams.get("doc");
    if (doc) return Response.json(await inspectDocument(doc));

    const token = req.nextUrl.searchParams.get("token");
    if (token) {
      const partyId = partyForToken(token);
      if (!partyId) return bad("That submission link is not valid. Ask for a current one.", 404);
      return Response.json({ party: linkParty(partyId), guessable: linksAreGuessable(), storage: getStorage().kind });
    }

    await ensureRegistered();
    return Response.json({ ...(await ledgerState()), links: submitLinks(), linksGuessable: linksAreGuessable() });
  } catch (e) {
    return bad(e instanceof Error ? e.message : "the ledger could not be read", 500);
  }
}

/**
 * POST /api/ledger
 *   { action: "submit", source, caseLabel, documents: [{title, kind, text}] }
 *   { action: "grant" | "revoke", docId, to?, reason? }
 *   { action: "tamper", docId }        demo only
 *   { action: "reset" }                demo only
 */
export async function POST(req: NextRequest) {
  if (rateLimited("ledger:" + clientKey(req), 40, 5 * 60 * 1000))
    return bad("Too many ledger writes from this address. Wait a few minutes and try again.", 429);

  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return bad("Request body must be JSON.");
  const action = String(body.action ?? "");

  try {
    if (action === "submit") {
      // Either an operator picking a party on the ledger page, or someone
      // arriving with a submission link, which is the only thing that
      // authorises them to submit in that party's name.
      const token = typeof body.token === "string" ? body.token : null;
      const source = token ? (partyForToken(token) ?? "") : String(body.source ?? "");
      if (token && !source) return bad("That submission link is not valid. Ask for a current one.", 403);
      if (!PARTIES.some((p) => p.id === source && p.role === "source")) return bad("Choose one of the submitting parties.");
      if (token && rateLimited("submitlink:" + clientKey(req), 8, 10 * 60 * 1000))
        return bad("That link has been used several times just now. Wait a few minutes and try again.", 429);
      const raw = body.documents;
      if (!Array.isArray(raw) || raw.length === 0) return bad("Add at least one document.");
      if (raw.length > LIMITS.docs) return bad(`At most ${LIMITS.docs} documents per submission.`);

      let total = 0;
      const documents: SubmitDocInput[] = [];
      for (const [i, d] of raw.entries()) {
        const u = d as { title?: unknown; kind?: unknown; text?: unknown };
        const text = String(u.text ?? "");
        if (!text.replace(/\s/g, "").length) return bad(`Document ${i + 1} is empty.`);
        if (text.length > LIMITS.chars) return bad(`Document ${i + 1} is longer than ${LIMITS.chars.toLocaleString()} characters.`, 413);
        total += text.length;
        documents.push({
          title: String(u.title ?? "").slice(0, 120),
          kind: (KINDS.includes(u.kind as DocKind) ? u.kind : "physician_note") as DocKind,
          text,
        });
      }
      if (total > LIMITS.total) return bad(`The submission totals more than ${LIMITS.total.toLocaleString()} characters.`, 413);

      const result = await submitCase(source, String(body.caseLabel ?? ""), documents);
      // A link submitter gets a receipt only — the ledger's full state is not
      // theirs to see, and they have no reason to need it.
      if (token) {
        const st = await ledgerState();
        return Response.json({ ...result, entries: st.chain.blocks, chainOk: st.chain.ok, storage: st.storage.kind });
      }
      return Response.json({ ...result, state: await ledgerState() });
    }

    if (action === "grant" || action === "revoke") {
      const docId = String(body.docId ?? "");
      if (!docId) return bad("Which document?");
      const to = String(body.to ?? AGENT_ID);
      if (!PARTIES.some((p) => p.id === to)) return bad(`"${to}" is not a party on this ledger.`);
      const block =
        action === "grant"
          ? await grantAccess(docId, to)
          : await revokeAccess(docId, to, typeof body.reason === "string" ? body.reason : undefined);
      return Response.json({ seq: block.seq, type: block.type, state: await ledgerState() });
    }

    if (action === "tamper") {
      const docId = String(body.docId ?? "");
      const r = await tamperDocument(docId);
      if (!r.ok) return bad(`There is no stored document "${docId}" to alter.`, 404);
      return Response.json({
        ok: true,
        at: r.at,
        note: "One byte of the stored ciphertext was flipped. The log is untouched, so the chain still verifies — but the agent's hash check on this document will now fail.",
        state: await ledgerState(),
      });
    }

    if (action === "reset") {
      await getStorage().clear(NODES.map((n) => n.id));
      for (const n of NODES) setOnline(n.id, true);
      await ensureRegistered();
      return Response.json({ ok: true, state: await ledgerState() });
    }

    // ---- network controls, all demo-only ----
    if (action === "node") {
      const nodeId = String(body.nodeId ?? "");
      if (!NODES.some((n) => n.id === nodeId)) return bad(`"${nodeId}" is not a node on this network.`);
      const op = String(body.op ?? "");
      if (op === "offline" || op === "online") {
        setOnline(nodeId, op === "online");
        return Response.json({ ok: true, note: `${nodeId} is now ${op}.`, state: await ledgerState() });
      }
      if (op === "corrupt") {
        const r = await corruptNode(getStorage(), nodeId);
        if (!r.ok) return bad(r.what, 409);
        return Response.json({ ok: true, note: `${r.what} The other nodes still hold the original, so the network outvotes it.`, state: await ledgerState() });
      }
      if (op === "truncate") {
        const r = await truncateNode(getStorage(), nodeId);
        if (!r.ok) return bad(r.what, 409);
        return Response.json({ ok: true, note: `${r.what} This is the attack a single log cannot catch.`, state: await ledgerState() });
      }
      if (op === "repair") {
        const r = await repairNode(getStorage(), nodeId);
        return Response.json({ ok: true, note: `${nodeId} was brought back to the agreed history, ${r.height} entries.`, state: await ledgerState() });
      }
      return bad(`Unknown node operation "${op}".`);
    }

    return bad(`Unknown action "${action}".`);
  } catch (e) {
    return bad(e instanceof Error ? e.message : "the ledger operation failed", 400);
  }
}
