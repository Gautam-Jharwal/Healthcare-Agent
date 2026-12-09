# Shared document ledger

**Single-node demo ledger: tamper-evident, not decentralised.**
It is not a blockchain network, nothing in it is immutable, and no part of it has
been reviewed by a security engineer. It is a demonstration of a document-sharing
pattern, built with Node's own `crypto` and no new dependencies.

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

**No document text is ever on the log** — only the hash of the ciphertext and
wrapped keys. The ciphertext itself lives in the blob store beside the log.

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

## Running it

```bash
npm run test:ledger    # 39 checks: crypto, refusals, tampering, a full pipeline run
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
