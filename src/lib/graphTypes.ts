/** Contract between the graph engine (src/lib/graph.ts) and the Graph view. */
import type { IsoDate, Project, TaskNode } from "./types";

/** `next` can start now; `later` waits on at least one open task. */
export type NodeState = "done" | "next" | "later" | "cancelled";

export interface GraphOptions {
  showDone: boolean;
  showCancelled: boolean;
  /** Lines of the parents whose subtasks are shown. */
  expanded: ReadonlySet<number>;
  today: IsoDate;
}

export interface GraphNode {
  /** The task's line, as text. */
  id: string;
  task: TaskNode;
  state: NodeState;
  /** Shown with a half-filled marker. */
  inProgress: boolean;
  /** Open and past its due date. */
  overdue: boolean;
  /** The expanded parent whose box holds this node. */
  box: string | null;
  /** Has subtasks that would show when expanded. */
  expandable: boolean;
  expanded: boolean;
}

export interface GraphEdge {
  id: string;
  /** The blocker. */
  from: string;
  /** The task that waits. */
  to: string;
  /** The blocker is still open. */
  active: boolean;
}

export interface TaskGraph {
  /** Boxes come before the nodes in them. */
  nodes: GraphNode[];
  edges: GraphEdge[];
  /** Every task of the project at every level, hidden or not. For the legend. */
  counts: Record<NodeState, number>;
}

export interface Size {
  width: number;
  height: number;
}
/** Centre and size. For an expanded parent, the box around its subtasks. */
export interface Placed extends Size {
  x: number;
  y: number;
}

export type Direction = "LR" | "TB";

/** Signatures of src/lib/graph.ts. */
export interface GraphEngine {
  buildGraph(project: Project, options: GraphOptions): TaskGraph;
  /**
   * Blockers before the tasks that wait on them, boxes laid out from the inside out.
   * `sizeOf` gives a plain node's size, or for an expanded one the room its title needs (as a minimum width and header height).
   */
  layoutGraph(graph: TaskGraph, sizeOf: (node: GraphNode) => Size, direction: Direction): Map<string, Placed>;
}
