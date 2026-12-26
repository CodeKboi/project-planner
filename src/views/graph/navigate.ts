import type { Direction, GraphEdge, Placed } from "../../lib/graphTypes";

const MOVES = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
} as const;
export type Arrow = keyof typeof MOVES;
export const isArrow = (key: string): key is Arrow => key in MOVES;

/**
 * The node an arrow key goes to: along the dependencies in the direction they run,
 * and otherwise to the nearest node on that side.
 */
export function step(
  from: string,
  key: Arrow,
  edges: readonly GraphEdge[],
  places: ReadonlyMap<string, Placed>,
  direction: Direction,
): string | null {
  const here = places.get(from);
  if (!here) return null;
  const [dx, dy] = MOVES[key];
  const along = direction === "LR" ? dx : dy;
  const nearest = (ids: string[], cost: (x: number, y: number) => number): string | null => {
    const costs = ids.flatMap((id) => {
      const place = places.get(id);
      return place ? [{ id, cost: cost(Math.abs(place.x - here.x), Math.abs(place.y - here.y)) }] : [];
    });
    return costs.sort((a, b) => a.cost - b.cost)[0]?.id ?? null;
  };
  if (along) {
    const linked = edges.flatMap((edge) => {
      const [start, end] = along > 0 ? [edge.from, edge.to] : [edge.to, edge.from];
      return start === from ? [end] : [];
    });
    const next = nearest(linked, Math.hypot);
    if (next !== null) return next;
  }
  const side = [...places].flatMap(([id, { x, y }]) => ((x - here.x) * dx + (y - here.y) * dy > 1 ? [id] : []));
  // What is off to the side counts as further away.
  return nearest(side, (x, y) => (dx ? x + 3 * y : y + 3 * x));
}
