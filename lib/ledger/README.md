# Shared document ledger

**A permissioned network of four validating nodes, all operated by one deployment.**

What is real: each node keeps its own copy of the log, validates every proposed
block independently against the full rule set, and signs it. A block commits only
when a quorum (3 of 4) has signed, and those signatures travel inside the block so
anyone can re-check the quorum later. One node going wrong — altered, truncated,
stale or offline — is detected and survived.

What is not: this deployment operates all four nodes. Separate copies in one
operator's storage are not four independent organisations, so a determined
operator could rewrite all four together. Independence is operational, not a
property of the code; it arrives when each stakeholder runs its own node. Nothing
here has been reviewed by a security engineer, and it is built with Node's own
`crypto` and no new dependencies.

## Why it is here

Until now a person uploaded files and the pipeline trusted them. A real
pharmacovigilance case does not arrive that way: the site, the lab and the
patient each hold their own part of it, and a marketing-authorisation holder
has to be able to say later *which* document it processed and *who* gave it to
them.

This layer replaces the upload with a shared log. Each party submits its own
documents, encrypted. The agent reads a case only when all of the following hold,
and refuses the whole run otherwise:

1. the entire log verifies — order, hash links, signatures, key registrations
   and who is allowed to grant what;
2. the submitting party has an **active grant** of that document's key to the agent;
3. the stored ciphertext still hashes to the value recorded when it was submitted.

Every read writes an `ACCESS` entry back to the log, so a read cannot happen
without leaving a trace.

**None of the pipeline changed.** The ledger decides which documents reach
`runGraph`. Extraction, seriousness, routing, the narrative check and the
reviewer gate behave exactly as before.

## Choosing the documents

Nobody submits "a case". The site submits its note, the lab submits its report,
the patient's app submits a diary — three separate submissions, three separate
parties, three separate entries on the log. The case is what a reviewer
*assembles* from them.

So `/ledger` lets you tick any set of documents, across cases and across
parties, give the assembly a label, and run the nine agents on exactly that set.
A document the agent holds no key for cannot be ticked.

This is visible in the output, not just the plumbing: the City lab's report on
its own is held at **1 of 4** minimum criteria — a lab report names no reporter,
no event and no suspect product. Tick all three parties' documents and the same
pipeline reaches **4 of 4**, drafts, and starts a 15-day clock. One screen, and
the argument for sharing between parties makes itself.

`readForAgent` takes either form:

```ts
readForAgent({ ledgerCase: "Angioedema after ramipril#146f" })   // as submitted
readForAgent({ docIds: ["doc-8a3e…", "doc-09be…"], label: "…" }) // assembled
```

A selection keeps the order it was given, refuses outright if any id is not on
the ledger, and writes each document's `ACCESS` entry against the case it was
*submitted* under — so a document's read history stays with the document however
it is later combined.

## The key inspector

Every document row has a **Keys** button. It answers "which key opens this, and
how" with this ledger's real values, not an illustration:

* **Who holds a key** — each reader, the one-off public key their copy was
  wrapped with, the entry that recorded it, and whether it is still usable.
  The document is encrypted once; the key is wrapped per reader, so a reader
  can be added or removed without re-encrypting anything.
* **The nine steps** — verify the log → find the grant → re-hash the stored
  bytes → rebuild the agent's key from its passphrase → X25519 → HKDF → unwrap
  → AES-GCM decrypt → write `ACCESS`. Each step carries the real entry number,
  fingerprint or hash, and turns red at the step that would actually fail.
* **The document's whole history** — every submit, grant, revoke and read.

Revoke a key and reopen the panel: step 2 goes red and says who withheld it.
Alter the stored bytes and step 3 goes red with both hashes side by side.

## Consensus

The flow follows Hyperledger Fabric's shape — **propose, endorse, commit**:

1. A proposer builds a block on the head the network agrees on.
2. Every node is asked to endorse. Each validates **against its own copy**: does
   it link to my head, is it signed by the party it claims, is that party allowed
   to do this. A node that disagrees refuses and says why.
