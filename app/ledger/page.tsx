"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import Header from "@/components/Header";
import { DOC_KIND_LABEL, type DocKind } from "@/lib/cases";
import type { LedgerCaseSummary } from "@/lib/ledger/types";
import type { DocumentInspection } from "@/lib/ledger";

type Inspection = DocumentInspection;

/**
 * Which key opens one document, and every step the agent takes to get at the
 * text. Every fingerprint and hash shown here is read off the ledger.
 */
function KeyPanel({ docId, data, loading }: { docId: string; data: Inspection | null; loading: boolean }) {
  if (loading) return <p className="small muted" style={{ marginTop: 10 }}>Reading the ledger for {docId}…</p>;
  if (!data) return null;
  return (
    <div className="key-panel">
      <div className="row head">
        <div>
          <b>How the agent opens “{data.title}”</b>
          <div className="small muted">
            Submitted by {data.submittedByName} · {data.bytes.toLocaleString()} encrypted bytes ·{" "}
            {data.agentCanRead ? "the agent can open this now" : "the agent cannot open this"}
          </div>
        </div>
        <span className={`chip ${data.agentCanRead ? "st-sourced" : "st-conflict"}`}>{data.agentCanRead ? "readable" : "not readable"}</span>
      </div>

      <h4 className="kp-h">Who holds a key</h4>
      <p className="small muted">
        The document itself is encrypted once, under a random key made at submission. That key is then wrapped separately for each reader, so a
        reader can be added or removed without re-encrypting the document. A wrapping only opens with that reader&apos;s own key.
      </p>
      <table className="matrix ledger-table">
        <thead>
          <tr>
            <th style={{ textAlign: "left" }}>Reader</th>
            <th style={{ textAlign: "left" }}>Wrapped with one-off key</th>
            <th style={{ textAlign: "left" }}>Recorded at</th>
            <th>Usable now</th>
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
          <li key={s.step} className={s.ok ? "ok" : "no"}>
            <b>{s.step}</b>
            <span>{s.detail}</span>
          </li>
        ))}
      </ol>

      <h4 className="kp-h">Everything the log says about this document</h4>
      <ul className="kp-hist">
        {data.history.map((h) => (
          <li key={h.seq}>
            <span className="muted">entry {h.seq}</span> · <b>{h.type}</b> · {h.actorName} {h.detail}
          </li>
        ))}
      </ul>
    </div>
  );
}

type PartyView = { id: string; name: string; role: string; about: string; signFingerprint: string; boxFingerprint: string; registered: boolean };
type BlockView = { seq: number; at: string; type: string; actor: string; actorName: string; hash: string; prevHash: string; sig: string; summary: string };
type State = {
  disclaimer: string;
  storage: { kind: string; note: string };
  passphrases: { sourcesUsingDefault: boolean; agentUsingDefault: boolean };
  chain: { ok: boolean; blocks: number; problem: { seq: number | null; reason: string } | null };
  parties: PartyView[];
  cases: LedgerCaseSummary[];
  blocks: BlockView[];
  links?: { partyId: string; name: string; about: string; token: string; path: string }[];
  linksGuessable?: boolean;
  error?: string;
};

interface DraftDoc {
  title: string;
  kind: DocKind;
  text: string;
}

const BLANK: DraftDoc = { title: "", kind: "physician_note", text: "" };

/** Synthetic documents, written for this demo. No real patient data. */
const SAMPLES: Record<string, { label: string; docs: DraftDoc[] }> = {
  "st-marys": {
    label: "Angioedema after ramipril",
    docs: [
      {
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
      },
    ],
  },
  "city-lab": {
    label: "Angioedema after ramipril",
    docs: [
      {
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
      },
    ],
  },
  "patient-app": {
    label: "Angioedema after ramipril",
    docs: [
      {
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
      },
    ],
  },
};

const TYPE_CHIP: Record<string, string> = {
  REGISTER: "st-info",
  SUBMIT: "st-sourced",
  GRANT: "st-human",
  REVOKE: "st-conflict",
  ACCESS: "st-adjudicated",
};

const short = (h: string) => (h && h.length > 12 ? `${h.slice(0, 10)}…${h.slice(-4)}` : h || "—");

