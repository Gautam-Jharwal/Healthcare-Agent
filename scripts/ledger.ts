/**
 * Tests for the shared document ledger. No server needed:
 *   npx tsx scripts/ledger.ts
 *
 * These check the refusals, not the happy path alone: a tampered blob, a
 * revoked grant, a forged signature, an edited block and a dropped block must
 * all be caught, and the pipeline must still run on a clean read.
 */

import { blockHash, makeBlock, readChain, verifyChain } from "../lib/ledger/chain";
import { agreedChain, corruptNode, endorse, endorsementsValid, networkStatus, nodeChain, repairNode, setOnline, truncateNode } from "../lib/ledger/consensus";
import { NODES, QUORUM, nodeKeys } from "../lib/ledger/nodes";
import { decryptDocument, deriveParty, encryptDocument, newDocumentKey, sha256Hex, unwrapKey, wrapKeyFor } from "../lib/ledger/crypto";
import { ensureRegistered, grantAccess, inspectDocument, readForAgent, revokeAccess, submitCase, tamperDocument, caseSummaries } from "../lib/ledger";
import { getStorage } from "../lib/ledger/storage";
import { AGENT_ID } from "../lib/ledger/parties";
import { runGraphToEnd } from "../lib/engine/graph";
import type { Block, GrantPayload } from "../lib/ledger/types";

let passed = 0;
let failed = 0;

function ok(label: string, cond: boolean, extra = "") {
  if (cond) {
    passed++;
    console.log(`  ✓ ${label}`);
  } else {
    failed++;
    console.log(`  ✗ ${label}${extra ? ` — ${extra}` : ""}`);
  }
}

async function throws(label: string, fn: () => Promise<unknown>, match: RegExp) {
  try {
    await fn();
    failed++;
    console.log(`  ✗ ${label} — it did not throw`);
  } catch (e) {
    const m = e instanceof Error ? e.message : String(e);
    if (match.test(m)) {
      passed++;
      console.log(`  ✓ ${label}`);
    } else {
      failed++;
      console.log(`  ✗ ${label} — threw the wrong error: ${m}`);
    }
  }
}

const NOTE = [
  "INVESTIGATOR NOTE — Site 07 — St Mary's Hospital",
  "Patient code: LG-2026-0001. Female, 34 years.",
  "Reporter: Dr A. Rao, Consultant Physician, Site 07.",
  "",
  "Indication: urinary tract infection.",
  "Suspect product: Nitrofurantoin 100 mg oral, twice daily.",
  "Therapy start: 3 March 2026. Therapy stop: 11 March 2026.",
  "",
  "Narrative: The patient developed an itchy raised rash over the trunk on",
  "9 March 2026, two days before the drug was stopped. She was admitted for",
  "observation on 11 March 2026.",
  "",
  "Assessment: Urticaria. No rechallenge was attempted.",
  "Outcome: recovered on 15 March 2026.",
  "Concomitant medications: paracetamol 500 mg as needed.",
].join("\n");

const LABS = [
  "LABORATORY REPORT — City Diagnostics Lab",
  "Patient code: LG-2026-0001   Date of collection: 12 March 2026",
  "",
  "Eosinophils 8.1 % (ref 1 - 4) HIGH",
  "Haemoglobin 12.6 g/dL (ref 12.0 - 16.0)",
  "Platelet count 240,000 /uL (ref 150,000 - 450,000)",
].join("\n");

