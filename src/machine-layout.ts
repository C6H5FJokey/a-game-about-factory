import { Field, Kind, STEP, at, cell, isTransport, xy } from './model';
import { FootprintRecord, content } from './generated-content';
import { transportPorts } from './sim-data';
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
