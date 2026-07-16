/**
 * Connection rules — Phase 1 (local, pairwise) of the flow connection-safety system.
 *
 * This module is the single declarative source of truth for which handles may
 * connect to which. It is intentionally framework-light (plain data + pure
 * functions) so it can be unit-tested and, later, shared with a whole-graph
 * validator (Phase 2) and mirrored on the backend (Phase 3).
 *
 * Model:
 *   - Every handle has a `PortType`. A connection is legal only when the source
 *     port type matches the target port type ("control only talks to control,
 *     data only talks to matching data").
 *   - `control` = the message pipeline / execution order (left `in` / right `out`).
 *   - `model` / `tool` = data-binding ports wired into an AI hub (bottom ports).
 *
 * Phase 1 enforces, live in the canvas:
 *   - port-type compatibility (rules out cross-wiring, e.g. a tool into a filter)
 *   - output-only / input-only nodes (can't feed a trigger, model, or tool)
 *   - per-input cardinality caps (e.g. an AI hub takes one model; a join input
 *     takes one branch)
 *   - self-connections and control-flow cycles
 *
 * Whole-graph concerns (unbalanced fork/join, scope nesting caps, dead nodes,
 * multi-trigger union, action-before-classify warnings) are Phase 2 and live in
 * a separate `validateFlow` pass.
 */
import { NODE_KIND_BY_TYPE } from "./palette";

export type PortType = "control" | "model" | "tool";

interface PortDef {
  /** Matches the React Flow handle id (null = the node's default/unnamed handle). */
  match: (handleId: string | null) => boolean;
  portType: PortType;
  /** Max edges allowed into this target port. Omitted = unlimited. */
  maxEdges?: number;
}

interface NodePorts {
  sources: PortDef[];
  targets: PortDef[];
}

/** Minimal structural shapes so this module doesn't depend on React Flow types. */
export interface RuleNode {
  id: string;
  type?: string;
}
export interface RuleEdge {
  source: string;
  target: string;
  sourceHandle?: string | null;
  targetHandle?: string | null;
}
export interface RuleConnection {
  source: string | null;
  target: string | null;
  sourceHandle?: string | null;
  targetHandle?: string | null;
}

const isNull = (h: string | null) => h == null;
const eq = (id: string) => (h: string | null) => h === id;
const prefix = (p: string) => (h: string | null) => typeof h === "string" && h.startsWith(p);

const control = (
  match: (h: string | null) => boolean,
  maxEdges?: number
): PortDef => ({ match, portType: "control", maxEdges });

/** A plain pipeline node: one control input, one control output. */
const PIPELINE: NodePorts = {
  sources: [control(isNull)],
  targets: [control(isNull)],
};

/**
 * Port registry. Adding a node = declaring its ports here; no changes are needed
 * in the canvas or the rule engine. Dynamic handles (parallel branches, join
 * inputs) are matched by prefix.
 */
const NODE_PORTS: Record<string, NodePorts> = {
  // Triggers are roots: output only, never a connection target.
  trigger: { sources: [control(isNull)], targets: [] },
  schedule: { sources: [control(isNull)], targets: [] },

  filter: PIPELINE,
  classify: PIPELINE,
  summarize: PIPELINE,
  file: PIPELINE,
  reply: PIPELINE,
  chat_bot: PIPELINE,

  // embed_rag continues the pipeline via its "rag" source handle.
  embed_rag: { sources: [control(eq("rag"))], targets: [control(isNull)] },

  parallel: { sources: [control(prefix("branch-"))], targets: [control(eq("in"))] },
  // Each join input accepts exactly one branch.
  join: { sources: [control(eq("out"))], targets: [control(prefix("in-"), 1)] },
  loop: {
    sources: [control((h) => h === "body" || h === "done")],
    targets: [control(eq("in"))],
  },

  ai: {
    sources: [control(eq("out"))],
    targets: [
      control(eq("in")),
      { match: eq("model"), portType: "model", maxEdges: 1 },
      { match: eq("tools"), portType: "tool" },
    ],
  },

  // Resource nodes: output only.
  llm_model: { sources: [{ match: eq("model"), portType: "model" }], targets: [] },
  tool_mailbox_search: { sources: [{ match: eq("tools"), portType: "tool" }], targets: [] },
  tool_get_message: { sources: [{ match: eq("tools"), portType: "tool" }], targets: [] },
  tool_list_folders: { sources: [{ match: eq("tools"), portType: "tool" }], targets: [] },
};

