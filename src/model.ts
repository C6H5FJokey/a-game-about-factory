import {
  content, Op, SIM_HZ as HZ, SAVE_VERSION, WORLD_WIDTH as W, WORLD_HEIGHT as H,
  SNAPSHOT_HEADER_WORDS as HEADER, SNAPSHOT_CELL_WORDS as STRIDE,
  ViewSection, ProgressionRecord as Progression, RecipeRecord,
} from './generated-content';
import { readViewCell, viewSection } from './world-view';

export { HZ, SAVE_VERSION, W, H, HEADER, STRIDE, Op };
export const STEP = [[1, 0], [0, 1], [-1, 0], [0, -1]] as const;
export const DIRECTION = ['东', '南', '西', '北'];
export const DIRECTION_EN = ['E', 'S', 'W', 'N'];

export const enum Terrain {
  Flat = 0,
  Chasm = 1,
  Ridge = 2,
  City = 3,
  StationPad = 4,
  Bridgehead = 5,
}

export const enum Kind {
  Empty = 0,
  Belt = 1,
  FastBelt = 2,
  ExpressBelt = 3,
  UltraBelt = 4,
  Splitter = 5,
  Merger = 6,
  Crossing = 7,
  Depot = 8,
  BasicMiner = 9,
  IndustrialMiner = 10,
  ReinforcedMiner = 11,
  Smelter = 12,
  Fabricator = 13,
  Assembler = 14,
  Splicer = 15,
  Pole = 16,
  Substation = 17,
  Generator = 18,
  Solar = 19,
  Battery = 20,
  Hub = 21,
  Station = 22,
  FreightYard = 23,
}

export const enum Item {
  Iron = 1,
  Copper = 2,
  Silica = 3,
  Coal = 4,
  IronPlate = 5,
  CopperIngot = 6,
  Silicon = 7,
  CopperWire = 8,
  Frame = 9,
  Lens = 10,
  Core = 11,
  Coil = 12,
  SpeedModule = 13,
  Mirror = 14,
  Kit = 15,
}

export const SPEED_MODULE = Item.SpeedModule;

export const enum Meta {
  Tick = 0,
  Phase = 1,
  RegionsUnlocked = 2,
  UnlockedLo = 3,
  UnlockedHi = 4,
  OrbitModules = 5,
  OrbitMode = 6,
  OrbitTarget = 7,
  OrbitProgram = 8,
  OrbitTimeLeft = 9,
  OrbitCycleLeft = 10,
  OrbitLaunchLeft = 11,
  OrbitRounds = 12,
  OrbitLitMask = 13,
  OrbitFault = 14,
  OrbitFaultCity = 15,
  OrbitFaultAt = 16,
  SunActive = 17,
  BeamX100 = 18,
  BeamIntensity100 = 19,
  TotalGeneration = 20,
  TotalDemand = 21,
  TotalStored = 22,
  TotalCapacity = 23,
  HubTile = 24,
  VictoryTicks = 25,
  Segments = 26,
  FaultCount = 27,
  Stock = 28,           // 28..43 (16 words: Stock + item)
  PhaseDelivered = 44,  // 44..47 (4 words)
  Cities = 48,          // 48..89 (3 * 14 words)
}

export const enum CityField {
  Site = 0,
  Sender = 1,
  Receiver = 2,
  WindowTicks = 3,
  Power = 4,
  CoreReserve = 5,
  EnergyReserve = 6,
  Stored = 7,
  Arrival = 8,
  InTransitSlots = 9,
  Delivered = 10,
  Generation = 11,
  Demand = 12,
  Gap = 13,
}

export const enum Field {
  Kind = 0,
  Direction = 1,
  Terrain = 2,
  Ore = 3,
  Grid = 4,
  Cargo = 5,
  Status = 6,
  Config = 7,
  Progress = 8,
  Energy = 9,
}

export type Tool = number | 'wire' | 'stamp' | 'capture' | 'remove' | 'pipette';
export type Part = [dx: number, dy: number, kind: number, direction: number, config: number];
export type PreviewCell = { tile: number; kind: number; dir: number; conflict?: boolean };
export type Command = { op: Op; a?: number; b?: number; c?: number; words?: number[] };

export function cityValue(data: Int32Array, city: number, field: CityField) {
  return data[Meta.Cities + 14 * city + field] ?? 0;
}

export function plainBelt(kind: Tool | undefined): boolean {
  return kind === Kind.Belt || kind === Kind.FastBelt || kind === Kind.ExpressBelt || kind === Kind.UltraBelt;
}
export function isTransport(kind: number): boolean {
  return plainBelt(kind) || kind === Kind.Splitter || kind === Kind.Merger || kind === Kind.Crossing;
}
export function isMiner(kind: number): boolean {
  return kind === Kind.BasicMiner || kind === Kind.IndustrialMiner || kind === Kind.ReinforcedMiner;
}
export function isPowerNode(kind: number): boolean {
  return kind === Kind.Pole || kind === Kind.Substation;
}
export function wirePortsOf(kind: number): number {
  return content.machines[kind]?.wirePorts ?? 0;
}
export function wireSpanOf(kind: number): number {
  return content.machines[kind]?.wireSpan ?? 0;
}

