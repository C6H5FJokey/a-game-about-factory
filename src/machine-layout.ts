import { Field, Kind, STEP, Terrain, W, H, at, cell, isTransport, wirePortsOf, wireSpanOf, xy } from './model';
import { FootprintRecord, content } from './generated-content';
import { hasWireBetween, transportPorts, wireDegree } from './sim-data';
import { snapshotLayout } from './world-view';

type FootprintIndex = {
  owners: Map<number, number>;
  masks: Map<number, number>;
  ports: [tile: number, anchor: number, masks: number][];
};

const footprintCache = new WeakMap<Int32Array, FootprintIndex>();

export function machineSize(kind: number, dir = 0): [number, number] {
  const spec = content.machines[kind];
  if (!spec) return [1, 1];
  return dir % 2 === 0 ? [spec.width, spec.height] : [spec.height, spec.width];
}

export function* footprint(anchor: number, kind: number, dir = 0) {
  if (anchor < 0) return;
  const [x, y] = xy(anchor), [width, height] = machineSize(kind, dir);
  for (let dy = 0; dy < height; dy++) {
    for (let dx = 0; dx < width; dx++) {
      yield at(x + dx, y + dy);
    }
  }
}

export function* previewPorts(anchor: number, kind: number, dir = 0) {
  const spec = content.machines[kind];
  if (anchor < 0 || !spec?.ports) return;
  const [ax, ay] = xy(anchor);
  const w = spec.width, h = spec.height;
  for (const port of spec.ports) {
    let px = port.x, py = port.y;
    if (dir === 1) { px = h - 1 - port.y; py = port.x; }
    else if (dir === 2) { px = w - 1 - port.x; py = h - 1 - port.y; }
    else if (dir === 3) { px = port.y; py = w - 1 - port.x; }
    const tile = at(ax + px, ay + py);
    if (tile >= 0) yield { tile, side: (port.side + dir) % 4, role: port.role };
  }
}

export function rotatePart(dx: number, dy: number, kind: number, facing: number, turns: number): [number, number, number] {
  let x = dx, y = dy, dir = facing;
  for (let n = 0; n < (turns & 3); n++) {
    const [, height] = machineSize(kind, dir);
    [x, y] = [-y - (height - 1), x];
    dir = (dir + 1) & 3;
  }
  return [x, y, dir];
}

function footprintIndex(data: Int32Array): FootprintIndex {
  const key = snapshotLayout(data)?.footprints ?? data;
  let index = footprintCache.get(key);
  if (index) return index;
  const owners = new Map<number, number>();
  const masks = new Map<number, number>();
  const ports: [number, number, number][] = [];
  const raw = snapshotLayout(data)?.footprints;
  if (raw) {
    for (let i = 0; i < raw.length; i += FootprintRecord.words) {
      const tile = raw[i + FootprintRecord.tile];
      const anchor = raw[i + FootprintRecord.anchor];
      const mask = raw[i + FootprintRecord.masks];
      owners.set(tile, anchor);
      if (mask) {
        masks.set(tile, mask);
        ports.push([tile, anchor, mask]);
      }
    }
  }
  index = { owners, masks, ports };
  footprintCache.set(key, index);
  return index;
}

export function machineAnchor(data: Int32Array, tile: number): number {
  if (tile < 0) return -1;
  const owner = footprintIndex(data).owners.get(tile);
  if (owner !== undefined) return owner;
  return cell(data, tile, Field.Kind) ? tile : -1;
}

export function occupiedKind(data: Int32Array, tile: number): number {
  const anchor = machineAnchor(data, tile);
  return anchor < 0 ? 0 : cell(data, anchor, Field.Kind);
}

export function machineMasks(data: Int32Array, tile: number): number {
  return footprintIndex(data).masks.get(tile) ?? 0;
}

export function machinePortTiles(data: Int32Array) {
  return footprintIndex(data).ports;
}

export function footprintManhattan(
  a: number, kindA: number, dirA: number,
  b: number, kindB: number, dirB: number,
): number {
  const [ax0, ay0] = xy(a), [aw, ah] = machineSize(kindA, dirA);
  const ax1 = ax0 + aw - 1, ay1 = ay0 + ah - 1;
  const [bx0, by0] = xy(b), [bw, bh] = machineSize(kindB, dirB);
  const bx1 = bx0 + bw - 1, by1 = by0 + bh - 1;
  const dx = ax1 < bx0 ? bx0 - ax1 : bx1 < ax0 ? ax0 - bx1 : 0;
  const dy = ay1 < by0 ? by0 - ay1 : by1 < ay0 ? ay0 - by1 : 0;
  return dx + dy;
}

