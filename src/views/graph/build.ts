import { buildGraph } from "../../lib/graph";
import type { GraphOptions, TaskGraph } from "../../lib/graphTypes";
import type { Project, TaskNode } from "../../lib/types";
import type { TaskIds } from "../board/identity";

export const tasksByUid = (project: Project, ids: TaskIds): Map<string, TaskNode> =>
  new Map([...project.tree.byLine.values()].map((node) => [ids.of(project, node), node]));

/** The graph with uids for IDs, so that nodes keep theirs when lines are added above them. */
export function buildByUid(
  project: Project,
  byUid: ReadonlyMap<string, TaskNode>,
  expanded: Iterable<string>,
  { showDone, showCancelled, today }: Omit<GraphOptions, "expanded">,
): TaskGraph {
  const lines = new Set([...expanded].flatMap((id) => byUid.get(id)?.task.line ?? []));
  const { nodes, edges, counts } = buildGraph(project, { showDone, showCancelled, expanded: lines, today });
  const names = new Map([...byUid].map(([id, node]) => [String(node.task.line), id]));
  const name = (line: string) => names.get(line) ?? line;
  return {
    nodes: nodes.map((node) => ({ ...node, id: name(node.id), box: node.box === null ? null : name(node.box) })),
    edges: edges.map((edge) => {
      const [from, to] = [name(edge.from), name(edge.to)];
      return { ...edge, id: `${from}>${to}`, from, to };
    }),
    counts,
  };
}

/** The project ID in a code block: its first line with text. */
export const readId = (source: string): string => source.trim().split("\n", 1)[0]?.trim() ?? "";
