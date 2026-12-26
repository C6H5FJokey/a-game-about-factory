import { Field, Kind, STEP, Terrain, at, cell, isTransport, plainBelt, regionUnlocked, unlocked, xy, type PreviewCell } from './model';
import { machineMasks, occupiedKind } from './machine-layout';

export function flowTo(from: number, to: number): number {
  const [ax, ay] = xy(from), [bx, by] = xy(to);
  if (bx === ax + 1 && by === ay) return 0;
  if (bx === ax && by === ay + 1) return 1;
  if (bx === ax - 1 && by === ay) return 2;
  if (bx === ax && by === ay - 1) return 3;
  return -1;
}

export function dragTiles(from: number, to: number): number[] {
  if (from < 0 || to < 0 || from === to) return [];
  let [x, y] = xy(from);
  const [tx, ty] = xy(to);
  const out: number[] = [];
  let guard = 256;
  while ((x !== tx || y !== ty) && guard-- > 0) {
    const dx = tx - x, dy = ty - y;
    if (Math.abs(dx) >= Math.abs(dy)) x += Math.sign(dx);
    else y += Math.sign(dy);
    const t = at(x, y);
    if (t >= 0) out.push(t);
  }
  return out;
}

function canBuildBeltOn(data: Int32Array, tile: number): boolean {
  if (tile < 0 || !regionUnlocked(data, tile)) return false;
  const terr = cell(data, tile, Field.Terrain);
  if (terr !== Terrain.Flat && terr !== Terrain.Bridgehead) return false;
  const occ = occupiedKind(data, tile);
  return occ === 0 || isTransport(occ);
}

function canAcceptBelt(data: Int32Array, tile: number, flow: number): boolean {
  if (tile < 0) return false;
  return Boolean(machineMasks(data, tile) & (1 << flow));
}

export function beltTerminal(data: Int32Array, anchors: number[]): number {
  if (anchors.length < 2) return -1;
  const last = anchors[anchors.length - 1];
  const prev = anchors[anchors.length - 2];
  const flow = flowTo(prev, last);
  if (flow < 0) return -1;
  return canAcceptBelt(data, last, flow) ? last : -1;
}

export function findBeltPath(
  data: Int32Array,
  prefix: number[],
  goal: number,
  forcedDir?: number,
): number[] | undefined {
  if (!prefix.length || goal < 0) return undefined;
  const start = prefix[prefix.length - 1];
  if (start === goal) return [];
  const canCross = unlocked(data, Kind.Crossing);
  const goalIsDevice = occupiedKind(data, goal) > 0 && !isTransport(occupiedKind(data, goal));
  if (!goalIsDevice && !canBuildBeltOn(data, goal)) return undefined;

  const [gx, gy] = xy(goal);
  const used = new Set(prefix.slice(0, -1));
  const best = new Map<number, number>();
  const parent = new Map<number, number>();
  const open: { state: number; g: number; f: number }[] = [];

  const startDir = forcedDir ?? (prefix.length >= 2 ? flowTo(prefix[prefix.length - 2], start) : 4);
  const initState = start * 5 + (startDir >= 0 ? startDir : 4);
  best.set(initState, 0);
  open.push({ state: initState, g: 0, f: Math.abs(start % 128 - gx) + Math.abs(Math.floor(start / 128) - gy) });

  let visited = 0;
  let reached = -1;

  while (open.length && visited < 4000) {
    let bestIdx = 0;
    for (let i = 1; i < open.length; i++) if (open[i].f < open[bestIdx].f) bestIdx = i;
    const cur = open.splice(bestIdx, 1)[0];
    if (cur.g > (best.get(cur.state) ?? Infinity)) continue;
    const tile = Math.floor(cur.state / 5);
    const inDir = cur.state % 5;
    if (tile === goal) { reached = cur.state; break; }
    visited++;
    const [x, y] = xy(tile);

    for (let dir = 0; dir < 4; dir++) {
      if (inDir < 4 && dir === (inDir + 2) % 4) continue;
      if (tile === start && forcedDir !== undefined && dir !== forcedDir) continue;
      const [dx, dy] = STEP[dir];
      const next = at(x + dx, y + dy);
      if (next < 0) continue;
      if (next === goal && goalIsDevice) {
        if (!canAcceptBelt(data, next, dir)) continue;
      } else {
        if (!canBuildBeltOn(data, next)) continue;
        const occ = occupiedKind(data, next);
        if (occ > 0 && isTransport(occ)) {
          const od = cell(data, next, Field.Direction);
          if (plainBelt(occ) && (od % 2 !== dir % 2)) {
            if (!canCross) continue;
          } else if (occ !== Kind.Belt && occ !== Kind.FastBelt && occ !== Kind.ExpressBelt && occ !== Kind.UltraBelt) {
            continue;
          }
        }
        if (used.has(next) && !canCross) continue;
      }
      const turnPenalty = inDir < 4 && inDir !== dir ? 0.25 : 0;
      const crossPenalty = occupiedKind(data, next) > 0 && next !== goal ? 2.5 : 0;
      const ng = cur.g + 1 + turnPenalty + crossPenalty;
      const ns = next * 5 + dir;
      if (ng < (best.get(ns) ?? Infinity)) {
        best.set(ns, ng);
        parent.set(ns, cur.state);
        const [nx, ny] = xy(next);
        open.push({ state: ns, g: ng, f: ng + Math.abs(nx - gx) + Math.abs(ny - gy) });
      }
    }
  }

  if (reached < 0) return undefined;
  const path: number[] = [];
  let cur = reached;
  while (cur !== initState) {
    path.push(Math.floor(cur / 5));
    const prev = parent.get(cur);
    if (prev === undefined) return undefined;
    cur = prev;
  }
  path.reverse();
  return path;
}

