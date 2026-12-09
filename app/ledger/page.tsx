"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import Header from "@/components/Header";
import { DOC_KIND_LABEL, type DocKind } from "@/lib/cases";
import type { LedgerCaseSummary } from "@/lib/ledger/types";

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
        <h1 className="page-title">Shared document ledger</h1>
        <p className="lede">
          Instead of a person uploading files, each party submits its own documents here. A document is encrypted under its own key before it is
          stored, and the log records only the hash of the ciphertext — never the text. The agent reads a case only when the submitting party has
          granted it a key, the stored bytes still match the hash on the log, and the whole log verifies. Every read writes an entry of its own.
        </p>

        <div className="note-box">
          <b>Single-node demo ledger: tamper-evident, not decentralised.</b> One process appends to one log. There is no peer network, no consensus
          and no second copy held by anyone else, so whoever controls the store could still delete the last few entries and nobody here would know.
          What this does catch is a change to an entry that is already written, or to a stored document, because every later hash depends on it.
          This is not a blockchain network and nothing here is immutable.
        </div>

        {defaultKeys && (
          <div className="note-box" style={{ borderColor: "var(--conflict)" }}>
            <b>Published demo keys are in use.</b>{" "}
            {state?.passphrases.sourcesUsingDefault && <>The sources&apos; passphrase is the default in the repository ({<code>SURE_DEMO_PASSPHRASE</code>} is unset). </>}
            {state?.passphrases.agentUsingDefault && <>The agent&apos;s passphrase is the default too ({<code>SURE_AGENT_PASSPHRASE</code>} is unset). </>}
            Anyone reading the source can derive these keys and sign in a party&apos;s name, so the signatures prove nothing until real passphrases
            are set in the deployment environment.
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

        {/* ---------------------------------------------------------- submit */}
        <section style={{ marginTop: 30 }}>
          <h2 style={{ fontSize: 20, marginBottom: 10 }}>Submit as a party</h2>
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
          <h2 style={{ fontSize: 20, marginBottom: 10 }}>Cases on the ledger</h2>
          {!state?.cases.length && <p className="small muted">Nothing submitted yet. Submit a case above, then analyse it.</p>}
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
                <div className="row">
                  {c.readable > 0 ? (
                    <Link className="btn sm primary" href={`/demo?ledger=${encodeURIComponent(c.ledgerCase)}`}>Analyse in SURE</Link>
                  ) : (
                    <span className="chip st-gap">no document the agent may read</span>
                  )}
                </div>
              </div>
              <table className="matrix ledger-table">
                <thead>
                  <tr>
                    <th style={{ textAlign: "left" }}>Document</th>
                    <th style={{ textAlign: "left" }}>Type</th>
                    <th>Encrypted size</th>
                    <th>Agent access</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {c.docs.map((d) => (
                    <tr key={d.docId}>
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

        {/* ---------------------------------------------------------- honesty */}
        <section style={{ marginTop: 32, maxWidth: "75ch" }}>
          <h2 style={{ fontSize: 20, marginBottom: 8 }}>What this proves, and what it does not</h2>
          <ul style={{ paddingLeft: 18, display: "grid", gap: 6, color: "var(--ink-2)" }}>
            <li><b>It proves no entry was edited after it was written.</b> Each entry&apos;s hash covers its contents and the hash before it, so changing one breaks every hash after it.</li>
            <li><b>It proves who wrote each entry.</b> Every entry is signed by the key the party registered, so one party cannot write in another&apos;s name — and only the party that submitted a document can grant or revoke access to it.</li>
            <li><b>It proves the agent read what was submitted.</b> The stored bytes are re-hashed and compared with the log before anything is decrypted. A single altered byte stops the run.</li>
            <li><b>It does not prove the log is complete.</b> One writer with access to the store could drop the most recent entries. Catching that needs a copy held by someone else, which is the part a distributed ledger adds and this demo does not have.</li>
            <li><b>It does not make the data private from the operator.</b> Keys are derived from passphrases held in this deployment&apos;s environment, so whoever controls the environment can derive them. Real separation needs each party to hold its own key, which is a key-management problem, not a ledger one.</li>
            <li><b>No clinical judgement changes.</b> The ledger decides which documents reach the pipeline. Everything after that — extraction, seriousness, routing, the reviewer gate — is unchanged.</li>
          </ul>
        </section>
      </main>
    </>
  );
}
