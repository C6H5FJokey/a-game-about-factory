import { held, type Part } from './model';
import {
  ArrivalRecord, BlueprintInfoRecord, BlueprintRecord, CargoRecord, DesignBeltRecord, DesignRecord,
  DeviceRecord, GridRecord, LibraryRecord, MaterialRecord, PartRecord, PortRecord, SlotRecord,
  ViewSection, WarehouseRecord, WireLinkRecord,
} from './generated-content';
import { checkRows } from './wire-read';
import { snapshotLayout, viewSection } from './world-view';

export type Material = { item: number; count: number };
export type Design = {
  kind: number;
  unlockPhase: number;
  demand: number;
  generation: number;
  batteryPower: number;
  batteryCapacity: number;
  wirePorts: number;
  wireSpan: number;
  minerRate: number;
  moduleSlots: number;
  materials: Material[];
  beltTier: number;
  lanes: number;
  rate: number;
  laneCapacity: number;
  ports: { incoming: number; outgoing: number }[];
};

export type Blueprint = {
  id: number;
  version: number;
  name: string;
  width: number;
  height: number;
  devices: number;
  material: Material;
  parts: Part[];
};

export type SlotData = {
  item: number;
  role: 'input' | 'output' | 'module';
  count: number;
  stack: number;
  canPut: boolean;
  canTake: boolean;
  room: boolean;
};

export type DeviceData = {
  tile: number;
  identity: number;
  ore: number;
  demand: number;
  used: number;
  generated: number;
  charged: number;
  discharged: number;
  modules: number;
  slots: SlotData[];
};

export type CargoTrack = {
  location: number;
  id: number;
  item: number;
  identity: number;
  from: number;
  since: number;
  until: number;
  blocked: boolean;
};

export type GridStats = {
  id: number;
  generation: number;
  demand: number;
  discharge: number;
  stored: number;
  capacity: number;
};

export type WireLinkData = {
  fromTile: number;
  toTile: number;
  grid: number;
};

const designs = new Map<number, Design>();
const deviceCache = new WeakMap<Int32Array, Map<number, DeviceData>>();
const cargoCache = new WeakMap<Int32Array, { index: Map<number, number>; arrivals: Int32Array }>();
const warehouseCache = new WeakMap<Int32Array, Map<number, number>>();

export function readDirectory(buffer: ArrayBuffer) {
  const words = new Int32Array(buffer);
  designs.clear();
  for (let i = 0; i < words.length;) {
    const kind = words[i + DesignRecord.kind];
    const unlockPhase = words[i + DesignRecord.unlockPhase];
    const demand = words[i + DesignRecord.demand];
    const generation = words[i + DesignRecord.generation];
    const batteryPower = words[i + DesignRecord.batteryPower];
    const batteryCapacity = words[i + DesignRecord.batteryCapacity];
    const wirePorts = words[i + DesignRecord.wirePorts];
    const wireSpan = words[i + DesignRecord.wireSpan];
    const minerRate = words[i + DesignRecord.minerRate];
    const moduleSlots = words[i + DesignRecord.moduleSlots];
    const materialCount = words[i + DesignRecord.materials];
    i += DesignRecord.words;
    const materials: Material[] = [];
    for (let n = 0; n < materialCount; n++, i += MaterialRecord.words) {
      materials.push({ item: words[i + MaterialRecord.item], count: words[i + MaterialRecord.count] });
    }
    const beltTier = words[i + DesignBeltRecord.tier];
    const lanes = words[i + DesignBeltRecord.lanes];
    const rate = words[i + DesignBeltRecord.rate];
    const laneCapacity = words[i + DesignBeltRecord.laneCapacity];
    i += DesignBeltRecord.words;
    const ports: { incoming: number; outgoing: number }[] = [];
    for (let lane = 0; lane < 2; lane++, i += PortRecord.words) {
      ports.push({ incoming: words[i + PortRecord.input], outgoing: words[i + PortRecord.output] });
    }
    designs.set(kind, {
      kind, unlockPhase, demand, generation, batteryPower, batteryCapacity,
      wirePorts, wireSpan, minerRate, moduleSlots, materials,
      beltTier, lanes, rate, laneCapacity, ports,
    });
  }
}

export function design(kind: number) { return designs.get(kind); }

