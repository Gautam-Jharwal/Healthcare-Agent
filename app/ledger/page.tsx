"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import Header from "@/components/Header";
import LedgerFlow, { flowFromLedger } from "@/components/LedgerFlow";
import { DOC_KIND_LABEL, type DocKind } from "@/lib/cases";
import type { LedgerCaseSummary } from "@/lib/ledger/types";
import type { DocumentInspection } from "@/lib/ledger";

type Inspection = DocumentInspection;
type PartyView = { id: string; name: string; role: string; about: string; signFingerprint: string; boxFingerprint: string; registered: boolean };
type BlockView = { seq: number; at: string; type: string; actor: string; actorName: string; hash: string; prevHash: string; sig: string; summary: string; endorsedBy: string[]; endorsementsOk: boolean };
type LinkView = { partyId: string; name: string; about: string; token: string; path: string };
type State = {
  disclaimer: string;
  storage: { kind: string; note: string };
  passphrases: { sourcesUsingDefault: boolean; agentUsingDefault: boolean };
  chain: { ok: boolean; blocks: number; problem: { seq: number | null; reason: string } | null };
  network: {
    nodes: { id: string; name: string; operator: string; about: string; online: boolean; height: number; head: string; chainOk: boolean; problem: string | null; agreesWithMajority: boolean }[];
    quorum: number; majorityHead: string | null; majorityCount: number; height: number; healthy: number; canCommit: boolean; diverged: string[];
  };
  integrity: { checked: number; mismatched: string[] };
  parties: PartyView[];
  cases: LedgerCaseSummary[];
  blocks: BlockView[];
  links?: LinkView[];
  linksGuessable?: boolean;
  error?: string;
};

interface DraftDoc { title: string; kind: DocKind; text: string }
const BLANK: DraftDoc = { title: "", kind: "physician_note", text: "" };

/** Synthetic documents, written for this demo. No real patient data. */
const SAMPLES: Record<string, { label: string; docs: DraftDoc[] }> = {
  "st-marys": {
    label: "Angioedema after ramipril",
    docs: [{
      title: "Investigator note — Site 04",
      kind: "physician_note",
      text: [
        "INVESTIGATOR NOTE — Site 04 — St Mary's Hospital",
        "Patient code: LG-2026-0042. Male, 58 years. Weight 81 kg.",
        "Reporter: Dr M. Iyer, Consultant Physician, Site 04.",
        "",
        "Indication: hypertension.",
        "Suspect product: Ramipril 5 mg oral, once daily.",
        "Therapy start: 2 February 2026. Therapy stop: 19 February 2026.",
        "",
        "Narrative: The patient attended on 19 February 2026 with swelling of the",
        "lips and tongue that began on 18 February 2026. He reported difficulty",
        "swallowing but no stridor. He was admitted for airway observation on",
        "19 February 2026 and treated with intravenous corticosteroid.",
        "",
        "Ramipril was discontinued on 19 February 2026. The swelling settled over",
        "the following two days and no further episode was recorded.",
        "",
        "Assessment: Angioedema. No rechallenge was attempted and none is planned.",
        "Outcome: recovered on 22 February 2026.",
        "Concomitant medications: amlodipine 5 mg daily.",
        "Relevant medical history: no previous drug allergy on record.",
      ].join("\n"),
    }],
  },
  "city-lab": {
    label: "Angioedema after ramipril",
    docs: [{
      title: "Laboratory report — 20 Feb 2026",
      kind: "lab_report",
      text: [
        "LABORATORY REPORT — City Diagnostics Lab",
        "Patient code: LG-2026-0042   Sample type: Serum",
        "Date of collection: 20 February 2026   Date of report: 20 February 2026",
        "",
        "Complete Blood Count",
        "Haemoglobin 14.1 g/dL (ref 13.0 - 17.0)",
        "Total WBC count 9,400 /uL (ref 4,000 - 11,000)",
        "Eosinophils 3.2 % (ref 1 - 4)",
        "Platelet count 268,000 /uL (ref 150,000 - 450,000)",
        "",
        "Biochemistry",
        "Serum creatinine 1.0 mg/dL (ref 0.6 - 1.3)",
        "Serum potassium 4.6 mmol/L (ref 3.5 - 5.1)",
        "C-reactive protein 12 mg/L (ref 0 - 5) HIGH",
        "",
        "Comment: mildly raised C-reactive protein. No eosinophilia.",
      ].join("\n"),
    }],
  },
  "patient-app": {
    label: "Angioedema after ramipril",
    docs: [{
      title: "Patient diary extract",
      kind: "patient_diary",
      text: [
        "MY HEALTH DIARY — LG-2026-0042",
        "",
        "18 Feb — Lips feel puffy this evening. Tongue feels thick.",
        "19 Feb — Face and tongue swollen, hard to swallow. Went to hospital.",
        "20 Feb — Still in hospital, swelling going down. Steroid drip.",
        "22 Feb — Swelling gone. Told to stop the blood pressure tablet.",
      ].join("\n"),
    }],
  },
};

