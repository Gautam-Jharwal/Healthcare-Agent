/**
 * Cryptography for the shared document ledger. Node's own `crypto` only —
 * no new dependencies, so nothing new can break a build.
 *
 * Three jobs:
 *   1. Derive a party's keys from a passphrase. Nothing secret is ever stored:
 *      the store holds public keys, and a private key exists only for the
 *      length of one request.
 *   2. Encrypt a document under its own random key (AES-256-GCM).
 *   3. Wrap that document key for one named reader (X25519 ECDH + HKDF), so a
 *      reader who was never granted access cannot decrypt the blob even with
 *      the store in front of them.
 */

import {
  createPrivateKey,
  createPublicKey,
  createCipheriv,
  createDecipheriv,
  createHash,
  diffieHellman,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
  scryptSync,
  sign as nodeSign,
  verify as nodeVerify,
  type KeyObject,
} from "node:crypto";

import type { WrappedKey } from "./types";

/* ------------------------------------------------------------------ */
/* Key derivation                                                      */
/* ------------------------------------------------------------------ */

/**
 * PKCS8 DER wrappers for a raw 32-byte seed. A seed alone is not an importable
 * key, so it is dressed in the fixed DER header for its algorithm:
 *   SEQUENCE(46) { INTEGER 0, SEQUENCE { OID }, OCTETSTRING { OCTETSTRING(32) } }
 */
const PKCS8_ED25519 = "302e020100300506032b657004220420";
const PKCS8_X25519 = "302e020100300506032b656e04220420";

export type KeyUse = "sign" | "box";

/** scrypt turns a human passphrase into a 32-byte seed, per party and per use. */
export function deriveSeed(passphrase: string, partyId: string, use: KeyUse): Buffer {
  return scryptSync(passphrase, `sure-ledger|${partyId}|${use}`, 32);
}

function privateFromSeed(seed: Buffer, use: KeyUse): KeyObject {
  const prefix = use === "sign" ? PKCS8_ED25519 : PKCS8_X25519;
  const der = Buffer.concat([Buffer.from(prefix, "hex"), seed]);
  return createPrivateKey({ key: der, format: "der", type: "pkcs8" });
}

export interface PartyKeys {
  partyId: string;
  signPrivate: KeyObject;
  signPublicKey: string;
  boxPrivate: KeyObject;
  boxPublicKey: string;
}

/**
 * scrypt is deliberately slow, and verifying a chain of N blocks against M
 * nodes asks for the same key thousands of times. Keys are memoised for the
 * life of the process, keyed by the passphrase that produced them — so a
 * changed passphrase still produces different keys, and nothing is written to
 * disk or to the store. They are still never persisted; this is a cache, not
 * a keystore.
 */
const keyCache = new Map<string, PartyKeys>();

export function deriveParty(passphrase: string, partyId: string): PartyKeys {
  const cacheKey = `${sha256Hex(passphrase)}|${partyId}`;
  const hit = keyCache.get(cacheKey);
  if (hit) return hit;

  const signPrivate = privateFromSeed(deriveSeed(passphrase, partyId, "sign"), "sign");
  const boxPrivate = privateFromSeed(deriveSeed(passphrase, partyId, "box"), "box");
  const keys: PartyKeys = {
    partyId,
    signPrivate,
    signPublicKey: exportPublic(signPrivate),
    boxPrivate,
    boxPublicKey: exportPublic(boxPrivate),
  };
  if (keyCache.size > 64) keyCache.clear();
  keyCache.set(cacheKey, keys);
  return keys;
}

/** Public keys travel as base64 SPKI DER, which imports back without guesswork. */
export function exportPublic(priv: KeyObject): string {
  return createPublicKey(priv).export({ format: "der", type: "spki" }).toString("base64");
}

export function importPublic(b64: string): KeyObject {
  return createPublicKey({ key: Buffer.from(b64, "base64"), format: "der", type: "spki" });
}