export function transportPorts(kind: number, dir: number, lane = 0) {
  const base = designs.get(kind)?.ports[lane];
  const rotate = (mask: number) => ((mask << dir) | (mask >> (4 - dir))) & 15;
  return base ? { incoming: rotate(base.incoming), outgoing: rotate(base.outgoing) } : { incoming: 0, outgoing: 0 };
}

export function readBlueprints(buffer: ArrayBuffer): Blueprint[] {
  const words = new Int32Array(buffer);
  const decoder = new TextDecoder();
  const count = words[LibraryRecord.entries] ?? 0;
  const list: Blueprint[] = [];
  let i = LibraryRecord.words;
  for (let n = 0; n < count && i < words.length; n++) {
    const id = words[i + BlueprintRecord.id];
    const version = words[i + BlueprintRecord.version];
    const nameBytes = words[i + BlueprintRecord.nameBytes];
    const partCount = words[i + BlueprintRecord.parts];
    i += BlueprintRecord.words;
    const width = words[i + BlueprintInfoRecord.width];
    const height = words[i + BlueprintInfoRecord.height];
    const devices = words[i + BlueprintInfoRecord.devices];
    const material = { item: words[i + BlueprintInfoRecord.item], count: words[i + BlueprintInfoRecord.count] };
    i += BlueprintInfoRecord.words;
    const name = decoder.decode(Uint8Array.from(words.subarray(i, i + nameBytes)));
    i += nameBytes;
    const parts: Part[] = [];
    for (let p = 0; p < partCount; p++, i += PartRecord.words) {
      parts.push([
        words[i + PartRecord.x],
        words[i + PartRecord.y],
        words[i + PartRecord.kind],
        words[i + PartRecord.direction],
        words[i + PartRecord.config],
      ]);
    }
    list.push({ id, version, name, width, height, devices, material, parts });
  }
  return list;
}

export function layoutRevision(data: Int32Array) {
  const sec = viewSection(data, ViewSection.Transport);
  return sec ? data[sec[0]] : 0;
}

function transportData(data: Int32Array) {
  let cached = cargoCache.get(data);
  if (cached) return cached;
  const index = new Map<number, number>();
  const sec = viewSection(data, ViewSection.Transport);
  if (!sec) {
    cached = { index, arrivals: new Int32Array(0) };
    cargoCache.set(data, cached);
    return cached;
  }
  let arrivalStart = sec[1];
  for (let row = sec[0] + 1; row < sec[1]; row += CargoRecord.words) {
    if (data[row + CargoRecord.location] < 0) {
      arrivalStart = row;
      break;
    }
    index.set(data[row + CargoRecord.location], row);
  }
  cached = { index, arrivals: data.subarray(arrivalStart, sec[1]) };
  cargoCache.set(data, cached);
  return cached;
}

export function cargoIndex(data: Int32Array) { return transportData(data).index; }
export function beltArrivalData(data: Int32Array) { return transportData(data).arrivals; }

export function cargoAt(data: Int32Array, tile: number, lane: number): CargoTrack | undefined {
  const row = cargoIndex(data).get(tile * 2 + lane);
  if (row === undefined) return undefined;
  return {
    location: data[row + CargoRecord.location],
    id: data[row + CargoRecord.id],
    item: data[row + CargoRecord.item],
    identity: data[row + CargoRecord.identity],
    from: data[row + CargoRecord.from],
    since: data[row + CargoRecord.since],
    until: data[row + CargoRecord.until],
    blocked: Boolean(data[row + CargoRecord.blocked]),
  };
}

