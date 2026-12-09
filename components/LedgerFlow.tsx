"use client";

/**
 * The ledger's own flow, drawn in the same language as the agent graph so the
 * two pages read as one system: a party's half on the left, the agent's half
 * on the right, and a gate that decides whether a document is opened at all.
 *
 * The states are live, not decorative. Alter a stored document and the hash
 * check turns red; revoke a key and the withheld branch lights; break the log
 * and the whole right-hand side stops at "Verify log".
 */

export type FlowId =
  | "party" | "encrypt" | "store" | "record" | "grant"
  | "verify" | "hash" | "gate" | "decrypt" | "halt" | "withheld" | "access";
export type FlowState = "idle" | "done" | "stopped" | "held" | "read" | "skipped";

const NODES: { id: FlowId; x: number; y: number; label: string; sub?: string; shape?: "diamond"; round?: boolean }[] = [
  { id: "party", x: 68, y: 92, label: "Party", sub: "site, lab, patient", round: true },
  { id: "encrypt", x: 188, y: 92, label: "Encrypt", sub: "AES-256-GCM" },
  { id: "store", x: 308, y: 92, label: "Store", sub: "ciphertext only" },
  { id: "record", x: 428, y: 92, label: "Record", sub: "SUBMIT + hash" },
  { id: "grant", x: 548, y: 92, label: "Grant key", sub: "wrapped per reader" },
  { id: "verify", x: 690, y: 92, label: "Verify log", sub: "links, signatures" },
  { id: "hash", x: 810, y: 92, label: "Hash check", sub: "bytes vs ledger" },
  { id: "gate", x: 916, y: 92, label: "Open?", shape: "diamond" },
  { id: "decrypt", x: 1032, y: 40, label: "Decrypt", sub: "unwrap, then agents" },
  { id: "halt", x: 1032, y: 92, label: "Halt", sub: "bytes changed" },
  { id: "withheld", x: 1032, y: 144, label: "Withheld", sub: "no key held" },
  { id: "access", x: 1162, y: 40, label: "ACCESS", sub: "read recorded", round: true },
];
const W = 108, H = 44;

const EDGES: [FlowId, FlowId, string?][] = [
  ["party", "encrypt"], ["encrypt", "store"], ["store", "record"], ["record", "grant"],
  ["grant", "verify", "handoff"],
  ["verify", "hash"], ["hash", "gate"],
  ["gate", "decrypt", "open"], ["gate", "halt", "halt"], ["gate", "withheld", "withheld"],
  ["decrypt", "access"],
];

function pos(id: FlowId) { return NODES.find((n) => n.id === id)!; }

function edgePath(a: FlowId, b: FlowId) {
  const A = pos(a), B = pos(b);
  const ax = A.shape === "diamond" ? A.x + 26 : A.x + W / 2;
  const bx = B.shape === "diamond" ? B.x - 26 : B.x - W / 2;
  if (A.y === B.y) return `M${ax},${A.y} L${bx - 4},${B.y}`;
  const mx = (ax + bx) / 2;
  return `M${ax},${A.y} C${mx},${A.y} ${mx},${B.y} ${bx - 4},${B.y}`;
}

export interface LedgerFlowProps {
  states: Partial<Record<FlowId, FlowState>>;
  /** Which branch the gate is currently taking, for edge colouring. */
  outcome: "open" | "halt" | "withheld" | null;
  /** Lights the revoke / re-grant loop over the Grant node. */
  revoked: boolean;
  /** Why the run would halt, so the node does not claim the wrong reason. */
  haltReason?: string;
  caption?: string;
}