export default function LedgerPage() {
  const [state, setState] = useState<State | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  const [source, setSource] = useState("st-marys");
  const [caseLabel, setCaseLabel] = useState("");
  const [docs, setDocs] = useState<DraftDoc[]>([{ ...BLANK }]);
  const [showBlocks, setShowBlocks] = useState(false);

  /** Documents ticked for the agents to work on, and the key inspector. */
  const [selected, setSelected] = useState<string[]>([]);
  const [assembleLabel, setAssembleLabel] = useState("");
  const [inspectId, setInspectId] = useState<string | null>(null);
  const [inspection, setInspection] = useState<Inspection | null>(null);
  const [inspectBusy, setInspectBusy] = useState(false);
  const [about, setAbout] = useState(false);
  const [origin, setOrigin] = useState("");
  useEffect(() => { try { setOrigin(window.location.origin); } catch {} }, []);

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
  const toggleMany = (ids: string[]) =>
    setSelected((s) => (ids.every((i) => s.includes(i)) ? s.filter((x) => !ids.includes(x)) : [...new Set([...s, ...ids])]));

  async function inspect(docId: string) {
    if (inspectId === docId) { setInspectId(null); setInspection(null); return; }
    setInspectId(docId); setInspection(null); setInspectBusy(true);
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

  useEffect(() => {
    load();
  }, [load]);

  async function act(label: string, body: Record<string, unknown>, done?: (j: Record<string, unknown>) => void) {
    setBusy(label);
    setErr(null);
    setMsg(null);
    try {
      const r = await fetch("/api/ledger", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      const j = (await r.json()) as Record<string, unknown> & { error?: string; state?: State };
      if (!r.ok) throw new Error(j.error ?? "That did not work.");
      if (j.state) setState(j.state);
      done?.(j);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "That did not work.");
    } finally {
      setBusy(null);
    }
  }

  function prefill() {
    const s = SAMPLES[source];
    if (!s) return;
    setCaseLabel(s.label);
    setDocs(s.docs.map((d) => ({ ...d })));
  }

  const sources = (state?.parties ?? []).filter((p) => p.role === "source");
  const defaultKeys = state?.passphrases.sourcesUsingDefault || state?.passphrases.agentUsingDefault;

  return (
    <>
      <Header current="ledger" />
      <main className="page-wrap">
        <div className="title-row">
          <h1 className="page-title">Shared document ledger</h1>
          <button className="btn sm about-btn" onClick={() => setAbout((a) => !a)} aria-expanded={about}>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
              <circle cx="12" cy="12" r="9" /><path d="M12 11v5M12 7.6v.4" strokeLinecap="round" />
            </svg>
            About this page
          </button>
        </div>

        <p className="lede">
          Each party submits its own documents here instead of one person uploading files. The agent reads a case only when the submitting party
          granted it a key, the stored bytes still match the log, and the whole log verifies.
        </p>

        <div className="status-strip">
          <span className="chip st-info" title="One process appends to one log. Open About for what that does and does not prove.">tamper-evident, not decentralised</span>
          {defaultKeys && <span className="chip st-conflict" title="Keys are derived from passphrases published in the repository">demo keys in use</span>}
          {state && state.storage.kind !== "upstash" && <span className="chip st-gap" title="Blocks live in this instance's memory and are lost on restart">in-memory store</span>}
          {state?.linksGuessable && <span className="chip st-gap" title="Submission links are derived from a published passphrase">public submission links</span>}
        </div>

        {about && (
          <div className="about-panel">
            <button className="about-close" onClick={() => setAbout(false)} aria-label="Close">×</button>

            <h3>What this page is</h3>
            <p>
              A document is encrypted under its own key before it is stored, and the log records only the hash of the ciphertext — never the text.
              Each read by the agent writes an entry of its own, so a read cannot happen without leaving a trace.
            </p>

            <h3>Single-node demo ledger: tamper-evident, not decentralised</h3>
            <p>
              One process appends to one log. There is no peer network, no consensus and no second copy held by anyone else, so whoever controls
              the store could still delete the last few entries and nobody here would know. What this does catch is a change to an entry that is
              already written, or to a stored document, because every later hash depends on it. This is not a blockchain network and nothing here
              is immutable.
            </p>

            {defaultKeys && (
              <>
                <h3>Published demo keys are in use</h3>
                <p>
                  {state?.passphrases.sourcesUsingDefault && <>The sources&apos; passphrase is the default in the repository (<code>SURE_DEMO_PASSPHRASE</code> is unset). </>}
                  {state?.passphrases.agentUsingDefault && <>The agent&apos;s passphrase is the default too (<code>SURE_AGENT_PASSPHRASE</code> is unset). </>}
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
              <li><b>No entry was edited after it was written.</b> Each entry&apos;s hash covers its contents and the hash before it, so changing one breaks every hash after it.</li>
              <li><b>Who wrote each entry.</b> Every entry is signed by the key that party registered, so one party cannot write in another&apos;s name — and only the party that submitted a document can grant or revoke access to it.</li>
              <li><b>The agent read what was submitted.</b> The stored bytes are re-hashed and compared with the log before anything is decrypted. One altered byte stops the run.</li>
            </ul>

            <h3>What it does not prove</h3>
            <ul>
              <li><b>That the log is complete.</b> One writer with access to the store could drop the most recent entries. Catching that needs a copy held by someone else — the part a distributed ledger adds and this demo does not have.</li>
              <li><b>Privacy from the operator.</b> Keys derive from passphrases in this deployment&apos;s environment, so whoever controls the environment can derive them. Real separation needs each party to hold its own key.</li>
              <li><b>That a submitted document is true.</b> It shows provenance and integrity, not accuracy.</li>
            </ul>

            <h3>What is not encrypted</h3>
            <p>
              The case label, document title, type and size sit on the log in the clear, so the ledger can be browsed at all. Only the document
              body is encrypted.
            </p>

            <h3>No clinical judgement changed</h3>
            <p>
              The ledger decides which documents reach the pipeline. Everything after that — extraction, seriousness, routing, the reviewer gate —
              is unchanged.
            </p>
          </div>
        )}

        {state && (
          <div className="tiles" style={{ marginTop: 16 }}>
            <div className="tile">
              <div className="v">{state.chain.blocks}</div>
              <div className="k">Entries on the log</div>
            </div>
            <div className="tile">
              <div className="v" style={{ color: state.chain.ok ? "var(--sourced)" : "var(--conflict)" }}>{state.chain.ok ? "Verifies" : "Broken"}</div>
              <div className="k">{state.chain.ok ? "Hashes, links and signatures all check out" : `Problem at entry ${state.chain.problem?.seq ?? "?"}`}</div>
            </div>
            <div className="tile">
              <div className="v">{state.cases.length}</div>
              <div className="k">Cases submitted</div>
            </div>
            <div className="tile">
              <div className="v">{state.storage.kind === "upstash" ? "Hosted" : "In memory"}</div>
              <div className="k">{state.storage.kind === "upstash" ? "Key-value store, survives a restart" : "Resets when this instance restarts"}</div>
            </div>
          </div>
        )}

        {state && !state.chain.ok && (
          <p role="alert" style={{ color: "var(--conflict)", marginTop: 12 }}>
            <b>The log does not verify.</b> {state.chain.problem?.reason} The agent will refuse to read any case until this is resolved.
          </p>
        )}
        {err && <p role="alert" style={{ color: "var(--conflict)", marginTop: 12 }}>{err}</p>}
        {msg && <p style={{ color: "var(--sourced)", marginTop: 12 }}>{msg}</p>}

        {/* ---------------------------------------------------------- parties */}
        <section style={{ marginTop: 30 }}>
          <h2 style={{ fontSize: 20, marginBottom: 10 }}>Parties</h2>
          <p className="small muted" style={{ marginBottom: 10 }}>
            Keys are derived from a passphrase whenever they are needed and are never written to the store — only the public halves appear on the
            log, in the entry where a party registers them. A party may register once; a later attempt to swap keys fails verification.
          </p>
          <div className="matrix-wrap">
            <table className="matrix ledger-table">
              <thead>
                <tr>
                  <th style={{ textAlign: "left" }}>Party</th>
                  <th style={{ textAlign: "left" }}>Role</th>
                  <th style={{ textAlign: "left" }}>In a real deployment</th>
                  <th style={{ textAlign: "left" }}>Signing key</th>
                  <th style={{ textAlign: "left" }}>Key-exchange key</th>
                </tr>
              </thead>
              <tbody>
                {(state?.parties ?? []).map((p) => (
                  <tr key={p.id}>
                    <td style={{ textAlign: "left" }}>
                      <b>{p.name}</b>
                      <div className="small muted">{p.id}</div>
                    </td>
                    <td style={{ textAlign: "left" }}>
                      <span className={`chip ${p.role === "agent" ? "st-adjudicated" : "st-sourced"}`}>{p.role}</span>
                    </td>
                    <td style={{ textAlign: "left" }} className="small">{p.about}</td>
                    <td style={{ textAlign: "left" }}><code className="fp">{p.signFingerprint}</code></td>
                    <td style={{ textAlign: "left" }}><code className="fp">{p.boxFingerprint}</code></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        {/* ---------------------------------------------------------- links */}
        <section style={{ marginTop: 30 }}>
          <h2 style={{ fontSize: 20, marginBottom: 6 }}>Give a party its own submission link</h2>
          <p className="small muted" style={{ marginBottom: 10 }}>
            Send one of these to someone and they can submit a document as that party, from their own device, without seeing anything else on the
            ledger. They get a receipt showing the fingerprint their document was recorded under; the document itself is encrypted on arrival and
            appears here for you to select and run.
          </p>
          <p className="small warn-line">
            <b>A link is the whole credential</b> — anyone holding it, or forwarded it, can submit as that party. Authentication is the part this
            demo does not have.
          </p>
          <div className="matrix-wrap">
            <table className="matrix ledger-table">
              <thead>
                <tr>
                  <th style={{ textAlign: "left" }}>Party</th>
                  <th style={{ textAlign: "left" }}>Link</th>
                  <th>Copy</th>
                </tr>
              </thead>
              <tbody>
                {(state?.links ?? []).map((l) => (
                  <tr key={l.partyId}>
                    <td style={{ textAlign: "left" }}>
                      <b>{l.name}</b>
                      <div className="small muted">{l.about}</div>
                    </td>
                    <td style={{ textAlign: "left" }}>
                      <a className="fp" href={l.path} target="_blank" rel="noreferrer">{origin}{l.path}</a>
                    </td>
                    <td>
                      <button
                        className="btn sm ghost"
                        onClick={() => {
                          navigator.clipboard?.writeText(`${origin}${l.path}`).then(
                            () => setMsg(`The ${l.name} submission link is on your clipboard.`),
                            () => setMsg(`Copy it from the address shown: ${origin}${l.path}`),
                          );
                        }}
                      >
                        Copy link
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        {/* ---------------------------------------------------------- submit */}
        <section style={{ marginTop: 30 }}>
          <h2 style={{ fontSize: 20, marginBottom: 10 }}>Submit as a party yourself</h2>
          <p className="small muted" style={{ marginBottom: 10 }}>
            Each document is encrypted under a fresh key, the ciphertext is stored, and the submission is recorded with its hash. The party then
            wraps the key for itself and for the agent. Use synthetic data only.
          </p>

          <div className="ledger-form">
            <div className="row">
              <label className="field">
                <span>Submitting party</span>
                <select value={source} onChange={(e) => setSource(e.target.value)}>
                  {sources.map((p) => (
                    <option key={p.id} value={p.id}>{p.name}</option>
                  ))}
                </select>
              </label>
              <label className="field grow">
                <span>Case label</span>
                <input type="text" value={caseLabel} placeholder="e.g. Angioedema after ramipril" onChange={(e) => setCaseLabel(e.target.value)} />
              </label>
              <button className="btn sm" type="button" onClick={prefill} disabled={!SAMPLES[source]}>Prefill a synthetic example</button>
            </div>

            {docs.map((d, i) => (
              <div className="doc-block" key={i}>
                <div className="row">
                  <select aria-label={`Document ${i + 1} type`} value={d.kind} onChange={(e) => setDocs((ds) => ds.map((x, j) => (j === i ? { ...x, kind: e.target.value as DocKind } : x)))}>
                    {Object.entries(DOC_KIND_LABEL).map(([k, v]) => (
                      <option key={k} value={k}>{v}</option>
                    ))}
                  </select>
                  {docs.length > 1 && (
                    <button className="btn sm ghost" type="button" onClick={() => setDocs((ds) => ds.filter((_, j) => j !== i))}>Remove</button>
                  )}
                </div>
                <input
                  type="text"
                  placeholder="Title, e.g. Investigator note — Site 04"
                  value={d.title}
                  aria-label={`Document ${i + 1} title`}
                  onChange={(e) => setDocs((ds) => ds.map((x, j) => (j === i ? { ...x, title: e.target.value } : x)))}
                />
                <textarea
                  aria-label={`Document ${i + 1} text`}
                  placeholder="Paste the document text here…"
                  value={d.text}
                  onChange={(e) => setDocs((ds) => ds.map((x, j) => (j === i ? { ...x, text: e.target.value } : x)))}
                />
                <span className="small muted">{d.text.length.toLocaleString()} characters</span>
              </div>
            ))}

            <div className="row">
              {docs.length < 4 && (
                <button className="btn sm" type="button" onClick={() => setDocs((ds) => [...ds, { ...BLANK }])}>Add another document</button>
              )}
              <button
                className="btn primary"
                type="button"
                disabled={busy !== null || !docs.some((d) => d.text.trim())}
                onClick={() =>
                  act("submit", { action: "submit", source, caseLabel, documents: docs.filter((d) => d.text.trim()) }, (j) => {
                    setMsg(`Submitted to ${String(j.ledgerCase)} — ${Number(j.blocks)} entries written (one submission plus a wrapped key for the party and for the agent, per document).`);
                    setDocs([{ ...BLANK }]);
                    setCaseLabel("");
                  })
                }
              >
                {busy === "submit" ? "Encrypting and submitting…" : "Encrypt and submit to the ledger"}
              </button>
            </div>
          </div>
        </section>

        {/* ---------------------------------------------------------- cases */}
        <section style={{ marginTop: 30 }}>
          <h2 style={{ fontSize: 20, marginBottom: 6 }}>Documents on the ledger</h2>
          <p className="small muted" style={{ marginBottom: 10 }}>
            Tick the documents the agent should work from. A real case is rarely submitted by one party — the site, the lab and the patient each
            submit their own part — so a selection may cross cases and parties, and the nine agents then treat the chosen documents as one case.
            A document the agent holds no key for cannot be selected.
          </p>

          {/* selection tray */}
          <div className="ledger-tray" aria-live="polite">
            {picked.length === 0 ? (
              <span className="small muted">No documents selected. Tick one or more below, or run a whole case as it was submitted.</span>
            ) : (
              <>
                <div className="grow">
                  <b>{picked.length} document{picked.length === 1 ? "" : "s"} selected</b>
                  <div className="small muted">
                    from {pickedParties.length} part{pickedParties.length === 1 ? "y" : "ies"} ({pickedParties.join(", ")}):{" "}
                    {picked.map((d) => d.title).join(" · ")}
                  </div>
                </div>
                <label className="field">
                  <span className="small muted">Label for the assembled case</span>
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

          {!state?.cases.length && <p className="small muted">Nothing submitted yet. Submit a case above, then select its documents.</p>}
          {state?.cases.map((c) => (
            <div className="ledger-case" key={c.ledgerCase}>
              <div className="row head">
                <div>
                  <b>{c.caseLabel}</b>
                  <div className="small muted">
                    <code>{c.ledgerCase}</code> · submitted by {c.sourceName} · {new Date(c.at).toLocaleString()} ·{" "}
                    {c.reads === 0 ? "never read by the agent" : `read by the agent ${c.reads} time${c.reads === 1 ? "" : "s"}`}
                  </div>
                </div>
                <div className="row tight">
                  <button className="btn sm ghost" onClick={() => toggleMany(c.docs.filter((d) => d.agentAccess === "granted").map((d) => d.docId))} disabled={c.readable === 0}>
                    {c.docs.filter((d) => d.agentAccess === "granted").every((d) => selected.includes(d.docId)) && c.readable > 0 ? "Deselect all" : "Select all"}
                  </button>
                  {c.readable > 0 ? (
                    <Link className="btn sm" href={`/demo?ledger=${encodeURIComponent(c.ledgerCase)}`} title="Run every document in this case, as it was submitted">Run whole case</Link>
                  ) : (
                    <span className="chip st-gap">no document the agent may read</span>
                  )}
                </div>
              </div>
              <table className="matrix ledger-table">
                <thead>
                  <tr>
                    <th style={{ width: 34 }}><span className="sr-only">Select</span></th>
                    <th style={{ textAlign: "left" }}>Document</th>
                    <th style={{ textAlign: "left" }}>Type</th>
                    <th>Encrypted size</th>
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
                          title={d.agentAccess !== "granted" ? "The agent holds no key for this document" : "Include this document in the case the agents work on"}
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
                        <span className={`chip ${d.agentAccess === "granted" ? "st-sourced" : "st-conflict"}`}>{d.agentAccess}</span>
                      </td>
                      <td>
                        <span className="row tight">
                          <button className="btn sm ghost" onClick={() => inspect(d.docId)} aria-expanded={inspectId === d.docId}>
                            {inspectId === d.docId ? "Hide keys" : "Keys"}
                          </button>
                          {d.agentAccess === "granted" ? (
                            <button className="btn sm ghost" disabled={busy !== null} onClick={() => act("revoke", { action: "revoke", docId: d.docId, reason: "revoked from the ledger page" }, () => setMsg(`Access to ${d.title} revoked for the agent. The key is not re-wrapped, so it can no longer decrypt that document.`))}>Revoke</button>
                          ) : (
                            <button className="btn sm ghost" disabled={busy !== null} onClick={() => act("grant", { action: "grant", docId: d.docId }, () => setMsg(`Access to ${d.title} granted again. The submitting party re-wrapped the key for the agent.`))}>Grant again</button>
                          )}
                          <button
                            className="btn sm ghost"
                            disabled={busy !== null}
                            title="Demo only: flips one byte of the stored ciphertext so the hash check has something to catch"
                            onClick={() => act("tamper", { action: "tamper", docId: d.docId }, (j) => setMsg(String(j.note)))}
                          >
                            Alter stored bytes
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
        </section>

        {/* ---------------------------------------------------------- blocks */}
        <section style={{ marginTop: 30 }}>
          <div className="row" style={{ justifyContent: "space-between", alignItems: "center" }}>
            <h2 style={{ fontSize: 20 }}>The log</h2>
            <span className="row tight">
              <button className="btn sm ghost" onClick={() => setShowBlocks((s) => !s)}>{showBlocks ? "Hide entries" : `Show all ${state?.blocks.length ?? 0} entries`}</button>
              <button className="btn sm ghost" onClick={() => load()}>Refresh</button>
              <button
                className="btn sm ghost"
                disabled={busy !== null}
                title="Demo only: empties the log and re-registers the parties"
                onClick={() => act("reset", { action: "reset" }, () => setMsg("The ledger was emptied and the parties re-registered."))}
              >
                Reset the ledger
              </button>
            </span>
          </div>
          {showBlocks && (
            <div className="matrix-wrap" style={{ marginTop: 10 }}>
              <table className="matrix ledger-table">
                <thead>
                  <tr>
                    <th>#</th>
                    <th style={{ textAlign: "left" }}>Type</th>
                    <th style={{ textAlign: "left" }}>Written by</th>
                    <th style={{ textAlign: "left" }}>What it records</th>
                    <th style={{ textAlign: "left" }}>Links to</th>
                    <th style={{ textAlign: "left" }}>Own hash</th>
                  </tr>
                </thead>
                <tbody>
                  {(state?.blocks ?? []).map((b) => (
                    <tr key={b.seq}>
                      <td>{b.seq}</td>
                      <td style={{ textAlign: "left" }}><span className={`chip ${TYPE_CHIP[b.type] ?? "st-info"}`}>{b.type}</span></td>
                      <td style={{ textAlign: "left" }} className="small">{b.actorName}</td>
                      <td style={{ textAlign: "left" }} className="small">{b.summary}</td>
                      <td style={{ textAlign: "left" }}><code className="fp" title={b.prevHash}>{short(b.prevHash)}</code></td>
                      <td style={{ textAlign: "left" }}><code className="fp" title={`${b.hash}\n\nsignature: ${b.sig}`}>{short(b.hash)}</code></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <p className="small muted" style={{ marginTop: 8 }}>
            {state?.storage.note} Hover a hash to see it in full and the signature over it.
          </p>
        </section>

      </main>
    </>
  );
}