export function deviceAt(data: Int32Array, tile: number): DeviceData | undefined {
  let map = deviceCache.get(data);
  if (!map) {
    map = new Map();
    const sec = viewSection(data, ViewSection.Devices);
    if (sec) {
      for (let i = sec[0]; i < sec[1];) {
        const dTile = data[i + DeviceRecord.tile];
        const identity = data[i + DeviceRecord.identity];
        const ore = data[i + DeviceRecord.ore];
        const demand = data[i + DeviceRecord.demand];
        const used = data[i + DeviceRecord.used];
        const generated = data[i + DeviceRecord.generated];
        const charged = data[i + DeviceRecord.charged];
        const discharged = data[i + DeviceRecord.discharged];
        const modules = data[i + DeviceRecord.modules];
        const count = data[i + DeviceRecord.slots];
        i += DeviceRecord.words;
        const slots: SlotData[] = [];
        for (let s = 0; s < count; s++, i += SlotRecord.words) {
          const item = data[i + SlotRecord.item];
          const rCode = data[i + SlotRecord.role];
          const cnt = data[i + SlotRecord.count];
          const stack = data[i + SlotRecord.stack];
          const perm = data[i + SlotRecord.permissions];
          slots.push({
            item,
            role: rCode === 1 ? 'input' : rCode === 2 ? 'output' : 'module',
            count: cnt,
            stack,
            canPut: Boolean(perm & 1),
            canTake: Boolean(perm & 2),
            room: Boolean(perm & 4),
          });
        }
        map.set(dTile, { tile: dTile, identity, ore, demand, used, generated, charged, discharged, modules, slots });
      }
    }
    deviceCache.set(data, map);
  }
  return map.get(tile);
}

export function warehouseTotals(data: Int32Array): Map<number, number> {
  let totals = warehouseCache.get(data);
  if (totals) return totals;
  totals = new Map();
  const sec = viewSection(data, ViewSection.Warehouses);
  if (sec) {
    checkRows('Warehouses', sec[0], sec[1], WarehouseRecord.words);
    for (let i = sec[0]; i < sec[1]; i += WarehouseRecord.words) {
      const item = data[i + WarehouseRecord.item];
      totals.set(item, (totals.get(item) ?? 0) + data[i + WarehouseRecord.count]);
    }
  }
  warehouseCache.set(data, totals);
  return totals;
}

export function constructionAvailable(data: Int32Array, item: number): number {
  return held(data, item) + (warehouseTotals(data).get(item) ?? 0);
}

export function gridStats(data: Int32Array, group: number): GridStats | undefined {
  if (group <= 0) return undefined;
  const sec = viewSection(data, ViewSection.Grids);
  if (!sec) return undefined;
  const idx = sec[0] + group * GridRecord.words;
  if (idx + GridRecord.words > sec[1]) return undefined;
  return {
    id: group,
    generation: data[idx + GridRecord.generation],
    demand: data[idx + GridRecord.demand],
    discharge: data[idx + GridRecord.discharge],
    stored: data[idx + GridRecord.stored],
    capacity: data[idx + GridRecord.capacity],
  };
}

const wireGraphCache = new WeakMap<Int32Array, Map<number, number[]>>();

export function wireLinks(data: Int32Array): WireLinkData[] {
  const layout = snapshotLayout(data);
  if (!layout) return [];
  const raw = layout.wireLinks;
  const out: WireLinkData[] = [];
  for (let i = 0; i < raw.length; i += WireLinkRecord.words) {
    out.push({
      fromTile: raw[i + WireLinkRecord.fromTile],
      toTile: raw[i + WireLinkRecord.toTile],
      grid: raw[i + WireLinkRecord.grid],
    });
  }
  return out;
}

function wireAdjacency(data: Int32Array): Map<number, number[]> {
  const layout = snapshotLayout(data);
  const key = layout?.wireLinks ?? data;
  let adj = wireGraphCache.get(key);
  if (adj) return adj;
  adj = new Map();
  if (layout) {
    const raw = layout.wireLinks;
    for (let i = 0; i < raw.length; i += WireLinkRecord.words) {
      const a = raw[i + WireLinkRecord.fromTile];
      const b = raw[i + WireLinkRecord.toTile];
      let la = adj.get(a);
      if (!la) { la = []; adj.set(a, la); }
      la.push(b);
      let lb = adj.get(b);
      if (!lb) { lb = []; adj.set(b, lb); }
      lb.push(a);
    }
  }
  wireGraphCache.set(key, adj);
  return adj;
}

export function wireNeighbors(data: Int32Array, anchor: number): number[] {
  return wireAdjacency(data).get(anchor) ?? [];
}

export function wireDegree(data: Int32Array, anchor: number): number {
  return wireNeighbors(data, anchor).length;
}

export function hasWireBetween(data: Int32Array, a: number, b: number): boolean {
  return wireNeighbors(data, a).includes(b);
}

export function faultTiles(data: Int32Array): number[] {
  const sec = viewSection(data, ViewSection.Faults);
  if (!sec) return [];
  return Array.from(data.subarray(sec[0], sec[1]));
}
