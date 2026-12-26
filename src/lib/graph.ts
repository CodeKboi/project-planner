import { Graph, layout } from "@dagrejs/dagre";
import type { Direction, GraphEdge, GraphEngine, GraphNode, GraphOptions, NodeState, Placed, Size } from "./graphTypes";
import { isBlocked, subtree } from "./tree";
import type { Project, TaskNode } from "./types";

/** Between nodes side by side in one rank, between ranks, and around a box's contents. */
const NODE_GAP = 20;
const RANK_GAP = 56;
const BOX_PADDING = 16;
/** Width to height the block of tasks without arrows aims for. */
const GRID_RATIO = 1.8;

const idOf = (node: TaskNode) => String(node.task.line);

function isOpen({ task }: TaskNode): boolean {
  return task.parsed.status === "todo" || task.parsed.status === "in-progress";
}

function stateOf(node: TaskNode): NodeState {
  const { status } = node.task.parsed;
  if (status === "done" || status === "cancelled") return status;
  return isBlocked(node) ? "later" : "next";
}

/* ---------- contents ---------- */

/** Tasks the filters let through. A finished parent stays while anything below it shows. */
function findShown(project: Project, { showDone, showCancelled }: GraphOptions): Set<TaskNode> {
  const shown = new Set<TaskNode>();
  for (const node of project.tree.roots.flatMap(subtree).reverse()) {
    const { status } = node.task.parsed;
    const passes = status === "done" ? showDone : status === "cancelled" ? showCancelled : true;
    if (passes || node.children.some((child) => shown.has(child))) shown.add(node);
  }
  return shown;
}

export const buildGraph: GraphEngine["buildGraph"] = (project, options) => {
  const counts: Record<NodeState, number> = { done: 0, next: 0, later: 0, cancelled: 0 };
  const states = new Map<TaskNode, NodeState>();
  for (const node of project.tree.byLine.values()) {
    const state = stateOf(node);
    states.set(node, state);
    counts[state]++;
  }

  const shown = findShown(project, options);
  const nodes: GraphNode[] = [];
  /** The node that stands for each shown task: itself, or the collapsed parent it is in. */
  const standIn = new Map<TaskNode, TaskNode>();

  const visit = (task: TaskNode, box: string | null) => {
    const children = task.children.filter((child) => shown.has(child));
    const expandable = children.length > 0;
    const expanded = expandable && options.expanded.has(task.task.line);
    const { status, fields } = task.task.parsed;
    nodes.push({
      id: idOf(task),
      task,
      state: states.get(task) ?? "next",
      inProgress: status === "in-progress",
      overdue: isOpen(task) && fields.due !== undefined && fields.due < options.today,
      box,
      expandable,
      expanded,
    });
    standIn.set(task, task);
    if (expanded) {
      for (const child of children) visit(child, idOf(task));
    } else {
      for (const inner of subtree(task)) if (shown.has(inner)) standIn.set(inner, task);
    }
  };
  for (const root of project.tree.roots) if (shown.has(root)) visit(root, null);

  const edges = new Map<string, GraphEdge>();
  for (const [waiting, to] of standIn) {
    for (const blocker of waiting.blockers) {
      const from = standIn.get(blocker);
      // An arrow between a box and something in it can't be drawn, and only a circle has one.
      if (!from || isWithin(from, to) || isWithin(to, from)) continue;
      const id = `${idOf(from)}>${idOf(to)}`;
      const active = subtree(blocker).some(isOpen);
      const known = edges.get(id);
      if (known) known.active ||= active;
      else edges.set(id, { id, from: idOf(from), to: idOf(to), active });
    }
  }
  return { nodes, edges: [...edges.values()], counts };
};

function isWithin(node: TaskNode, ancestor: TaskNode): boolean {
  for (let next: TaskNode | null = node; next; next = next.parent) if (next === ancestor) return true;
  return false;
}

/* ---------- layout ---------- */

type Link = [from: string, to: string];
/** Positions of one level's nodes, from the level's own top left corner. */
interface Block extends Size {
  placed: Map<string, Placed>;
}