export function portsForType(type: string | undefined): NodePorts {
  if (type && NODE_PORTS[type]) return NODE_PORTS[type];
  return PIPELINE;
}

/** Port type of a source handle, or null if the handle isn't a valid output. */
export function sourcePortType(type: string | undefined, handleId: string | null): PortType | null {
  return portsForType(type).sources.find((p) => p.match(handleId))?.portType ?? null;
}

/** Target port spec for a handle, or null if the handle isn't a valid input. */
export function targetPortSpec(
  type: string | undefined,
  handleId: string | null
): { portType: PortType; maxEdges?: number } | null {
  const port = portsForType(type).targets.find((p) => p.match(handleId));
  return port ? { portType: port.portType, maxEdges: port.maxEdges } : null;
}

/**
 * Does this node type expose at least one port of `portType` on the given side?
 * Used to highlight compatible drop targets while dragging a connection.
 */
export function nodeHasPortOfType(
  type: string | undefined,
  portType: PortType,
  side: "source" | "target"
): boolean {
  const ports = side === "source" ? portsForType(type).sources : portsForType(type).targets;
  return ports.some((p) => p.portType === portType);
}

function labelFor(type: string | undefined): string {
  return (type && NODE_KIND_BY_TYPE[type]?.label) || type || "This node";
}

function isControlEdge(edge: RuleEdge, nodes: RuleNode[]): boolean {
  const tgt = nodes.find((n) => n.id === edge.target);
  const port = portsForType(tgt?.type).targets.find((p) => p.match(edge.targetHandle ?? null));
  return port?.portType === "control";
}

/** Would adding source -> target create a cycle among control-flow edges? */
function createsControlCycle(
  source: string,
  target: string,
  edges: RuleEdge[],
  nodes: RuleNode[]
): boolean {
  const adj = new Map<string, string[]>();
  for (const e of edges) {
    if (!isControlEdge(e, nodes)) continue;
    const list = adj.get(e.source) ?? [];
    list.push(e.target);
    adj.set(e.source, list);
  }
  // A cycle forms iff `target` can already reach `source`.
  const stack = [target];
  const seen = new Set<string>();
  while (stack.length) {
    const node = stack.pop() as string;
    if (node === source) return true;
    if (seen.has(node)) continue;
    seen.add(node);
    for (const next of adj.get(node) ?? []) stack.push(next);
  }
  return false;
}

/**
 * Returns a human-readable reason the connection is invalid, or null if it's OK.
 * Kept separate from `canConnect` so the reason can drive UI feedback later.
 */
export function connectionProblem(
  c: RuleConnection,
  nodes: RuleNode[],
  edges: RuleEdge[]
): string | null {
  if (!c.source || !c.target) return "Incomplete connection.";
  if (c.source === c.target) return "A node can't connect to itself.";

  const srcNode = nodes.find((n) => n.id === c.source);
  const tgtNode = nodes.find((n) => n.id === c.target);
  if (!srcNode || !tgtNode) return "Unknown node.";

  const srcPort = portsForType(srcNode.type).sources.find((p) => p.match(c.sourceHandle ?? null));
  if (!srcPort) return `${labelFor(srcNode.type)} can't start a connection from here.`;

  const tgtPort = portsForType(tgtNode.type).targets.find((p) => p.match(c.targetHandle ?? null));
  if (!tgtPort) return `${labelFor(tgtNode.type)} doesn't accept an incoming connection here.`;

  if (srcPort.portType !== tgtPort.portType) {
    return `A ${srcPort.portType} output can't connect to a ${tgtPort.portType} input.`;
  }

  if (tgtPort.maxEdges != null) {
    const used = edges.filter(
      (e) => e.target === c.target && (e.targetHandle ?? null) === (c.targetHandle ?? null)
    ).length;
    if (used >= tgtPort.maxEdges) {
      return `This input already has its maximum of ${tgtPort.maxEdges} connection${
        tgtPort.maxEdges > 1 ? "s" : ""
      }.`;
    }
  }

  if (
    srcPort.portType === "control" &&
    tgtPort.portType === "control" &&
    createsControlCycle(c.source, c.target, edges, nodes)
  ) {
    return "That connection would create a loop in the flow.";
  }

  return null;
}

export function canConnect(c: RuleConnection, nodes: RuleNode[], edges: RuleEdge[]): boolean {
  return connectionProblem(c, nodes, edges) === null;
}
