import type { BoardCell, Card } from "../../lib/boardTypes";

/** A cell, by the keys of its column and lane. */
export interface Place {
  column: string;
  lane: string | null;
}
export const placeKey = ({ column, lane }: Place): string => `${lane ?? ""}\n${column}`;

/** What svelte-dnd-action moves around. `isDndShadowItem` marks the gap where the card would land. */
export interface Item {
  id: string;
  uid: string;
  card: Card;
  isDndShadowItem?: boolean;
}

/** What cells report while a card is dragged. */
export interface DragEvents {
  start(item: Item, from: Place, cell: BoardCell, items: Item[], keyboard: boolean): void;
  /** `items` is the cell with the card in its new place. */
  drop(to: Place, items: Item[]): void;
}

/** The neighbour a card was put next to, or null if it is where it was. */
export function neighbour(before: Item[], after: Item[], id: string): { beside: Item; position: "before" | "after" } | null {
  const index = after.findIndex((item) => item.id === id);
  if (index < 0 || index === before.findIndex((item) => item.id === id)) return null;
  const [previous, next] = [after[index - 1], after[index + 1]];
  if (previous) return { beside: previous, position: "after" };
  return next ? { beside: next, position: "before" } : null;
}
