import {
  SNAPSHOT_CELL_WORDS, SNAPSHOT_HEADER_WORDS, VIEW_BOUNDS_WORDS, VIEW_DYNAMIC_FIELDS,
  VIEW_LAYOUT_FIELDS, VIEW_LAYOUT_HEADER_WORDS, VIEW_SECTION_COUNT, VIEW_SECTION_NAMES, ViewSection,
  CargoRecord, FootprintRecord, GridRecord, GroundRecord, ProgressionRecord, RecipeRecord, WarehouseRecord, WireLinkRecord,
} from './generated-content';
import { checkRows } from './wire-read';

const directory = SNAPSHOT_HEADER_WORDS + VIEW_BOUNDS_WORDS;
const viewCells = directory + VIEW_SECTION_COUNT + 1;
const dynamicStride = VIEW_DYNAMIC_FIELDS.length;
const layoutStride = VIEW_LAYOUT_FIELDS.length;

const fieldOffsets = (fields: readonly number[]) => {
  const offsets = new Int8Array(SNAPSHOT_CELL_WORDS).fill(-1);
  fields.forEach((field, index) => { offsets[field] = index; });
  return offsets;
};
const layoutOffsets = fieldOffsets(VIEW_LAYOUT_FIELDS);
const dynamicOffsets = fieldOffsets(VIEW_DYNAMIC_FIELDS);

export class SnapshotLayout {
  readonly revision: number;
  readonly phase: number;
  readonly footprints: Int32Array;
  readonly wireLinks: Int32Array;

  constructor(readonly words: Int32Array, readonly width: number, readonly height: number) {
    this.revision = words[0];
    this.phase = words[1];
    const fpCount = words[2];
    const wlCount = words[3];
    const fpStart = VIEW_LAYOUT_HEADER_WORDS + width * height * layoutStride;
    const fpEnd = fpStart + fpCount * FootprintRecord.words;
    const wlEnd = fpEnd + wlCount * WireLinkRecord.words;
    if (wlEnd !== words.length) {
      throw new Error(`Invalid layout length: expected ${wlEnd}, got ${words.length}`);
    }
    this.footprints = words.subarray(fpStart, fpEnd);
    this.wireLinks = words.subarray(fpEnd, wlEnd);
  }
}

type Frame = {
  layout: SnapshotLayout;
  left: number;
  top: number;
  right: number;
  bottom: number;
  extras: Map<number, number>;
};
const frames = new WeakMap<Int32Array, Frame>();

export function attachView(data: Int32Array, layout: SnapshotLayout) {
  const left = data[SNAPSHOT_HEADER_WORDS];
  const top = data[SNAPSHOT_HEADER_WORDS + 1];
  const right = data[SNAPSHOT_HEADER_WORDS + 2];
  const bottom = data[SNAPSHOT_HEADER_WORDS + 3];
  if (!(0 <= left && left <= right && right <= layout.width && 0 <= top && top <= bottom && bottom <= layout.height)) {
    throw new Error('Invalid snapshot viewport');
  }
  let previous = viewCells + (right - left) * (bottom - top) * dynamicStride;
  for (let i = 0; i <= VIEW_SECTION_COUNT; i++) {
    const offset = data[directory + i];
    if (offset === undefined || offset < previous || offset > data.length || (i === 0 && offset !== previous)) {
      throw new Error(`Invalid snapshot section ${VIEW_SECTION_NAMES[i] ?? 'end'}`);
    }
    previous = offset;
  }
  if (previous !== data.length) throw new Error('Invalid snapshot length');
  const atSec = (section: ViewSection) => data[directory + section];
  checkRows('Grids', atSec(ViewSection.Grids), atSec(ViewSection.Ground), GridRecord.words);
  checkRows('Ground', atSec(ViewSection.Ground), atSec(ViewSection.Recipes), GroundRecord.words);
  checkRows('Recipes', atSec(ViewSection.Recipes), atSec(ViewSection.Progression), RecipeRecord.words);
  if (atSec(ViewSection.Transport) - atSec(ViewSection.Progression) !== ProgressionRecord.words) {
    throw new Error('Invalid Progression record');
  }
  checkRows('Transport', atSec(ViewSection.Transport) + 1, atSec(ViewSection.Devices), CargoRecord.words);
  checkRows('Warehouses', atSec(ViewSection.Warehouses), atSec(ViewSection.Faults), WarehouseRecord.words);

  const extras = new Map<number, number>();
  const start = data[directory + ViewSection.ExtraTiles];
  const end = data[directory + ViewSection.Grids];
  checkRows('ExtraTiles', start, end, dynamicStride + 1);
  for (let row = start; row < end; row += dynamicStride + 1) extras.set(data[row], row + 1);
  frames.set(data, { layout, left, top, right, bottom, extras });
}

export function snapshotLayout(data: Int32Array) { return frames.get(data)?.layout; }

export function viewSection(data: Int32Array, section: ViewSection) {
  return frames.has(data) ? [data[directory + section], data[directory + section + 1]] as const : undefined;
}

function tileRow(frame: Frame, tile: number) {
  const x = tile % frame.layout.width, y = Math.floor(tile / frame.layout.width);
  if (x >= frame.left && x < frame.right && y >= frame.top && y < frame.bottom) {
    return viewCells + ((y - frame.top) * (frame.right - frame.left) + x - frame.left) * dynamicStride;
  }
  return frame.extras.get(tile);
}

export function viewHasTile(data: Int32Array, tile: number) {
  const frame = frames.get(data);
  return !frame || tileRow(frame, tile) !== undefined;
}

export function readViewCell(data: Int32Array, tile: number, field: number) {
  const frame = frames.get(data);
  if (!frame) return undefined;
  const column = layoutOffsets[field];
  if (column >= 0) return frame.layout.words[VIEW_LAYOUT_HEADER_WORDS + tile * layoutStride + column] ?? 0;
  const row = tileRow(frame, tile);
  return row === undefined ? 0 : data[row + dynamicOffsets[field]] ?? 0;
}