/** Dagre can't route edges to compound nodes, so each box is laid out by itself and then counts as one node. */
export const layoutGraph: GraphEngine["layoutGraph"] = ({ nodes, edges }, sizeOf, direction) => {
  const boxOf = new Map(nodes.map((node) => [node.id, node.box]));
  const members = new Map<string | null, GraphNode[]>();
  for (const node of nodes) push(members, node.box, node);

  const links = new Map<string | null, Link[]>();
  for (const { from, to } of edges) {
    const link = meet(from, to, boxOf);
    if (link) push(links, boxOf.get(link[0]) ?? null, link);
  }

  const blocks = new Map<string | null, Block>();
  const headers = new Map<string, number>();
  const sizes = new Map<string, Size>();
  // Boxes come before their contents, so backwards every box finds its contents done.
  for (const node of [...nodes].reverse()) {
    const own = sizeOf(node);
    if (!node.expanded) {
      sizes.set(node.id, own);
      continue;
    }
    const block = arrange(members.get(node.id) ?? [], links.get(node.id) ?? [], sizes, direction);
    blocks.set(node.id, block);
    headers.set(node.id, own.height);
    sizes.set(node.id, {
      width: Math.max(own.width, block.width + 2 * BOX_PADDING),
      height: own.height + block.height + BOX_PADDING,
    });
  }
  blocks.set(null, arrange(members.get(null) ?? [], links.get(null) ?? [], sizes, direction));

  const result = new Map<string, Placed>();
  for (const { id, box } of nodes) {
    const inner = blocks.get(box)?.placed.get(id);
    if (!inner) continue;
    const outer = box === null ? undefined : result.get(box);
    if (!outer || box === null) {
      result.set(id, inner);
      continue;
    }
    const left = outer.x - (blocks.get(box)?.width ?? 0) / 2;
    const top = outer.y - outer.height / 2 + (headers.get(box) ?? 0);
    result.set(id, { ...inner, x: left + inner.x, y: top + inner.y });
  }
  return result;
};

function push<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

/** The two nodes on the same level that hold the ends of an edge. */
function meet(from: string, to: string, boxOf: Map<string, string | null>): Link | null {
  const holders = new Map<string | null, string>();
  for (let id: string | null = from; id !== null; id = boxOf.get(id) ?? null) holders.set(boxOf.get(id) ?? null, id);
  for (let id: string | null = to; id !== null; id = boxOf.get(id) ?? null) {
    const other = holders.get(boxOf.get(id) ?? null);
    if (other !== undefined) return other === id ? null : [other, id];
  }
  return null;
}

/** Linked nodes in ranks, the rest in rows below them, in note order. */
function arrange(nodes: GraphNode[], links: Link[], sizes: Map<string, Size>, direction: Direction): Block {
  const linked = new Set(links.flat());
  const sizeOf = (id: string) => sizes.get(id) ?? { width: 0, height: 0 };
  const ids = nodes.map((node) => node.id);
  const ranks = rank(ids.filter((id) => linked.has(id)), links, sizeOf, direction);
  const rows = grid(ids.filter((id) => !linked.has(id)), sizeOf, ranks.width);
  if (!rows.placed.size) return ranks;
  if (!ranks.placed.size) return rows;

  const top = ranks.height + RANK_GAP;
  for (const [id, place] of rows.placed) ranks.placed.set(id, { ...place, y: top + place.y });
  return { placed: ranks.placed, width: Math.max(ranks.width, rows.width), height: top + rows.height };
}

function rank(ids: string[], links: Link[], sizeOf: (id: string) => Size, direction: Direction): Block {
  const placed = new Map<string, Placed>();
  if (!ids.length) return { placed, width: 0, height: 0 };
  const graph = new Graph();
  graph.setGraph({ rankdir: direction, nodesep: NODE_GAP, ranksep: RANK_GAP, edgesep: 10 });
  graph.setDefaultEdgeLabel(() => ({}));
  for (const id of ids) graph.setNode(id, { ...sizeOf(id) });
  for (const [from, to] of links) graph.setEdge(from, to);
  layout(graph);

  for (const id of ids) {
    const { x = 0, y = 0 } = graph.node(id) as Partial<Placed>;
    placed.set(id, { x, y, ...sizeOf(id) });
  }
  // Measured from the nodes: dagre also counts bends of edges, which are drawn differently here.
  const all = [...placed.values()];
  const left = Math.min(...all.map(({ x, width }) => x - width / 2));
  const top = Math.min(...all.map(({ y, height }) => y - height / 2));
  for (const place of all) {
    place.x -= left;
    place.y -= top;
  }
  return {
    placed,
    width: Math.max(...all.map(({ x, width }) => x + width / 2)),
    height: Math.max(...all.map(({ y, height }) => y + height / 2)),
  };
}

/** Rows filled from the left, as wide as the part above or, on their own, a pleasant shape. */
function grid(ids: string[], sizeOf: (id: string) => Size, minWidth: number): Block {
  const placed = new Map<string, Placed>();
  let area = 0;
  let widest = 0;
  for (const id of ids) {
    const { width, height } = sizeOf(id);
    area += (width + NODE_GAP) * (height + NODE_GAP);
    widest = Math.max(widest, width);
  }
  const limit = Math.max(minWidth, widest, Math.sqrt(area * GRID_RATIO));

  let x = 0;
  let y = 0;
  let rowHeight = 0;
  let right = 0;
  for (const id of ids) {
    const { width, height } = sizeOf(id);
    if (x > 0 && x + width > limit) {
      x = 0;
      y += rowHeight + NODE_GAP;
      rowHeight = 0;
    }
    placed.set(id, { x: x + width / 2, y: y + height / 2, width, height });
    x += width + NODE_GAP;
    right = Math.max(right, x - NODE_GAP);
    rowHeight = Math.max(rowHeight, height);
  }
  return { placed, width: right, height: y + rowHeight };
}