export default function LedgerFlow({ states, outcome, revoked, haltReason, caption }: LedgerFlowProps) {
  const st = (id: FlowId): FlowState => states[id] ?? "idle";
  const edgeClass = (a: FlowId, b: FlowId, kind?: string) => {
    const sa = st(a), sb = st(b);
    if (sa === "skipped" || sb === "skipped") return "edge off";
    if (kind === "halt" && outcome === "halt") return "edge esc";
    if (kind === "withheld" && outcome === "withheld") return "edge hold";
    if (kind && kind !== "handoff" && outcome && kind !== outcome) return "edge off";
    if (sa !== "idle" && sb !== "idle") return "edge done";
    return "edge";
  };

  return (
    <div className="pipe-wrap">
      <svg className="pipe" viewBox="0 0 1230 186" role="img" aria-label={caption ?? "How a document reaches the agents"}>
        <defs>
          <marker id="larr" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M0,0 L10,5 L0,10 z" fill="currentColor" style={{ color: "var(--ink-3)" }} />
          </marker>
        </defs>

        {/* the handoff: everything left of this line is the submitting party's */}
        <line className="lane-rule" x1={620} y1={18} x2={620} y2={168} />
        <text className="lane-label" x={344} y={26}>a party submits</text>
        <text className="lane-label" x={900} y={26}>the agent reads</text>

        {EDGES.map(([a, b, k]) => (
          <path key={a + b} d={edgePath(a, b)} className={edgeClass(a, b, k)} markerEnd="url(#larr)" />
        ))}

        {/* access can be given back after it is taken away: last one wins */}
        <path
          className={`loop ${revoked ? "used" : ""}`}
          d={`M${pos("grant").x - 22},${92 - H / 2} C${pos("grant").x - 30},28 ${pos("grant").x + 30},28 ${pos("grant").x + 22},${92 - H / 2 - 2}`}
          markerEnd="url(#larr)"
        />
        <text className={`loop-label ${revoked ? "used" : ""}`} x={pos("grant").x} y={24}>revoke / re-grant</text>

        {NODES.map((n) => {
          const s = st(n.id);
          return (
            <g key={n.id} className={`node ${s}`}>
              <title>{`${n.label}: ${s}`}</title>
              {n.shape === "diamond" ? (
                <path className="shape" d={`M${n.x},${n.y - 26} L${n.x + 26},${n.y} L${n.x},${n.y + 26} L${n.x - 26},${n.y} Z`} />
              ) : (
                <rect x={n.x - W / 2} y={n.y - H / 2} width={W} height={H} rx={n.round ? 22 : 8} />
              )}
              <text x={n.x} y={n.sub ? n.y - 7 : n.y}>{n.label}</text>
              {n.sub && <text className="sub" x={n.x} y={n.y + 10}>{n.id === "halt" && haltReason ? haltReason : n.sub}</text>}
            </g>
          );
        })}
      </svg>
      <div className="pipe-legend" aria-hidden>
        <span className="l1">recorded</span><span className="l2">halted</span><span className="l3">withheld</span><span className="l4">read</span>
      </div>
    </div>
  );
}

/** Turns the ledger's current state into node states. Nothing here is cosmetic. */
export function flowFromLedger(input: {
  chainOk: boolean;
  submissions: number;
  reads: number;
  tampered: number;
  revoked: number;
}): { states: Partial<Record<FlowId, FlowState>>; outcome: LedgerFlowProps["outcome"] } {
  const { chainOk, submissions, reads, tampered, revoked } = input;
  const states: Partial<Record<FlowId, FlowState>> = {};
  const submitted = submissions > 0;

  for (const id of ["party", "encrypt", "store", "record", "grant"] as FlowId[]) states[id] = submitted ? "done" : "idle";

  if (!submitted) return { states, outcome: null };

  states.verify = chainOk ? "done" : "stopped";
  if (!chainOk) {
    // A log that does not verify stops everything downstream of it.
    for (const id of ["hash", "gate", "decrypt", "access", "withheld"] as FlowId[]) states[id] = "skipped";
    states.halt = "stopped";
    return { states, outcome: "halt" };
  }

  states.hash = tampered > 0 ? "stopped" : "done";
  states.gate = "done";
  states.halt = tampered > 0 ? "stopped" : "skipped";
  states.withheld = revoked > 0 ? "held" : "skipped";
  states.decrypt = reads > 0 ? "done" : "idle";
  states.access = reads > 0 ? "read" : "idle";

  const outcome = tampered > 0 ? "halt" : revoked > 0 && reads === 0 ? "withheld" : "open";
  return { states, outcome };
}