3. With **3 of 4** endorsements the block commits, carrying those signatures,
   to every node that endorsed it.
4. With fewer, nothing is written anywhere. A minority cannot commit.

`QUORUM = 3` of 4 is the classic 2f+1 with f=1: the network keeps working while
one node is offline, stale or actively wrong, and stops rather than committing
something only a minority accepts.

A node that refuses is **left behind rather than overwritten** — silently
overwriting it would defeat the point of keeping separate copies. It shows as
*behind* or *altered* in the network panel and can be repaired from the agreed
history.

Reads go through `agreedChain()`, which refuses unless a quorum of nodes is
healthy and on the same head, so a single altered node cannot feed the agent a
doctored history.

### What the demo controls show

| Control | What happens |
|---|---|
| **Take offline** | Commits still succeed at 3 of 4; the node falls behind visibly. Take a second offline and nothing commits or reads. |
| **Alter copy** | Edits an entry below that node's head. Its head still matches everyone else's — so comparing heads alone would miss it — but the node re-verifies its whole copy and reports the broken hash. |
| **Drop entries** | Deletes that node's two most recent entries. **This is the attack a single log cannot catch**, and the other three hold them. |
| **Repair** | Copies the agreed history back over the node. |

## The log

A block is `{ seq, at, type, actor, payload, prevHash, hash, sig }`.

```
hash = sha256(JSON.stringify([seq, at, type, actor, payload, prevHash]))
sig  = Ed25519(hash) by the actor
```

Genesis `prevHash` is 64 zeros. Five block types:

| Type | Written by | Records |
|---|---|---|
| `REGISTER` | any party, once | its Ed25519 and X25519 **public** keys |
| `SUBMIT` | a source | docId, case, title, kind, **sha256 of the ciphertext**, size |
| `GRANT` | the submitting party | the document key, wrapped for one reader |
| `REVOKE` | the submitting party | that reader's access, withdrawn |
| `ACCESS` | the agent | that it read a document, and why |

The API is `GET /api/ledger` for the whole state, `GET /api/ledger?doc=<id>` for
one document's key story, and `POST /api/ledger` for submit / grant / revoke /
tamper / reset. `POST /api/run` accepts `{ ledgerCase }` or
`{ ledgerDocIds, ledgerLabel }` and decrypts server-side, so plaintext never
reaches the browser.

**No document text is ever on the log** — only the hash of the ciphertext and
wrapped keys. The ciphertext itself lives in the blob store beside the log.

**Metadata is not encrypted.** The case label, document title, document type and
size sit on the log in the clear, because a ledger nobody can browse is useless.
So the body of a report is protected and the fact that *a party submitted a
laboratory report to a case called "Angioedema after ramipril"* is not. The
submission page says this next to the two fields it affects, and a real
deployment would either accept it or move to opaque case references.

## Cryptography

| Purpose | Primitive |
|---|---|
| Document encryption | AES-256-GCM, blob laid out as `iv(12) \| tag(16) \| ciphertext` |
| Signatures | Ed25519 |
| Wrapping a document key for one reader | ephemeral X25519 ECDH → HKDF-SHA256 → AES-256-GCM |
| Deriving a party's keys | scrypt(passphrase, `sure-ledger\|<partyId>\|sign` or `\|box`, 32) |

Keys are **derived, never stored**. A 32-byte scrypt seed is dressed in the fixed
PKCS8 DER header for its algorithm (`302e020100300506032b6570…` for Ed25519,
`…2b656e…` for X25519) and imported for the length of one request. The store
holds public keys only.

A fresh ephemeral key pair is generated per wrap, so granting one document to two
readers produces two unrelated wrappings and no long-term key is involved.

## Parties

| id | Role | Stands for |
|---|---|---|
| `st-marys` | source | the treating site, submitting the investigator note |
| `city-lab` | source | the pathology lab, submitting the laboratory report |
| `patient-app` | source | a consumer app, submitting the patient's diary |
| `sure-agent` | agent | the pipeline, reading what it has been granted |