export type MapLimits = {
  phase: number;
  slots: number;
  speed: number;
  minZoom: number;
  maxZoom: number;
  used: number;
  upgradedStacks: boolean;
  regionsMask: number;
  left: number;
  top: number;
  right: number;
  bottom: number;
};

export function progression(data: Int32Array): MapLimits {
  const sec = viewSection(data, ViewSection.Progression);
  if (!sec) {
    return { phase: 0, slots: 16, speed: 2, minZoom: 8, maxZoom: 72, used: 0, upgradedStacks: false, regionsMask: 1, left: 0, top: 0, right: W, bottom: H };
  }
  const i = sec[0];
  return {
    phase: data[i + Progression.phase] ?? 0,
    slots: data[i + Progression.slots] ?? 16,
    speed: data[i + Progression.speed] ?? 2,
    minZoom: data[i + Progression.minZoom] ?? 8,
    maxZoom: data[i + Progression.maxZoom] ?? 72,
    used: data[i + Progression.used] ?? 0,
    upgradedStacks: Boolean(data[i + Progression.upgradedStacks]),
    regionsMask: data[i + Progression.regionsMask] ?? 1,
    left: 0,
    top: 0,
    right: W,
    bottom: H,
  };
}

export function stackLimit(data: Int32Array, item: number): number {
  const entry = content.items[item];
  if (!entry) return 100;
  return progression(data).upgradedStacks ? entry.upgradedStackLimit : entry.stackLimit;
}

export function cell(data: Int32Array, tile: number, field: Field): number {
  if (tile < 0 || tile >= W * H) return 0;
  return readViewCell(data, tile, field) ?? 0;
}

export function selectedRecipe(data: Int32Array, tile: number) {
  const sec = viewSection(data, ViewSection.Recipes);
  if (!sec) return undefined;
  for (let i = sec[0]; i < sec[1]; i += RecipeRecord.words) {
    if (data[i + RecipeRecord.tile] === tile) {
      return {
        key: data[i + RecipeRecord.key],
        ticks: data[i + RecipeRecord.ticks],
        power: data[i + RecipeRecord.power],
      };
    }
  }
  return undefined;
}

export function unlocked(data: Int32Array, kind: number): boolean {
  if (kind <= 0) return false;
  return kind < 32
    ? Boolean(data[Meta.UnlockedLo] & (1 << kind))
    : Boolean(data[Meta.UnlockedHi] & (1 << (kind - 32)));
}

export function held(data: Int32Array, item: number): number {
  if (item <= 0 || item >= content.items.length) return 0;
  return data[Meta.Stock + item] ?? 0;
}

export function regionOf(tile: number): number {
  const x = tile % W;
  if (x >= content.world.regions.eastValley.left) return 1;
  if (x < content.world.regions.westHighland.right) return 2;
  return 0;
}

export function regionUnlocked(data: Int32Array, tile: number): boolean {
  return Boolean(data[Meta.RegionsUnlocked] & (1 << regionOf(tile)));
}

export function bridgeheadRole(tile: number): [number, boolean] | undefined {
  const x = tile % W, y = Math.floor(tile / W);
  for (let i = 1; i < content.world.cities.length; i++) {
    const c = content.world.cities[i];
    if (c.senderZone && x >= c.senderZone.x && x < c.senderZone.x + c.senderZone.w && y >= c.senderZone.y && y < c.senderZone.y + c.senderZone.h) {
      return [i, true];
    }
    if (c.receiverZone && x >= c.receiverZone.x && x < c.receiverZone.x + c.receiverZone.w && y >= c.receiverZone.y && y < c.receiverZone.y + c.receiverZone.h) {
      return [i, false];
    }
  }
  return undefined;
}

export function xy(tile: number): [number, number] { return [tile % W, Math.floor(tile / W)]; }
export function at(x: number, y: number): number { return x >= 0 && x < W && y >= 0 && y < H ? y * W + x : -1; }
export function inBounds(bounds: { left: number; top: number; right: number; bottom: number }, x: number, y: number): boolean {
  return x >= bounds.left && x < bounds.right && y >= bounds.top && y < bounds.bottom;
}
export function mw(raw: number): string { return `${(raw / 10).toFixed(1)} MW`; }
export function energyMj(raw: number): number { return raw / (10 * HZ); }
export function time(ticks: number): string {
  const seconds = Math.max(0, Math.ceil(ticks / HZ));
  return `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
}