export function projectBeltPath(
  data: Int32Array,
  anchors: number[],
  beltKind: number,
  defaultDir: number,
  forcedFacing: boolean,
): { cells: PreviewCell[]; terminal: number; conflict: boolean } {
  if (!anchors.length) return { cells: [], terminal: -1, conflict: false };
  const terminal = beltTerminal(data, anchors);
  const beltTiles = terminal >= 0 ? anchors.slice(0, -1) : anchors;
  const canCross = unlocked(data, Kind.Crossing);

  const byTile = new Map<number, { kind: number; dir: number; count: number; conflict: boolean }>();
  const order: number[] = [];

  for (let i = 0; i < beltTiles.length; i++) {
    const tile = beltTiles[i];
    const nextTile = i + 1 < anchors.length ? anchors[i + 1] : -1;
    const prevTile = i > 0 ? beltTiles[i - 1] : -1;
    let dir = defaultDir;
    if (nextTile >= 0) {
      const f = flowTo(tile, nextTile);
      if (f >= 0) dir = f;
    } else if (!forcedFacing && prevTile >= 0) {
      const f = flowTo(prevTile, tile);
      if (f >= 0) dir = f;
    }

    let conflict = !canBuildBeltOn(data, tile);
    let kind = beltKind;
    const existing = occupiedKind(data, tile);
    const prevEntry = byTile.get(tile);

    if (prevEntry) {
      if (canCross && (prevEntry.dir % 2 !== dir % 2) && prevEntry.count === 1) {
        prevEntry.kind = Kind.Crossing;
        prevEntry.count = 2;
      } else {
        prevEntry.conflict = true;
      }
      continue;
    }

    if (!conflict && existing > 0 && plainBelt(existing)) {
      const ed = cell(data, tile, Field.Direction);
      const inFlow = prevTile >= 0 ? flowTo(prevTile, tile) : dir;
      if (ed % 2 !== dir % 2 && inFlow === dir) {
        if (canCross) {
          kind = Kind.Crossing;
          dir = ed;
        } else {
          conflict = true;
        }
      }
    }

    byTile.set(tile, { kind, dir, count: 1, conflict });
    order.push(tile);
  }

  let anyConflict = false;
  const cells: PreviewCell[] = order.map(tile => {
    const entry = byTile.get(tile)!;
    if (entry.conflict) anyConflict = true;
    return { tile, kind: entry.kind, dir: entry.dir, conflict: entry.conflict };
  });

  return { cells, terminal, conflict: anyConflict };
}
