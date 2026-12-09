"use client";

/**
 * The page a submitting party opens from its own link.
 *
 * It is deliberately narrow: you can submit, and you can see the receipt for
 * what you submitted. It shows no other party's documents, no case queue and
 * no way into the rest of the ledger, because a submitter has no reason to
 * see any of that.
 */

import { useCallback, useEffect, useState } from "react";
import { useParams } from "next/navigation";
import { DOC_KIND_LABEL, type DocKind } from "@/lib/cases";
import { readFileText } from "@/lib/pdftext";

type Party = { id: string; name: string; about: string; defaultKind: DocKind };
type Receipt = {
  ledgerCase: string;
  caseLabel: string;
  blocks: number;
  entries: number;
  chainOk: boolean;
  storage: string;
  receipt: { docId: string; title: string; bytes: number; cipherHash: string; submitSeq: number; grantedTo: string[] }[];
};

export default function SubmitPage() {
  const { token } = useParams<{ token: string }>();
  const [party, setParty] = useState<Party | null>(null);
  const [guessable, setGuessable] = useState(false);
  const [storage, setStorage] = useState<string>("memory");
  const [fatal, setFatal] = useState<string | null>(null);

  const [caseLabel, setCaseLabel] = useState("");
  const [title, setTitle] = useState("");
  const [kind, setKind] = useState<DocKind>("physician_note");
  const [text, setText] = useState("");
  const [fileName, setFileName] = useState<string | null>(null);
  const [reading, setReading] = useState(false);

  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [done, setDone] = useState<Receipt | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await fetch(`/api/ledger?token=${encodeURIComponent(String(token))}`, { cache: "no-store" });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error ?? "That link is not valid.");
      setParty(j.party);
      setKind(j.party.defaultKind);
      setGuessable(!!j.guessable);
      setStorage(j.storage ?? "memory");
    } catch (e) {
      setFatal(e instanceof Error ? e.message : "That link is not valid.");
    }
  }, [token]);

  useEffect(() => {
    load();
  }, [load]);

  async function pickFile(f: File) {
    setReading(true);
    setErr(null);
    try {
      const t = await readFileText(f);
      if (!t.replace(/\s/g, "").length) throw new Error("No text could be read from that file. A scanned PDF has no text layer.");
      setText(t);
      setFileName(f.name);
      if (!title) setTitle(f.name.replace(/\.[^.]+$/, ""));
    } catch (e) {
      setErr(e instanceof Error ? e.message : "That file could not be read.");
    } finally {
      setReading(false);
    }
  }

  async function submit() {
    setBusy(true);
    setErr(null);
    try {
      const r = await fetch("/api/ledger", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "submit", token, caseLabel, documents: [{ title, kind, text }] }),
      });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error ?? "The submission did not go through.");
      setDone(j as Receipt);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "The submission did not go through.");
    } finally {
      setBusy(false);
    }
  }

  if (fatal)
    return (
      <main className="page-wrap submit-page">
        <h1 className="page-title">This link is not valid</h1>
        <p className="lede">{fatal}</p>
      </main>
    );

  if (!party)
    return (
      <main className="page-wrap submit-page">
        <p className="small muted">Checking the link…</p>
      </main>
    );

  if (done)
    return (
      <main className="page-wrap submit-page">
        <h1 className="page-title">Submitted</h1>
        <p className="lede">
          Your document was encrypted, stored as ciphertext, and recorded on the ledger. This is everything the log now holds about it. The
          document&apos;s contents are <b>not</b> among it: what was recorded is a fingerprint of the encrypted bytes, plus the case label and
          title you typed, which stay readable so the ledger can be browsed at all.
        </p>

        {done.receipt.map((d) => (
          <div className="receipt" key={d.docId}>
            <div className="row">
              <span className="k">Document</span>
              <span className="v">{d.title}</span>
            </div>
            <div className="row">
              <span className="k">Reference</span>
              <span className="v"><code>{d.docId}</code></span>
            </div>
            <div className="row">
              <span className="k">Case it joined</span>
              <span className="v"><code>{done.ledgerCase}</code></span>
            </div>
            <div className="row">
              <span className="k">Encrypted size</span>
              <span className="v">{d.bytes.toLocaleString()} bytes</span>
            </div>
            <div className="row">
              <span className="k">Fingerprint on the log</span>
              <span className="v"><code className="hash">{d.cipherHash}</code></span>
            </div>
            <div className="row">
              <span className="k">Recorded at</span>
              <span className="v">entry {d.submitSeq} of {done.entries}{done.chainOk ? ", and the whole log verifies" : ""}</span>
            </div>
            <div className="row">
              <span className="k">Readable by</span>
              <span className="v">{d.grantedTo.join(" and ")} — each with a separately wrapped key</span>
            </div>
          </div>
        ))}

        <div className="note-box">
          <b>That long string is a SHA-256 of the encrypted bytes.</b> It is one-way: it cannot be turned back into your document. Its only job is
          that anyone can re-compute it later and prove the stored document is still the one you sent. The document itself is encrypted with
          AES-256-GCM, and the safety agent opens it with a key you granted it just now — not with that hash.
        </div>

        <button className="btn" onClick={() => { setDone(null); setText(""); setTitle(""); setFileName(null); }}>
          Submit another document
        </button>
      </main>
    );

  const ready = text.replace(/\s/g, "").length > 20 && !busy && !reading;

  return (
    <main className="page-wrap submit-page">
      <p className="kicker">Submission link</p>
      <h1 className="page-title">Submit a document as {party.name}</h1>
      <p className="lede">
        {party.about} Your document is encrypted before it is stored. The shared log records only a fingerprint of the encrypted bytes — never the
        text — and the safety agent can open it because you grant it a key as you submit.
      </p>

      <div className="note-box" style={{ borderLeftColor: "var(--conflict)" }}>
        <b>Use synthetic data only.</b> This is a demonstration. Do not paste a real patient&apos;s record, a real name, a real contact number or
        anything else that identifies a living person. The <b>case label and title are stored in the clear</b> so the ledger can be browsed —
        only the document body is encrypted — so keep those two general.
        {guessable && <> This link is also derived from a passphrase published in the project&apos;s source, so treat it as public.</>}
      </div>

      {storage !== "upstash" && (
        <div className="note-box">
          <b>This deployment is storing the ledger in memory.</b> Your submission may not be visible to someone else&apos;s browser, and it is lost
          when the server restarts. Configure a shared store to fix that.
        </div>
      )}

      <div className="ledger-form" style={{ marginTop: 16 }}>
        <label className="field">
          <span>What is this case about? <i className="clearnote">stored unencrypted</i></span>
          <input type="text" value={caseLabel} placeholder="e.g. Rash after starting a new antibiotic" onChange={(e) => setCaseLabel(e.target.value)} />
        </label>

        <label className="field">
          <span>Document type</span>
          <select value={kind} onChange={(e) => setKind(e.target.value as DocKind)}>
            {Object.entries(DOC_KIND_LABEL).map(([k, v]) => (
              <option key={k} value={k}>{v}</option>
            ))}
          </select>
        </label>

        <label className="field">
          <span>Title <i className="clearnote">stored unencrypted</i></span>
          <input type="text" value={title} placeholder="e.g. Clinic note, 14 March" onChange={(e) => setTitle(e.target.value)} />
        </label>

        <label className="field">
          <span>The document <i className="clearnote enc">encrypted before it is stored</i></span>
          <textarea value={text} placeholder="Paste the text here, or attach a .txt or .pdf below…" onChange={(e) => { setText(e.target.value); setFileName(null); }} />
        </label>

        <div className="row">
          <label className="file-label">
            {reading ? "Reading…" : fileName ? `Loaded ${fileName}` : "Attach a .txt or .pdf"}
            <input className="sr-only" type="file" accept=".pdf,.txt,.md,text/plain,application/pdf" onChange={(e) => e.target.files?.[0] && pickFile(e.target.files[0])} />
          </label>
          <span className="small muted">{text.length.toLocaleString()} characters. A PDF is read in your browser; only its text is sent.</span>
        </div>

        {err && <p role="alert" style={{ color: "var(--conflict)" }}>{err}</p>}

        <div className="row">
          <button className="btn primary" disabled={!ready} onClick={submit}>
            {busy ? "Encrypting and submitting…" : "Encrypt and submit"}
          </button>
          {!ready && !busy && !reading && <span className="small muted">Add the document text to continue.</span>}
        </div>
      </div>
    </main>
  );
}