export function wireCrossesChasm(
  data: Int32Array,
  a: number, kindA: number, dirA: number,
  b: number, kindB: number, dirB: number,
): boolean {
  const [ax, ay] = xy(a), [aw, ah] = machineSize(kindA, dirA);
  const [bx, by] = xy(b), [bw, bh] = machineSize(kindB, dirB);
  const a0 = ax * 2 + aw, a1 = ay * 2 + ah;
  const b0 = bx * 2 + bw, b1 = by * 2 + bh;
  const steps = Math.max(Math.abs(b0 - a0), Math.abs(b1 - a1), 1);
  for (let s = 1; s < steps; s++) {
    const x2 = a0 + Math.trunc(((b0 - a0) * s) / steps);
    const y2 = a1 + Math.trunc(((b1 - a1) * s) / steps);
    const tx = Math.trunc(x2 / 2), ty = Math.trunc(y2 / 2);
    if (tx >= 0 && tx < W && ty >= 0 && ty < H && cell(data, ty * W + tx, Field.Terrain) === Terrain.Chasm) {
      return true;
    }
  }
  return false;
}

export type WireCheck = {
  status: 'connect' | 'disconnect' | 'invalid';
  reason?: string;
  dist: number;
  maxSpan: number;
};

export function evaluateWire(data: Int32Array, a: number, b: number): WireCheck {
  if (a < 0 || b < 0 || a === b) return { status: 'invalid', reason: '请选择另一座电力设施', dist: 0, maxSpan: 0 };
  const ka = cell(data, a, Field.Kind), kb = cell(data, b, Field.Kind);
  const da = cell(data, a, Field.Direction), db = cell(data, b, Field.Direction);
  const pa = wirePortsOf(ka), pb = wirePortsOf(kb);
  const maxSpan = Math.max(wireSpanOf(ka), wireSpanOf(kb));
  const dist = footprintManhattan(a, ka, da, b, kb, db);
  if (hasWireBetween(data, a, b)) {
    return { status: 'disconnect', reason: '点击断开此电线', dist, maxSpan };
  }
  if (pa === 0 || pb === 0) {
    return { status: 'invalid', reason: '该设施无需接入电网', dist, maxSpan };
  }
  if (dist > maxSpan) {
    return { status: 'invalid', reason: `超出曼哈顿距离 (${dist}/${maxSpan} 格)`, dist, maxSpan };
  }
  if (wireCrossesChasm(data, a, ka, da, b, kb, db)) {
    return { status: 'invalid', reason: '电线无法跨越极夜裂谷', dist, maxSpan };
  }
  const degA = wireDegree(data, a), degB = wireDegree(data, b);
  if (degA >= pa) {
    return { status: 'invalid', reason: `起点接线口已满 (${degA}/${pa})`, dist, maxSpan };
  }
  if (degB >= pb) {
    return { status: 'invalid', reason: `目标接线口已满 (${degB}/${pb})`, dist, maxSpan };
  }
  return { status: 'connect', dist, maxSpan };
}

export function transportLinks(data: Int32Array, tile: number, kind: number, dir: number): number {
  const [x, y] = xy(tile);
  const first = transportPorts(kind, dir, 0), second = transportPorts(kind, dir, 1);
  const accepts = first.incoming | second.incoming;
  const sends = first.outgoing | second.outgoing;
  let incoming = 0, outgoing = 0;
  for (let flow = 0; flow < 4; flow++) {
    const [dx, dy] = STEP[flow];
    if (accepts & (1 << flow)) {
      const prev = at(x - dx, y - dy);
      if (prev >= 0) {
        const pk = occupiedKind(data, prev);
        if (isTransport(pk)) {
          const pd = cell(data, prev, Field.Direction);
          if ((transportPorts(pk, pd, 0).outgoing | transportPorts(pk, pd, 1).outgoing) & (1 << flow)) {
            incoming |= 1 << flow;
          }
        } else if (machineMasks(data, prev) & (16 << flow)) {
          incoming |= 1 << flow;
        }
      }
    }
    if (sends & (1 << flow)) {
      const next = at(x + dx, y + dy);
      if (next >= 0) {
        const nk = occupiedKind(data, next);
        if (isTransport(nk)) {
          const nd = cell(data, next, Field.Direction);
          if ((transportPorts(nk, nd, 0).incoming | transportPorts(nk, nd, 1).incoming) & (1 << flow)) {
            outgoing |= 1 << flow;
          }
        } else if (machineMasks(data, next) & (1 << flow)) {
          outgoing |= 1 << flow;
        }
      }
    }
  }
  return incoming | (outgoing << 4);
}
