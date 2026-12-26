import type { Direction, Placed } from "../../lib/graphTypes";

interface Point {
  x: number;
  y: number;
}
interface Rect {
  left: number;
  right: number;
  top: number;
  bottom: number;
}
/** Room between an arrow and the nodes it passes. */
const MARGIN = 7;
/** How far an arrow runs straight before it turns. */
const STUB = 12;

/** Every direction is worked out as left to right. */
const turn = ({ x, y }: Point): Point => ({ x: y, y: x });
const turnPlace = (place: Placed): Placed => ({ x: place.y, y: place.x, width: place.height, height: place.width });

/**
 * The points an arrow bends at so that it passes between the nodes instead of behind them.
 * It leaves `from` on the side facing the next rank and arrives at the opposite side of `to`.
 */
export function route(from: Placed, to: Placed, obstacles: readonly Placed[], direction: Direction): Point[] {
  if (direction === "TB") return route(turnPlace(from), turnPlace(to), obstacles.map(turnPlace), "LR").map(turn);
  const start = { x: from.x + from.width / 2 + STUB, y: from.y };
  const end = { x: to.x - to.width / 2 - STUB, y: to.y };
  if (end.x <= start.x) return [start, end];
  const rects = obstacles.map(({ x, y, width, height }) => ({
    left: x - width / 2 - MARGIN,
    right: x + width / 2 + MARGIN,
    top: y - height / 2 - MARGIN,
    bottom: y + height / 2 + MARGIN,
  }));

  const points = [start];
  let at = start;
  for (let turns = 0; turns < 20; turns++) {
    const hit = rects.filter((rect) => rect.right > at.x + 0.5 && crosses(at, end, rect)).sort((a, b) => a.left - b.left)[0];
    if (!hit) break;
    const near = Math.max(at.x, hit.left);
    const far = Math.min(end.x, hit.right);
    if (far <= at.x) break;
    const wanted = at.y + ((end.y - at.y) * ((near + far) / 2 - at.x)) / (end.x - at.x);
    const y = freeRow(wanted, rects.filter((rect) => rect.left < far && rect.right > near));
    if (near > at.x) points.push({ x: near, y });
    else at.y = y;
    points.push((at = { x: far, y }));
  }
  if (end.x > at.x) points.push(end);
  else at.y = end.y;
  return points;
}

/** Whether the line between two points, from left to right, passes through a rectangle. */
function crosses(a: Point, b: Point, rect: Rect): boolean {
  const left = Math.max(a.x, rect.left);
  const right = Math.min(b.x, rect.right);
  if (left >= right) return false;
  const y = (x: number) => a.y + ((b.y - a.y) * (x - a.x)) / (b.x - a.x);
  const [one, two] = [y(left), y(right)];
  return Math.max(one, two) > rect.top + 0.5 && Math.min(one, two) < rect.bottom - 0.5;
}

/** The height nearest to `wanted` that is clear of all `rects`. */
function freeRow(wanted: number, rects: Rect[]): number {
  const free = (y: number) => rects.every((rect) => y <= rect.top || y >= rect.bottom);
  const options = [wanted, ...rects.flatMap(({ top, bottom }) => [top, bottom])].filter(free);
  return options.sort((a, b) => Math.abs(a - wanted) - Math.abs(b - wanted))[0] ?? wanted;
}

/** Points as Cytoscape wants them: how far along the line between the ends, and how far beside it. */
export function toSegments(points: readonly Point[], from: Placed, to: Placed, direction: Direction): { weights: number[]; distances: number[] } {
  const [across, down] = direction === "LR" ? [0.5, 0] : [0, 0.5];
  const a = { x: from.x + across * from.width, y: from.y + down * from.height };
  const b = { x: to.x - across * to.width, y: to.y - down * to.height };
  const length = Math.hypot(b.x - a.x, b.y - a.y) || 1;
  const [nx, ny] = [(b.x - a.x) / length, (b.y - a.y) / length];
  return {
    weights: points.map(({ x, y }) => ((x - a.x) * nx + (y - a.y) * ny) / length),
    distances: points.map(({ x, y }) => (y - a.y) * nx - (x - a.x) * ny),
  };
}
