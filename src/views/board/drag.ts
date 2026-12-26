import type { AriaStrings } from "svelte-dnd-action";
import type { BoardCell, Card } from "../../lib/boardTypes";
import { t } from "../../lib/i18n";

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

/** What is announced while a card is dragged by keyboard. */
export const ANNOUNCEMENTS: AriaStrings = {
  dragStarted: ({ itemLabel: card, zoneLabel: column, canMoveBetweenZones }) =>
    canMoveBetweenZones
      ? t("Started dragging item {card}. Use the arrow keys to move it within its list {column}, or tab to another list in order to move the item into it", { card, column })
      : t("Started dragging item {card}. Use the arrow keys to move it within its list {column}", { card, column }),
  movedToPosition: ({ itemLabel: card, zoneLabel: column, position }) =>
    t("Moved item {card} to position {position} in the list {column}", { card, position, column }),
  movedToZoneEnd: ({ itemLabel: card, zoneLabel: column }) => t("Moved item {card} to the end of the list {column}", { card, column }),
  movedToZoneStart: ({ itemLabel: card, zoneLabel: column }) => t("Moved item {card} to the beginning of the list {column}", { card, column }),
  dropped: ({ itemLabel: card }) => t("Stopped dragging item {card}", { card }),
  zoneActiveInstruction: t("Tab to one of the items and press the space bar to start dragging it"),
  zoneDragDisabledInstruction: t("This is a disabled drag and drop list"),
};

/** The neighbour a card was put next to, or null if it is where it was. */
export function neighbour(before: Item[], after: Item[], id: string): { beside: Item; position: "before" | "after" } | null {
  const index = after.findIndex((item) => item.id === id);
  if (index < 0 || index === before.findIndex((item) => item.id === id)) return null;
  const [previous, next] = [after[index - 1], after[index + 1]];
  if (previous) return { beside: previous, position: "after" };
  return next ? { beside: next, position: "before" } : null;
}