Passphrases come from `SURE_DEMO_PASSPHRASE` (the three sources) and
`SURE_AGENT_PASSPHRASE` (the agent). **If either is unset the code falls back to a
passphrase published in this repository and the UI says so in red.** A default
passphrase means anyone can derive those keys and sign in a party's name, so the
signatures prove nothing until real values are set in the deployment environment.

## Storage

Chosen automatically:

* **Upstash / Vercel KV** when `UPSTASH_REDIS_REST_URL` + `UPSTASH_REDIS_REST_TOKEN`
  (or `KV_REST_API_URL` + `KV_REST_API_TOKEN`) are set. Plain `fetch` against the
  REST API: `RPUSH`/`LRANGE` for blocks, `SET`/`GET` for blobs.
* **In memory on `globalThis`** otherwise. It resets when the instance recycles and
  a second instance starts empty. The UI states which is active and warns about this.

Deliberately **not** the filesystem: Vercel's is read-only at runtime and a writable
temp directory does not survive the next invocation, so a file-backed ledger would
appear to work and then quietly lose blocks.

## What verification proves

`verifyChain()` checks, in order, that every block is in sequence, links to the hash
before it, hashes to its own contents, is signed by the key its actor registered,
that no party registered twice, and that only the submitting party granted or
revoked a document.

So it proves:

* **no entry was edited after it was written** — changing one breaks every hash after it;
* **who wrote each entry** — one party cannot write in another's name;
* **the agent read what was submitted** — the stored bytes are re-hashed before anything is decrypted.

It does **not** prove:

* **that the log is complete.** One writer with access to the store could drop the
  most recent entries and nothing here would notice. Catching that needs a copy
  held independently by someone else — which is the part a distributed ledger adds
  and this demo does not have. This is the honest answer to "is it a blockchain".
* **privacy from the operator.** Keys derive from passphrases in this deployment's
  environment, so whoever controls the environment can derive them. Real separation
  needs each party to hold its own key, which is a key-management problem rather
  than a ledger one.
* **that a submitted document is true.** It proves provenance and integrity, not accuracy.

## Submission links

`/ledger` issues one link per submitting party, e.g. `/submit/86150859c297c3cabdcc`.
Open it on any device and you can submit a document as that party — paste text
or attach a `.txt` or `.pdf`, which is read in the browser so only its text is
sent. The submitter then sees a receipt: the document reference, the encrypted
size, the SHA-256 it was recorded under, which entry holds it, and who now has a
key. They see nothing else on the ledger.

The token is `sha256(secret | "submit-link" | partyId)` truncated to 20 hex
characters, where the secret is `SURE_LINK_SECRET`, falling back to
`SURE_DEMO_PASSPHRASE`. Nothing is stored, so links survive a restart and a
wiped ledger. Changing the secret invalidates every link at once.

**A link is a bearer credential.** Whoever holds it can submit in that party's
name, and so can anyone they forward it to. That is precisely the part a real
deployment replaces with authentication, and the UI says so rather than implying
the link is a security control.

## Running it

```bash
npm run test:ledger    # 57 checks: crypto, selection, key inspector, refusals, tampering
npm run dev            # then open /ledger
```

The `/ledger` page has an **Alter stored bytes** button on every document. It flips
one byte of the stored ciphertext. The log still verifies — nothing on it changed —
but the agent's hash check now fails and the run halts before any decryption. That
is the demonstration worth showing.

## Files

```
lib/ledger/
  types.ts      block, payload and view types
  crypto.ts     key derivation, AES-GCM, Ed25519, X25519 + HKDF wrapping
  storage.ts    Upstash REST or in-memory adapter
  chain.ts      hashing, appending, verifyChain, current-state helpers
  index.ts      submit, grant, revoke, readForAgent, views for the UI
app/ledger/page.tsx     the UI
app/api/ledger/route.ts submit / grant / revoke / tamper / reset
app/api/run/route.ts    accepts { ledgerCase } and decrypts server-side
scripts/ledger.ts       the tests
```