(async () => {
  const storage = getStorage();
  await storage.clear(NODES.map((n) => n.id));

  /* ---------------------------------------------------------------- */
  console.log("\nCrypto primitives");
  const a = deriveParty("passphrase-a", "st-marys");
  const a2 = deriveParty("passphrase-a", "st-marys");
  const b = deriveParty("passphrase-a", "city-lab");
  ok("the same passphrase and party derive the same keys", a.signPublicKey === a2.signPublicKey);
  ok("a different party derives different keys from the same passphrase", a.signPublicKey !== b.signPublicKey);
  ok("signing and key-exchange keys are not the same key", a.signPublicKey !== a.boxPublicKey);

  const key = newDocumentKey();
  const blob = encryptDocument(NOTE, key);
  ok("the ciphertext does not contain the plaintext", !blob.toString("latin1").includes("Nitrofurantoin"));
  ok("a document round-trips through encrypt and decrypt", decryptDocument(blob, key) === NOTE);

  const wrapped = wrapKeyFor(key, a.boxPublicKey);
  ok("a wrapped key unwraps for the intended reader", unwrapKey(wrapped, a.boxPrivate).equals(key));
  let wrongReader = false;
  try {
    unwrapKey(wrapped, b.boxPrivate);
  } catch {
    wrongReader = true;
  }
  ok("a wrapped key does not unwrap for anyone else", wrongReader);
  ok("two wraps of one key differ (fresh ephemeral key each time)", wrapKeyFor(key, a.boxPublicKey).ct !== wrapped.ct);

  /* ---------------------------------------------------------------- */
  console.log("\nRegistration and submission");
  const first = await ensureRegistered(storage);
  ok("all four parties register on an empty ledger", first.registered.length === 4, first.registered.join(", "));
  const second = await ensureRegistered(storage);
  ok("registering again is a no-op", second.registered.length === 0);
  ok("the chain verifies after registration", verifyChain((await agreedChain(storage)).chain).ok);

  const sub = await submitCase("st-marys", "Urticaria after nitrofurantoin", [
    { title: "Investigator note — Site 07", kind: "physician_note", text: NOTE },
  ]);
  ok("a submission writes SUBMIT plus two GRANT blocks", sub.blocks === 3, `wrote ${sub.blocks}`);
  const sub2 = await submitCase("city-lab", "Urticaria after nitrofurantoin", [
    { title: "Laboratory report — 12 Mar 2026", kind: "lab_report", text: LABS },
  ]);
  ok("two submissions with the same label are separate cases", sub.ledgerCase !== sub2.ledgerCase);
  ok("the chain still verifies after submissions", verifyChain((await agreedChain(storage)).chain).ok);

  const chainNow = (await agreedChain(storage)).chain;
  ok("no plaintext reached the chain", !JSON.stringify(chainNow).includes("Nitrofurantoin"));
  ok("the chain records the ciphertext hash", /"cipherHash":"[0-9a-f]{64}"/.test(JSON.stringify(chainNow)));

  /* ---------------------------------------------------------------- */
  console.log("\nThe agent's read");
  const read = await readForAgent(sub.ledgerCase);
  ok("the agent decrypts the granted document", read.bundle.documents[0].pages[0].text.includes("Nitrofurantoin"));
  ok("the hash check passed and is reported", read.checks.every((c) => c.hashMatched));
  ok("an ACCESS block was written for the read", read.accessBlocks.length === 1);
  ok("the bundle is marked as an upload with no reference answer", read.bundle.set === "upload" && !read.bundle.reference);

  const beforeReads = caseSummaries((await agreedChain(storage)).chain).find((c) => c.ledgerCase === sub.ledgerCase)!;
  ok("the case summary counts the read", beforeReads.reads === 1, `counted ${beforeReads.reads}`);

  console.log("\nThe pipeline runs on a ledger case unchanged");
  const file = await runGraphToEnd(read.bundle);
  const sourced = file.fields.filter((f) => f.status === "sourced").length;
  ok("the graph completes on the decrypted bundle", file.trace.length >= 8, `${file.trace.length} agents ran`);
  ok("fields were extracted from the decrypted text", sourced >= 7, `${sourced} sourced`);
  ok("the suspect product was read through the ledger", /nitrofurantoin/i.test(file.fields.find((f) => f.key === "suspect_drug")?.value ?? ""));
  ok("a route was chosen", file.route !== null, String(file.route));

  /* ---------------------------------------------------------------- */
  console.log("\nPicking documents across parties");
  const diary = await submitCase("patient-app", "Urticaria after nitrofurantoin", [
    { title: "Patient diary extract", kind: "patient_diary", text: "MY HEALTH DIARY\n\n9 Mar - Itchy rash on my chest and back.\n11 Mar - Went to hospital, they stopped the tablet.\n15 Mar - Rash gone." },
  ]);
  const chosen = [sub.docIds[0], sub2.docIds[0], diary.docIds[0]];
  const multi = await readForAgent({ docIds: chosen, label: "Assembled from three parties" });
  ok("a selection spanning three parties becomes one case", multi.bundle.documents.length === 3, `${multi.bundle.documents.length} documents`);
  ok("the selection keeps the order it was given", multi.bundle.documents.map((d) => d.id).join() === chosen.join());
  ok("the chosen label is used", multi.bundle.label === "Assembled from three parties");
  ok("the blurb names every contributing party", /St Mary's Hospital/.test(multi.bundle.blurb) && /City Diagnostics Lab/.test(multi.bundle.blurb) && /Patient reporting app/.test(multi.bundle.blurb), multi.bundle.blurb);
  ok("each check says who submitted it and which key opened it", multi.checks.every((c) => !!c.submittedBy && !!c.grantSeq && !!c.epkFingerprint));
  ok("the two documents were wrapped with different one-off keys", new Set(multi.checks.map((c) => c.epkFingerprint)).size === multi.checks.length);

  const multiFile = await runGraphToEnd(multi.bundle);
  ok("the graph runs on the assembled case", multiFile.trace.length >= 8);
  ok("it read all three documents", multiFile.inventory.length === 3, `${multiFile.inventory.length} indexed`);

  await throws("a selection naming a document that is not on the ledger is refused", () => readForAgent({ docIds: ["doc-doesnotexist"] }), /not on the ledger/);
  await throws("an empty selection is refused", () => readForAgent({ docIds: [] }), /No documents were selected/);

  console.log("\nThe key inspector");
  const insp = await inspectDocument(sub.docIds[0]);
  ok("it names the submitting party", insp.submittedByName === "St Mary's Hospital");
  ok("it lists both key holders", insp.holders.length === 2 && insp.holders.every((h) => h.active), JSON.stringify(insp.holders.map((h) => h.toName)));
  ok("each holder's wrapping used a different one-off key", insp.holders[0].epkFingerprint !== insp.holders[1].epkFingerprint);
  ok("the stored hash is checked against the ledger", insp.hashMatches && insp.storedHash === insp.cipherHash);
  ok("it reports the agent can read the document", insp.agentCanRead);
  ok("the steps are real, not boilerplate", insp.howItOpens.length === 9 && insp.howItOpens.every((s) => s.ok));
  ok("step 2 names the grant entry the key came from", /Entry \d+ wrapped this document's key/.test(insp.howItOpens[1].detail), insp.howItOpens[1].detail);
  ok("the history covers submit, grants and reads", insp.history.some((h) => h.type === "SUBMIT") && insp.history.filter((h) => h.type === "GRANT").length === 2 && insp.history.some((h) => h.type === "ACCESS"));

  /* ---------------------------------------------------------------- */
  console.log("\nRevocation");
  await revokeAccess(sub2.docIds[0], AGENT_ID, "consent withdrawn by the reporting lab");
  await throws(
    "a revoked case leaves the agent nothing it may read",
    () => readForAgent(sub2.ledgerCase),
    /no active grant/i,
  );
  const summaries = caseSummaries((await agreedChain(storage)).chain);
  ok("the UI view shows the document as revoked", summaries.find((c) => c.ledgerCase === sub2.ledgerCase)!.revoked === 1);

  await grantAccess(sub2.docIds[0], AGENT_ID);
  const reRead = await readForAgent(sub2.ledgerCase);
  ok("re-granting restores access (last grant or revoke wins)", reRead.bundle.documents.length === 1);
  ok("the re-granted document still decrypts to the original text", reRead.bundle.documents[0].pages[0].text.includes("Eosinophils"));

  /* ---------------------------------------------------------------- */
  console.log("\nTampering with a stored document");
  const t = await tamperDocument(sub.docIds[0]);
  ok("the demo tamper function edited the stored blob", t.ok);
  await throws(
    "a changed blob halts the pipeline before any decryption",
    () => readForAgent(sub.ledgerCase),
    /no longer matches the hash recorded on the ledger\. Pipeline halted/,
  );
  ok("the chain itself still verifies — the blob changed, not the log", verifyChain((await agreedChain(storage)).chain).ok);

  /* ---------------------------------------------------------------- */
  console.log("\nTampering with the log");
  const good = (await agreedChain(storage)).chain;

  const edited: Block[] = JSON.parse(JSON.stringify(good));
  (edited[5].payload as { title?: string }).title = "A different document";
  const e1 = verifyChain(edited);
  ok("editing a block's contents is caught", !e1.ok && /edited since it was written/.test(e1.problem!.reason), e1.problem?.reason);

  const dropped = good.filter((_, i) => i !== 4);
  const e2 = verifyChain(dropped);
  ok("removing a block is caught", !e2.ok, e2.problem?.reason);

  const reordered: Block[] = JSON.parse(JSON.stringify(good));
  [reordered[4], reordered[5]] = [reordered[5], reordered[4]];
  const e3 = verifyChain(reordered);
  ok("reordering blocks is caught", !e3.ok, e3.problem?.reason);

  const forged: Block[] = JSON.parse(JSON.stringify(good));
  {
    // A valid-looking block, correctly hashed and chained, signed by the wrong party.
    const impostor = deriveParty("some-other-passphrase", "city-lab");
    const base = {
      seq: forged.length + 1,
      at: new Date().toISOString(),
      type: "REVOKE" as const,
      actor: "city-lab",
      payload: { docId: sub.docIds[0], to: AGENT_ID },
      prevHash: forged[forged.length - 1].hash,
    };
    const hash = blockHash(base);
    const { signHash } = await import("../lib/ledger/crypto");
    forged.push({ ...base, hash, sig: signHash(hash, impostor.signPrivate) });
  }
  const e4 = verifyChain(forged);
  ok("a block signed by an unregistered key is caught", !e4.ok && /not signed by the registered key/.test(e4.problem!.reason), e4.problem?.reason);

  const crossOwner: Block[] = JSON.parse(JSON.stringify(good));
  {
    // city-lab tries to revoke the agent's access to st-marys' document.
    const { keysFor } = await import("../lib/ledger/parties");
    const keys = keysFor("city-lab");
    const base = {
      seq: crossOwner.length + 1,
      at: new Date().toISOString(),
      type: "REVOKE" as const,
      actor: "city-lab",
      payload: { docId: sub.docIds[0], to: AGENT_ID },
      prevHash: crossOwner[crossOwner.length - 1].hash,
    };
    const hash = blockHash(base);
    const { signHash } = await import("../lib/ledger/crypto");
    crossOwner.push({ ...base, hash, sig: signHash(hash, keys.signPrivate) });
  }
  const e5 = verifyChain(crossOwner);
  ok("one party cannot revoke another party's document", !e5.ok && /Only the submitting party/.test(e5.problem!.reason), e5.problem?.reason);

  const reRegistered: Block[] = JSON.parse(JSON.stringify(good));
  {
    const { keysFor } = await import("../lib/ledger/parties");
    const keys = keysFor("st-marys");
    const base = {
      seq: reRegistered.length + 1,
      at: new Date().toISOString(),
      type: "REGISTER" as const,
      actor: "st-marys",
      payload: { role: "source" as const, name: "St Mary's Hospital", signPublicKey: keys.signPublicKey, boxPublicKey: keys.boxPublicKey },
      prevHash: reRegistered[reRegistered.length - 1].hash,
    };
    const hash = blockHash(base);
    const { signHash } = await import("../lib/ledger/crypto");
    reRegistered.push({ ...base, hash, sig: signHash(hash, keys.signPrivate) });
  }
  const e6 = verifyChain(reRegistered);
  ok("a party cannot swap its keys by registering twice", !e6.ok && /more than once/.test(e6.problem!.reason), e6.problem?.reason);

  /* ---------------------------------------------------------------- */
  console.log("\nA broken log stops the agent entirely");
  await storage.clear(NODES.map((n) => n.id));
  await ensureRegistered(storage);
  const s3 = await submitCase("st-marys", "Chain break check", [{ title: "Note", kind: "physician_note", text: NOTE }]);
  {
    // Rewrite the stored log with one block edited, then ask the agent to read.
    const blocks = (await agreedChain(storage)).chain;
    (blocks[5].payload as { title?: string }).title = "edited after the fact";
    for (const n of NODES) await storage.replaceBlocks(n.id, blocks.map((x) => JSON.stringify(x)));
  }
  await throws(
    "the agent refuses when every node's copy has been rewritten",
    () => readForAgent(s3.ledgerCase),
    /No document was read/s,
  );
  await storage.clear(NODES.map((n) => n.id));

  /* ---------------------------------------------------------------- */
  console.log("\nConsensus: the network");
  await ensureRegistered(storage);
  const net0 = await networkStatus(storage);
  ok(`all ${NODES.length} nodes hold the same head`, net0.healthy === NODES.length && net0.majorityCount === NODES.length);
  ok("the quorum is a majority, not everyone", QUORUM > NODES.length / 2 && QUORUM < NODES.length);

  const cs = await submitCase("st-marys", "Consensus check", [{ title: "Note", kind: "physician_note", text: NOTE }]);
  const chainA = await nodeChain(storage, NODES[0].id);
  const lastBlock = chainA[chainA.length - 1];
  ok("a committed block carries node endorsements", (lastBlock.endorsements?.length ?? 0) >= QUORUM, String(lastBlock.endorsements?.length));
  ok("the endorsements verify against the nodes' registered keys", endorsementsValid(lastBlock).ok);
  ok("every node holds an identical copy", new Set(await Promise.all(NODES.map(async (n) => (await nodeChain(storage, n.id)).length))).size === 1);

  {
    // A block nobody asked for: valid-looking, but never endorsed.
    const forgedBlock = { ...lastBlock, endorsements: [] };
    ok("a block with no endorsements fails verification", !verifyChain([...chainA.slice(0, -1), forgedBlock], { requireEndorsements: true }).ok);
    const faked = { ...lastBlock, endorsements: [{ node: NODES[0].id, sig: lastBlock.endorsements![1].sig }] };
    ok("an endorsement signed by the wrong node is caught", !endorsementsValid(faked).ok);
  }

  console.log("\nOne bad node is survived");
  const bad = await corruptNode(storage, NODES[1].id);
  ok("a node's copy can be altered for the demo", bad.ok);
  const net1 = await networkStatus(storage);
  ok("the altered node is reported as diverged", net1.diverged.includes(NODES[1].id), net1.diverged.join());
  ok("only three nodes are now healthy", net1.healthy === 3, `healthy=${net1.healthy}`);
  // Worth being precise about: the edit was to a block in the middle, so the
  // node's HEAD is unchanged and still matches everyone else's. Comparing
  // heads alone would miss this. It is caught because each node re-verifies
  // its whole copy, not just its last entry.
  ok("an edit below the head leaves the head matching, so heads alone would miss it", net1.majorityCount === NODES.length);
  ok("it is caught anyway, because each node re-verifies its whole copy", net1.nodes.find((n) => n.id === NODES[1].id)!.chainOk === false);
  ok("the network can still commit and read", net1.canCommit);
  const stillReads = await readForAgent({ ledgerCase: cs.ledgerCase });
  ok("the agent reads from the agreed copy, not the altered one", stillReads.bundle.documents.length === 1);

  const fixed = await repairNode(storage, NODES[1].id);
  ok("a diverged node can be repaired from the agreed history", fixed.height > 0 && (await networkStatus(storage)).healthy === NODES.length);

  console.log("\nDropping entries is what a single log cannot catch");
  const tr = await truncateNode(storage, NODES[2].id, 2);
  ok("entries can be dropped from one node", tr.ok);
  const net2 = await networkStatus(storage);
  ok("the shortened node is caught by comparison with the others", net2.diverged.includes(NODES[2].id));
  ok("its height is visibly behind", net2.nodes.find((n) => n.id === NODES[2].id)!.height < net2.height);
  await repairNode(storage, NODES[2].id);

  console.log("\nQuorum");
  setOnline(NODES[0].id, false);
  ok("the network tolerates one node being offline", (await networkStatus(storage)).canCommit);
  const okWhileDown = await submitCase("city-lab", "Written with one node down", [{ title: "Lab", kind: "lab_report", text: LABS }]);
  ok("a block still commits with three of four", okWhileDown.docIds.length === 1);
  const behind = (await networkStatus(storage)).nodes.find((n) => n.id === NODES[0].id)!;
  ok("the offline node is left behind rather than written to", behind.height < (await networkStatus(storage)).height);

  setOnline(NODES[1].id, false);
  ok("two nodes down means no quorum", !(await networkStatus(storage)).canCommit);
  await throws(
    "nothing commits without a quorum",
    () => submitCase("city-lab", "Should not be written", [{ title: "Lab", kind: "lab_report", text: LABS }]),
    /does not agree on a current state|did not reach quorum/,
  );
  await throws("and nothing can be read either", () => readForAgent({ ledgerCase: cs.ledgerCase }), /does not agree on a current state/);

  setOnline(NODES[0].id, true);
  setOnline(NODES[1].id, true);
  await repairNode(storage, NODES[0].id);
  await repairNode(storage, NODES[1].id);
  const net3 = await networkStatus(storage);
  ok("bringing the nodes back and repairing them restores the network", net3.healthy === NODES.length && net3.canCommit);

  {
    // Endorsement is independent: a node is asked, and it can say no.
    const chain = (await agreedChain(storage)).chain;
    const wrong = makeBlock(chain, nodeKeys(NODES[0].id), "ACCESS", { docId: "doc-nope", ledgerCase: "x", purpose: "test" });
    const r = await endorse(storage, NODES[3].id, wrong);
    ok("a node refuses a block from an actor that is not a registered party", !r.ok && /has not registered keys/.test(r.reason ?? ""), r.reason);
  }

  await storage.clear(NODES.map((n) => n.id));

  /* ---------------------------------------------------------------- */
  console.log("\nSubmission links");
  {
    const { submitLinks, partyForToken, tokenFor } = await import("../lib/ledger/links");
    const links = submitLinks();
    ok("there is a link for each submitting party, and none for the agent", links.length === 3 && !links.some((l) => l.partyId === "sure-agent"));
    ok("a token resolves back to its own party", links.every((l) => partyForToken(l.token) === l.partyId));
    ok("the three tokens differ", new Set(links.map((l) => l.token)).size === 3);
    ok("a made-up token resolves to nobody", partyForToken("0".repeat(20)) === null);
    ok("a token of the wrong length is refused", partyForToken("abc") === null);
    ok("a token is case-insensitive to paste", partyForToken(links[0].token.toUpperCase()) === links[0].partyId);
    const before = tokenFor("st-marys");
    process.env.SURE_LINK_SECRET = "a-different-secret";
    ok("changing the secret changes every link", tokenFor("st-marys") !== before);
    ok("a link from the old secret stops working", partyForToken(before) === null);
    delete process.env.SURE_LINK_SECRET;
  }

  console.log("\nA submission receipt tells the submitter nothing secret");
  {
    const r = await submitCase("city-lab", "Receipt check", [{ title: "Lab report", kind: "lab_report", text: LABS }]);
    const rec = r.receipt[0];
    ok("the receipt carries a hash, not the text", /^[0-9a-f]{64}$/.test(rec.cipherHash) && !JSON.stringify(rec).includes("Eosinophils"));
    ok("the hash in the receipt is the hash on the log", rec.cipherHash === (await inspectDocument(rec.docId)).cipherHash);
    ok("it names the entry the submission was recorded at", rec.submitSeq > 0);
    ok("it says who can read the document", rec.grantedTo.includes("SURE agent") && rec.grantedTo.includes("City Diagnostics Lab"));
  }

  /* ---------------------------------------------------------------- */
  console.log("\nA changed passphrase is explained, not dumped as a crypto error");
  await storage.clear(NODES.map((n) => n.id));
  process.env.SURE_DEMO_PASSPHRASE = "ledger-test-sources";
  process.env.SURE_AGENT_PASSPHRASE = "ledger-test-agent";
  await ensureRegistered(storage);
  const s4 = await submitCase("st-marys", "Passphrase check", [{ title: "Note", kind: "physician_note", text: NOTE }]);
  ok("it reads with the passphrase it was granted under", (await readForAgent({ ledgerCase: s4.ledgerCase })).bundle.documents.length === 1);
  process.env.SURE_AGENT_PASSPHRASE = "ledger-test-agent-CHANGED";
  await throws(
    "changing the agent passphrase gives a plain explanation",
    () => readForAgent({ ledgerCase: s4.ledgerCase }),
    /SURE_AGENT_PASSPHRASE has almost certainly changed/,
  );
  const insp2 = await inspectDocument(s4.docIds[0]);
  ok("the inspector flags the mismatched key at step 4", !insp2.howItOpens[3].ok && /does NOT match the key registered/.test(insp2.howItOpens[3].detail));
  ok("the inspector no longer claims the document is readable", !insp2.agentCanRead);
  process.env.SURE_AGENT_PASSPHRASE = "ledger-test-agent";
  ok("restoring the passphrase restores access", (await readForAgent({ ledgerCase: s4.ledgerCase })).bundle.documents.length === 1);
  delete process.env.SURE_DEMO_PASSPHRASE;
  delete process.env.SURE_AGENT_PASSPHRASE;

  await storage.clear(NODES.map((n) => n.id));
  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed) process.exit(1);
})();