/** Short, readable stand-in for a public key, for the UI. */
export function fingerprint(publicKeyB64: string): string {
  const h = createHash("sha256").update(Buffer.from(publicKeyB64, "base64")).digest("hex");
  return h.slice(0, 16).replace(/(.{4})(?=.)/g, "$1 ");
}

/* ------------------------------------------------------------------ */
/* Hashing and signatures                                              */
/* ------------------------------------------------------------------ */

export function sha256Hex(data: Buffer | string): string {
  return createHash("sha256").update(data).digest("hex");
}

export function signHash(hashHex: string, signPrivate: KeyObject): string {
  return nodeSign(null, Buffer.from(hashHex, "utf8"), signPrivate).toString("base64");
}

export function verifyHash(hashHex: string, sigB64: string, signPublicKeyB64: string): boolean {
  try {
    return nodeVerify(null, Buffer.from(hashHex, "utf8"), importPublic(signPublicKeyB64), Buffer.from(sigB64, "base64"));
  } catch {
    return false;
  }
}

/* ------------------------------------------------------------------ */
/* Document encryption                                                 */
/* ------------------------------------------------------------------ */

export function newDocumentKey(): Buffer {
  return randomBytes(32);
}

/** Blob layout is fixed: iv (12) | tag (16) | ciphertext. */
export function encryptDocument(plaintext: string, key: Buffer): Buffer {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key, iv);
  const ct = Buffer.concat([c.update(plaintext, "utf8"), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), ct]);
}

export function decryptDocument(blob: Buffer, key: Buffer): string {
  if (blob.length < 29) throw new Error("ciphertext is too short to be a document blob");
  const iv = blob.subarray(0, 12);
  const tag = blob.subarray(12, 28);
  const ct = blob.subarray(28);
  const d = createDecipheriv("aes-256-gcm", key, iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(ct), d.final()]).toString("utf8");
}

/* ------------------------------------------------------------------ */
/* Key wrapping, one reader at a time                                  */
/* ------------------------------------------------------------------ */

const WRAP_INFO = Buffer.from("sure-ledger/doc-key-wrap/v1", "utf8");

function kek(shared: Buffer, epkB64: string, recipientPubB64: string): Buffer {
  const salt = Buffer.from(sha256Hex(epkB64 + "|" + recipientPubB64), "hex");
  return Buffer.from(hkdfSync("sha256", shared, salt, WRAP_INFO, 32));
}

/**
 * Wraps a document key for one recipient. A fresh ephemeral key pair per wrap
 * means the same document granted to two readers produces two unrelated
 * wrappings, and the sender's long-term key is never involved.
 */
export function wrapKeyFor(docKey: Buffer, recipientBoxPublicKeyB64: string): WrappedKey {
  const eph = generateKeyPairSync("x25519");
  const epk = exportPublic(eph.privateKey);
  const shared = diffieHellman({ privateKey: eph.privateKey, publicKey: importPublic(recipientBoxPublicKeyB64) });
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", kek(shared, epk, recipientBoxPublicKeyB64), iv);
  const ct = Buffer.concat([c.update(docKey), c.final()]);
  return { epk, iv: iv.toString("base64"), tag: c.getAuthTag().toString("base64"), ct: ct.toString("base64") };
}

export function unwrapKey(w: WrappedKey, recipientBoxPrivate: KeyObject): Buffer {
  const shared = diffieHellman({ privateKey: recipientBoxPrivate, publicKey: importPublic(w.epk) });
  const d = createDecipheriv(
    "aes-256-gcm",
    kek(shared, w.epk, exportPublic(recipientBoxPrivate)),
    Buffer.from(w.iv, "base64"),
  );
  d.setAuthTag(Buffer.from(w.tag, "base64"));
  const key = Buffer.concat([d.update(Buffer.from(w.ct, "base64")), d.final()]);
  if (key.length !== 32) throw new Error("unwrapped document key has the wrong length");
  return key;
}