const TYPE_CHIP: Record<string, string> = {
  REGISTER: "st-info", SUBMIT: "st-sourced", GRANT: "st-human", REVOKE: "st-conflict", ACCESS: "st-adjudicated",
};
const short = (h: string) => (h && h.length > 12 ? `${h.slice(0, 8)}…${h.slice(-4)}` : h || "—");

/* ------------------------------------------------------------------ */

function KeyPanel({ docId, data, loading }: { docId: string; data: Inspection | null; loading: boolean }) {
  if (loading) return <p className="small muted" style={{ marginTop: 10 }}>Reading the ledger for {docId}…</p>;
  if (!data) return null;
  return (
    <div className="key-panel">
      <div className="row head">
        <div>
          <b>How the agent opens “{data.title}”</b>
          <div className="small muted">
            Submitted by {data.submittedByName} · {data.bytes.toLocaleString()} encrypted bytes
          </div>
        </div>
        <span className={`chip ${data.agentCanRead ? "st-sourced" : "st-conflict"}`}>{data.agentCanRead ? "readable" : "not readable"}</span>
      </div>

      <h4 className="kp-h">Who holds a key</h4>
      <p className="small muted">
        The document is encrypted once, under a random key made at submission. That key is wrapped separately for each reader, so a reader can be
        added or removed without re-encrypting anything.
      </p>
      <table className="matrix ledger-table">
        <thead>
          <tr>
            <th style={{ textAlign: "left" }}>Reader</th>
            <th style={{ textAlign: "left" }}>Wrapped with one-off key</th>
            <th style={{ textAlign: "left" }}>Recorded</th>
            <th>Usable</th>
          </tr>
        </thead>
        <tbody>
          {data.holders.map((h) => (
            <tr key={h.to}>
              <td style={{ textAlign: "left" }}>{h.toName}</td>
              <td style={{ textAlign: "left" }}><code className="fp">{h.epkFingerprint}</code></td>
              <td style={{ textAlign: "left" }}>entry {h.seq}</td>
              <td className={h.active ? "ok" : "no"}>{h.active ? "yes" : "revoked"}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <h4 className="kp-h">The steps, with this document&apos;s real values</h4>
      <ol className="kp-steps">
        {data.howItOpens.map((s) => (
          <li key={s.step} className={s.ok ? "ok" : "no"}><b>{s.step}</b><span>{s.detail}</span></li>
        ))}
      </ol>

      <h4 className="kp-h">Everything the log says about this document</h4>
      <ul className="kp-hist">
        {data.history.map((h) => (
          <li key={h.seq}><span className="muted">entry {h.seq}</span> · <b>{h.type}</b> · {h.actorName} {h.detail}</li>
        ))}
      </ul>
    </div>
  );
}

/* ------------------------------------------------------------------ */

export default function LedgerPage() {
  const [state, setState] = useState<State | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [about, setAbout] = useState(false);
  const [origin, setOrigin] = useState("");

  const [source, setSource] = useState("st-marys");
  const [caseLabel, setCaseLabel] = useState("");
  const [docs, setDocs] = useState<DraftDoc[]>([{ ...BLANK }]);
  const [composing, setComposing] = useState(false);

  const [selected, setSelected] = useState<string[]>([]);
  const [assembleLabel, setAssembleLabel] = useState("");
  const [inspectId, setInspectId] = useState<string | null>(null);
  const [inspection, setInspection] = useState<Inspection | null>(null);
  const [inspectBusy, setInspectBusy] = useState(false);

  const [partiesHidden, setPartiesHidden] = useState(false);
  const [logHidden, setLogHidden] = useState(false);

  useEffect(() => { try { setOrigin(window.location.origin); } catch {} }, []);

  const load = useCallback(async () => {
    try {
      const r = await fetch("/api/ledger", { cache: "no-store" });
      const j = (await r.json()) as State;
      if (!r.ok) throw new Error(j.error ?? "The ledger could not be read.");
      setState(j);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "The ledger could not be read.");
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  async function act(label: string, body: Record<string, unknown>, done?: (j: Record<string, unknown>) => void) {
    setBusy(label); setErr(null); setMsg(null);
    try {
      const r = await fetch("/api/ledger", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      const j = (await r.json()) as Record<string, unknown> & { error?: string; state?: State };
      if (!r.ok) throw new Error(j.error ?? "That did not work.");
      if (j.state) setState(j.state);
      done?.(j);
      if (inspectId) inspect(inspectId, true);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "That did not work.");
    } finally {
      setBusy(null);
    }
  }

  async function inspect(docId: string, refresh = false) {
    if (!refresh && inspectId === docId) { setInspectId(null); setInspection(null); return; }
    setInspectId(docId); if (!refresh) setInspection(null); setInspectBusy(!refresh);
    try {
      const r = await fetch(`/api/ledger?doc=${encodeURIComponent(docId)}`, { cache: "no-store" });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error ?? "That document could not be inspected.");
      setInspection(j as Inspection);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "That document could not be inspected.");
      setInspectId(null);
    } finally {
      setInspectBusy(false);
    }
  }

  const allDocs = useMemo(
    () => (state?.cases ?? []).flatMap((c) => c.docs.map((d) => ({ ...d, ledgerCase: c.ledgerCase, caseLabel: c.caseLabel, sourceName: c.sourceName }))),
    [state],
  );
  const picked = useMemo(() => selected.map((id) => allDocs.find((d) => d.docId === id)).filter((d): d is (typeof allDocs)[number] => !!d), [selected, allDocs]);
  const pickedParties = useMemo(() => [...new Set(picked.map((d) => d.sourceName))], [picked]);
  const defaultAssembleLabel = useMemo(() => {
    const labels = [...new Set(picked.map((d) => d.caseLabel))];
    return labels.length === 1 ? labels[0] : `${picked.length} selected documents`;
  }, [picked]);

  const toggleOne = (id: string) => setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));

  const flow = useMemo(
    () =>
      flowFromLedger({
        chainOk: (state?.chain.ok ?? true) && (state?.network.canCommit ?? true),
        submissions: state?.network.canCommit === false ? 1 : allDocs.length,
        reads: (state?.cases ?? []).reduce((n, c) => n + c.reads, 0),
        tampered: state?.integrity.mismatched.length ?? 0,
        revoked: allDocs.filter((d) => d.agentAccess === "revoked").length,
      }),
    [state, allDocs],
  );

  const sources = (state?.parties ?? []).filter((p) => p.role === "source");
  const defaultKeys = state?.passphrases.sourcesUsingDefault || state?.passphrases.agentUsingDefault;
  const tampered = state?.integrity.mismatched ?? [];
  const net = state?.network;

  return (
    <>
      <Header current="ledger" />
      <LedgerFlow
        states={flow.states}
        outcome={flow.outcome}
        revoked={allDocs.some((d) => d.agentAccess === "revoked")}
        haltReason={net && !net.canCommit ? "no quorum" : tampered.length ? "bytes changed" : undefined}
        caption="How a document reaches the agents"
      />

      <main className={`bench${partiesHidden ? " cases-hidden" : ""}${logHidden ? " trace-hidden" : ""}`}>
        {/* -------------------------------------------- left: parties & links */}
        <section className="col-left" aria-label="Network and parties">
          <div className="col-head">
            <h2>Network</h2>
            <span className="col-head-actions">
              <span className={`chip ${net?.canCommit ? "st-sourced" : "st-conflict"}`}>
                {net ? `${net.healthy}/${net.nodes.length} healthy` : "—"}
              </span>
            </span>
          </div>
          <p className="small muted">
            Each node keeps its own copy and validates independently. A block commits only once {net?.quorum ?? 3} of {net?.nodes.length ?? 4} have
            signed it, and their signatures travel inside the block.
          </p>
          {net && !net.canCommit && (
            <p className="small" style={{ color: "var(--conflict)" }}>
              <b>No quorum.</b> Nothing can be written or read until {net.quorum} nodes are healthy and on the same head.
            </p>
          )}

          {(net?.nodes ?? []).map((n) => {
            const state = !n.online ? "offline" : !n.chainOk ? "altered" : !n.agreesWithMajority ? "behind" : "in sync";
            const cls = !n.online ? "st-gap" : !n.chainOk ? "st-conflict" : !n.agreesWithMajority ? "st-gap" : "st-sourced";
            return (
              <div className={`node-card${state === "in sync" ? "" : " bad"}`} key={n.id}>
                <div className="pc-top">
                  <b>{n.name}</b>
                  <span className={`chip ${cls}`}>{state}</span>
                </div>
                <div className="small muted">{n.operator}</div>
                <div className="nc-meta">
                  <span>{n.height} entries</span>
                  <code className="fp" title={n.head}>{short(n.head)}</code>
                </div>
                {n.problem && <div className="small" style={{ color: "var(--conflict)" }}>{n.problem}</div>}
                <div className="row tight">
                  <button className="btn sm ghost" disabled={busy !== null}
                    onClick={() => act("node", { action: "node", nodeId: n.id, op: n.online ? "offline" : "online" }, (j) => setMsg(String(j.note)))}>
                    {n.online ? "Take offline" : "Bring online"}
                  </button>
                  <button className="btn sm ghost" disabled={busy !== null} title="Demo only: edits an entry in this node's copy"
                    onClick={() => act("node", { action: "node", nodeId: n.id, op: "corrupt" }, (j) => setMsg(String(j.note)))}>
                    Alter copy
                  </button>
                  <button className="btn sm ghost" disabled={busy !== null} title="Demo only: deletes this node's two most recent entries"
                    onClick={() => act("node", { action: "node", nodeId: n.id, op: "truncate" }, (j) => setMsg(String(j.note)))}>
                    Drop entries
                  </button>
                  {(!n.chainOk || !n.agreesWithMajority) && n.online && (
                    <button className="btn sm" disabled={busy !== null}
                      onClick={() => act("node", { action: "node", nodeId: n.id, op: "repair" }, (j) => setMsg(String(j.note)))}>
                      Repair
                    </button>
                  )}
                </div>
              </div>
            );
          })}
          <p className="small warn-line">
            <b>One operator runs all four nodes.</b> Separate copies catch one bad node, not one bad operator. Real independence arrives when each
            stakeholder runs its own.
          </p>

          <div className="col-head" style={{ marginTop: 6 }}>
            <h2>Parties</h2>
            <span className="col-head-actions">
              <button className="btn sm ghost" onClick={() => setPartiesHidden(true)}>Hide</button>
            </span>
          </div>
          <p className="small muted">
            Keys are derived from a passphrase when needed and never written to the store. Only the public halves reach the log.
          </p>

          {(state?.parties ?? []).map((p) => (
            <div className="party-card" key={p.id}>
              <div className="pc-top">
                <b>{p.name}</b>
                <span className={`chip ${p.role === "agent" ? "st-adjudicated" : "st-sourced"}`}>{p.role}</span>
              </div>
              <div className="small muted">{p.about}</div>
              <div className="pc-keys">
                <span>sign <code className="fp">{p.signFingerprint}</code></span>
                <span>box <code className="fp">{p.boxFingerprint}</code></span>
              </div>
              {state?.links?.find((l) => l.partyId === p.id) && (
                <div className="pc-link">
                  <a className="fp" href={state.links.find((l) => l.partyId === p.id)!.path} target="_blank" rel="noreferrer">
                    {state.links.find((l) => l.partyId === p.id)!.path}
                  </a>
                  <button
                    className="btn sm ghost"
                    onClick={() => {
                      const path = state.links!.find((l) => l.partyId === p.id)!.path;
                      navigator.clipboard?.writeText(`${origin}${path}`).then(
                        () => setMsg(`The ${p.name} submission link is on your clipboard.`),
                        () => setMsg(`Copy it from here: ${origin}${path}`),
                      );
                    }}
                  >
                    Copy link
                  </button>
                </div>
              )}
            </div>
          ))}
          <p className="small warn-line">
            <b>A link is the whole credential</b> — anyone holding it, or forwarded it, can submit as that party. Authentication is the part this
            demo does not have.
          </p>
        </section>

        {/* -------------------------------------------- centre: documents */}
        <section className="col-main" aria-label="Documents">
          {(partiesHidden || logHidden) && (
            <div className="panel-restore">
              {partiesHidden && <button className="btn sm" onClick={() => setPartiesHidden(false)}>Show parties</button>}
              {logHidden && <button className="btn sm" onClick={() => setLogHidden(false)}>Show the log</button>}
            </div>
          )}

          <div className="title-row">
            <div>
              <h1 className="page-title" style={{ marginBottom: 2 }}>Shared document ledger</h1>
              <div className="status-strip">
                <span className="chip st-info" title="Four nodes, quorum commit — but all run by this deployment. Open About.">permissioned network, one operator</span>
                {net && <span className={`chip ${net.canCommit ? "st-sourced" : "st-conflict"}`} title={`A block needs ${net.quorum} of ${net.nodes.length} node signatures`}>{net.healthy}/{net.nodes.length} nodes healthy</span>}
                {defaultKeys && <span className="chip st-conflict" title="Keys derive from passphrases published in the repository">demo keys in use</span>}
                {state && state.storage.kind !== "upstash" && <span className="chip st-gap" title="Blocks live in this instance's memory and are lost on restart">in-memory store</span>}
                {tampered.length > 0 && <span className="chip st-conflict" title="The stored bytes no longer match the hash on the log">{tampered.length === 1 ? "1 document altered" : `${tampered.length} documents altered`}</span>}
              </div>
            </div>
            <button className="btn sm about-btn" onClick={() => setAbout((a) => !a)} aria-expanded={about}>
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
                <circle cx="12" cy="12" r="9" /><path d="M12 11v5M12 7.6v.4" strokeLinecap="round" />
              </svg>
              About
            </button>
          </div>

          {about && (
            <div className="about-panel">
              <button className="about-close" onClick={() => setAbout(false)} aria-label="Close">×</button>
              <h3>What this page is</h3>
              <p>
                Each party submits its own documents instead of one person uploading files. A document is encrypted under its own key before it is
                stored, and the log records only the hash of the ciphertext — never the text. Every read by the agent writes an entry of its own.
              </p>
              <h3>A permissioned network, with one operator</h3>
              <p>
                Four nodes each keep their own copy of the log and validate every proposed block independently against the full rule set. A block
                commits only when {net?.quorum ?? 3} of {net?.nodes.length ?? 4} have signed it, and those signatures are stored inside the block,
                so anyone can re-check the quorum later without trusting whoever served it. One node going wrong — altered, stale, offline or
                lying — is caught and survived rather than believed.
              </p>
              <p style={{ marginTop: 6 }}>
                <b>What is still simulated:</b> this deployment operates all four nodes. Separate copies in one operator&apos;s storage are not
                four independent organisations, so a determined operator could rewrite all four together. Independence is operational, not a
                property of the code — it arrives when St Mary&apos;s and the lab each run a node on their own infrastructure, which this design
                supports and this demo does not do.
              </p>
              {defaultKeys && (
                <>
                  <h3>Published demo keys are in use</h3>
                  <p>
                    {state?.passphrases.sourcesUsingDefault && <>The sources&apos; passphrase is the repository default (<code>SURE_DEMO_PASSPHRASE</code> is unset). </>}
                    {state?.passphrases.agentUsingDefault && <>The agent&apos;s is too (<code>SURE_AGENT_PASSPHRASE</code> is unset). </>}
                    Anyone reading the source can derive these keys and sign in a party&apos;s name, so the signatures prove nothing until real
                    passphrases are set in the deployment environment.
                  </p>
                </>
              )}
              {state && state.storage.kind !== "upstash" && (
                <>
                  <h3>The store resets</h3>
                  <p>{state.storage.note} A submission made from another device may not reach this one.</p>
                </>
              )}
              <h3>What it proves</h3>
              <ul>
                <li><b>No entry was edited after it was written.</b> Each entry&apos;s hash covers its contents and the hash before it.</li>
                <li><b>Who wrote each entry.</b> Signed by the key that party registered — and only the submitting party can grant or revoke access to its own document.</li>
                <li><b>The agent read what was submitted.</b> Stored bytes are re-hashed and compared before anything is decrypted.</li>
                <li><b>A quorum validated every entry.</b> Each block carries signatures from the nodes that checked it, re-checkable by anyone afterwards.</li>
              </ul>
              <h3>What it does not prove</h3>
              <ul>
                <li><b>That the operator is honest.</b> Dropping entries from one node is now caught by the other three — but whoever controls this deployment controls all four copies. That gap closes only when the nodes are run by different organisations.</li>
                <li><b>Privacy from the operator.</b> Keys derive from passphrases in this environment, so whoever controls it can derive them.</li>
                <li><b>That a document is true.</b> It shows provenance and integrity, not accuracy.</li>
              </ul>
              <h3>What is not encrypted</h3>
              <p>The case label, title, type and size sit on the log in the clear so it can be browsed. Only the document body is encrypted.</p>
              <h3>No clinical judgement changed</h3>
              <p>The ledger decides which documents reach the pipeline. Extraction, seriousness, routing and the reviewer gate are unchanged.</p>
            </div>
          )}

          {state && !state.chain.ok && (
            <div className="banner esc" role="alert">
              <span className="ic" aria-hidden>!</span>
              <h3>The log does not verify. {state.chain.problem?.reason} The agent will refuse to read any case until this is resolved.</h3>
            </div>
          )}
          {err && <p role="alert" style={{ color: "var(--conflict)" }}>{err}</p>}
          {msg && <p style={{ color: "var(--sourced)" }}>{msg}</p>}

          {/* selection tray */}
          <div className="ledger-tray" aria-live="polite">
            {picked.length === 0 ? (
              <span className="small muted">
                Tick the documents the agents should work from. A selection may cross cases and parties — which is how a real case is assembled,
                since the site, the lab and the patient each submit separately.
              </span>
            ) : (
              <>
                <div className="grow">
                  <b>{picked.length} document{picked.length === 1 ? "" : "s"} selected</b>
                  <div className="small muted">
                    from {pickedParties.length} part{pickedParties.length === 1 ? "y" : "ies"} ({pickedParties.join(", ")})
                  </div>
                </div>
                <label className="field">
                  <span className="small muted">Label</span>
                  <input type="text" value={assembleLabel} placeholder={defaultAssembleLabel} onChange={(e) => setAssembleLabel(e.target.value)} />
                </label>
                <span className="row tight">
                  <button className="btn sm ghost" onClick={() => setSelected([])}>Clear</button>
                  <Link
                    className="btn primary"
                    href={`/demo?ledgerDocs=${encodeURIComponent(picked.map((d) => d.docId).join(","))}${assembleLabel.trim() ? `&label=${encodeURIComponent(assembleLabel.trim())}` : ""}`}
                  >
                    Run the agents on these {picked.length}
                  </Link>
                </span>
              </>
            )}
          </div>

          {net && !net.canCommit && (
            <div className="banner esc" role="alert">
              <span className="ic" aria-hidden>!</span>
              <h3>
                The network cannot agree on a current state, so no history is being served — {net.healthy} of {net.nodes.length} nodes are healthy
                and {net.quorum} are required. Nothing has been lost: the nodes still hold {Math.max(...net.nodes.map((n) => n.height))} entries
                each. Bring a node back online or repair it on the left.
              </h3>
            </div>
          )}

          {!state?.cases.length && !composing && net?.canCommit && (
            <div className="empty">
              <h2>Nothing has been submitted yet</h2>
              <p>
                Submit as a party below, or send someone a submission link from the left so they can submit from their own device. Documents then
                appear here to select and run.
              </p>
            </div>
          )}

          {state?.cases.map((c) => (
            <div className="ledger-case" key={c.ledgerCase}>
              <div className="row head">
                <div>
                  <b>{c.caseLabel}</b>
                  <div className="small muted">
                    <code>{c.ledgerCase}</code> · {c.sourceName} · {new Date(c.at).toLocaleString()} ·{" "}
                    {c.reads === 0 ? "never read" : `read ${c.reads}×`}
                  </div>
                </div>
                {c.readable > 0 ? (
                  <Link className="btn sm" href={`/demo?ledger=${encodeURIComponent(c.ledgerCase)}`} title="Run every document in this case as submitted">Run whole case</Link>
                ) : (
                  <span className="chip st-gap">nothing readable</span>
                )}
              </div>
              <table className="matrix ledger-table">
                <thead>
                  <tr>
                    <th style={{ width: 30 }}><span className="sr-only">Select</span></th>
                    <th style={{ textAlign: "left" }}>Document</th>
                    <th style={{ textAlign: "left" }}>Type</th>
                    <th>Size</th>
                    <th>Agent access</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {c.docs.map((d) => (
                    <tr key={d.docId} className={selected.includes(d.docId) ? "picked" : undefined}>
                      <td>
                        <input
                          type="checkbox"
                          aria-label={`Select ${d.title}`}
                          checked={selected.includes(d.docId)}
                          disabled={d.agentAccess !== "granted"}
                          title={d.agentAccess !== "granted" ? "The agent holds no key for this document" : "Include it in the case the agents work on"}
                          onChange={() => toggleOne(d.docId)}
                        />
                      </td>
                      <td style={{ textAlign: "left" }}>
                        {d.title}
                        <div className="small muted"><code>{d.docId}</code></div>
                      </td>
                      <td style={{ textAlign: "left" }} className="small">{DOC_KIND_LABEL[d.kind]}</td>
                      <td>{d.bytes.toLocaleString()} B</td>
                      <td>
                        {tampered.includes(d.docId) ? (
                          <span className="chip st-conflict" title="The stored bytes no longer match the hash on the log">bytes altered</span>
                        ) : (
                          <span className={`chip ${d.agentAccess === "granted" ? "st-sourced" : "st-conflict"}`}>{d.agentAccess}</span>
                        )}
                      </td>
                      <td>
                        <span className="row tight">
                          <button className="btn sm ghost" onClick={() => inspect(d.docId)} aria-expanded={inspectId === d.docId}>
                            {inspectId === d.docId ? "Hide keys" : "Keys"}
                          </button>
                          {d.agentAccess === "granted" ? (
                            <button className="btn sm ghost" disabled={busy !== null} onClick={() => act("revoke", { action: "revoke", docId: d.docId, reason: "revoked from the ledger page" }, () => setMsg(`${d.title}: the agent's key was revoked.`))}>Revoke</button>
                          ) : (
                            <button className="btn sm ghost" disabled={busy !== null} onClick={() => act("grant", { action: "grant", docId: d.docId }, () => setMsg(`${d.title}: the submitting party re-wrapped the key for the agent.`))}>Grant again</button>
                          )}
                          <button
                            className="btn sm ghost"
                            disabled={busy !== null}
                            title="Demo only: flips one byte of the stored ciphertext so the hash check has something to catch"
                            onClick={() => act("tamper", { action: "tamper", docId: d.docId }, (j) => setMsg(String(j.note)))}
                          >
                            Alter bytes
                          </button>
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {c.docs.some((d) => d.docId === inspectId) && <KeyPanel docId={inspectId!} data={inspection} loading={inspectBusy} />}
            </div>
          ))}

          {/* submit */}
          <div className="col-head" style={{ marginTop: 6 }}>
            <h2 style={{ fontSize: 15, fontWeight: 700 }}>Submit as a party yourself</h2>
            <button className="btn sm ghost" onClick={() => setComposing((c) => !c)} aria-expanded={composing}>
              {composing ? "Close" : "Open the form"}
            </button>
          </div>
          {composing && (
            <div className="ledger-form">
              <div className="row">
                <label className="field">
                  <span>Submitting party</span>
                  <select value={source} onChange={(e) => setSource(e.target.value)}>
                    {sources.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                  </select>
                </label>
                <label className="field grow">
                  <span>Case label</span>
                  <input type="text" value={caseLabel} placeholder="e.g. Angioedema after ramipril" onChange={(e) => setCaseLabel(e.target.value)} />
                </label>
                <button className="btn sm" type="button" disabled={!SAMPLES[source]} onClick={() => {
                  const s = SAMPLES[source];
                  if (!s) return;
                  setCaseLabel(s.label);
                  setDocs(s.docs.map((d) => ({ ...d })));
                }}>Prefill a synthetic example</button>
              </div>

              {docs.map((d, i) => (
                <div className="doc-block" key={i}>
                  <div className="row">
                    <select aria-label={`Document ${i + 1} type`} value={d.kind} onChange={(e) => setDocs((ds) => ds.map((x, j) => (j === i ? { ...x, kind: e.target.value as DocKind } : x)))}>
                      {Object.entries(DOC_KIND_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                    </select>
                    {docs.length > 1 && <button className="btn sm ghost" type="button" onClick={() => setDocs((ds) => ds.filter((_, j) => j !== i))}>Remove</button>}
                  </div>
                  <input type="text" placeholder="Title, e.g. Investigator note — Site 04" value={d.title} aria-label={`Document ${i + 1} title`}
                    onChange={(e) => setDocs((ds) => ds.map((x, j) => (j === i ? { ...x, title: e.target.value } : x)))} />
                  <textarea aria-label={`Document ${i + 1} text`} placeholder="Paste the document text here…" value={d.text}
                    onChange={(e) => setDocs((ds) => ds.map((x, j) => (j === i ? { ...x, text: e.target.value } : x)))} />
                  <span className="small muted">{d.text.length.toLocaleString()} characters</span>
                </div>
              ))}

              <div className="row">
                {docs.length < 4 && <button className="btn sm" type="button" onClick={() => setDocs((ds) => [...ds, { ...BLANK }])}>Add another document</button>}
                <button className="btn primary" type="button" disabled={busy !== null || !docs.some((d) => d.text.trim())}
                  onClick={() => act("submit", { action: "submit", source, caseLabel, documents: docs.filter((d) => d.text.trim()) }, (j) => {
                    setMsg(`Submitted to ${String(j.ledgerCase)} — ${Number(j.blocks)} entries written.`);
                    setDocs([{ ...BLANK }]); setCaseLabel(""); setComposing(false);
                  })}>
                  {busy === "submit" ? "Encrypting and submitting…" : "Encrypt and submit to the ledger"}
                </button>
              </div>
            </div>
          )}
        </section>

        {/* -------------------------------------------- right: the log */}
        <section className="col-trace" aria-label="The log" aria-live="polite">
          <div className="col-head">
            <h2>The log</h2>
            <span className="col-head-actions">
              <button className="btn sm ghost" onClick={() => load()}>Refresh</button>
              <button className="btn sm ghost" onClick={() => setLogHidden(true)}>Hide</button>
            </span>
          </div>
          <p className="small muted">
            {net?.canCommit
              ? `${state?.chain.blocks ?? 0} entries, agreed by ${net.majorityCount} of ${net.nodes.length} nodes. Each entry's hash covers the one before it, and carries the signatures of the nodes that validated it.`
              : "Not being served: the nodes do not agree on a current state."}
          </p>

          {!state?.blocks.length && net?.canCommit && <p className="small muted">Nothing recorded yet.</p>}
          <ol className="logfeed">
            {(state?.blocks ?? []).slice().reverse().map((b) => (
              <li key={b.seq}>
                <div className="lf-top">
                  <span className="lf-seq">{b.seq}</span>
                  <span className={`chip ${TYPE_CHIP[b.type] ?? "st-info"}`}>{b.type}</span>
                  <span className="lf-actor">{b.actorName}</span>
                </div>
                <div className="lf-sum">{b.summary}</div>
                <div className="lf-hash">
                  <code className="fp" title={b.prevHash}>←{short(b.prevHash)}</code>
                  <code className="fp" title={`${b.hash}\n\nsigned by ${b.actorName}: ${b.sig}`}>{short(b.hash)}</code>
                </div>
                <div
                  className={`lf-endorse ${b.endorsementsOk ? "ok" : "no"}`}
                  title={b.endorsedBy.length ? `Validated and signed by: ${b.endorsedBy.join(", ")}` : "No node signed this entry"}
                >
                  {b.endorsementsOk ? "✓" : "✗"} endorsed by {b.endorsedBy.length}/{net?.nodes.length ?? 4}
                  {b.endorsedBy.length > 0 && <span className="lf-nodes">{b.endorsedBy.join(" · ")}</span>}
                </div>
              </li>
            ))}
          </ol>

          <div className="row tight" style={{ marginTop: 6 }}>
            <button className="btn sm ghost" disabled={busy !== null} title="Demo only: empties the log and re-registers the parties"
              onClick={() => act("reset", { action: "reset" }, () => { setSelected([]); setInspectId(null); setMsg("The ledger was emptied and the parties re-registered."); })}>
              Reset the ledger
            </button>
          </div>
        </section>
      </main>
    </>
  );
}
