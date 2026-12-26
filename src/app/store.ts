import type { Blueprint, Material } from '../sim-data';
import type { PreviewCell, Tool } from '../model';

export type ViewportKind = 'desktop' | 'tablet' | 'mobile-portrait' | 'mobile-landscape';
export type SheetMode = 'none' | 'inspector' | 'inventory' | 'handcraft' | 'orbit' | 'build' | 'guide' | 'ground';
export type BuildCategory = 'extraction' | 'processing' | 'logistics' | 'power' | 'orbital' | 'blueprints';

export type DraftState = {
  cells: PreviewCell[];
  materials: Material[];
  label: string;
  conflict: boolean;
  capture?: boolean;
  areaRemove?: [number, number];
};

export interface AppState {
  viewport: ViewportKind;
  ready: boolean;
  speed: number;
  sheet: SheetMode;
  sheetSnap: 'half' | 'full';
  objectiveExpanded: boolean;
  buildCategory: BuildCategory;
  powerOverlay: boolean;
  selected: number;
  hovered: number;
  groundTile: number;
  pickingRecipe: boolean;
  tool: Tool | undefined;
  direction: number;
  anchors: number[];
  pathStarted: boolean;
  beltFacing: boolean;
  pathMessage: string;
  stamping: Pick<Blueprint, 'id' | 'version'> | undefined;
  blueprintEdit: { action: 'capture' | 'rename' | 'delete'; id?: number } | undefined;
  blueprints: Blueprint[];
  dropDraft: { item: number; count: number } | undefined;
  dropSourceItem: number;
  handcraftExpanded: number | undefined;
  draft: DraftState;
}

export function createStore(): AppState {
  return {
    viewport: detectViewport(),
    ready: false,
    speed: 1,
    sheet: 'none',
    sheetSnap: 'half',
    objectiveExpanded: false,
    buildCategory: 'extraction',
    powerOverlay: false,
    selected: -1,
    hovered: -1,
    groundTile: -1,
    pickingRecipe: false,
    tool: undefined,
    direction: 0,
    anchors: [],
    pathStarted: false,
    beltFacing: false,
    pathMessage: '',
    stamping: undefined,
    blueprintEdit: undefined,
    blueprints: [],
    dropDraft: undefined,
    dropSourceItem: 0,
    handcraftExpanded: undefined,
    draft: { cells: [], materials: [], label: '', conflict: false },
  };
}

export function detectViewport(): ViewportKind {
  const w = window.innerWidth;
  const h = window.innerHeight;
  const coarse = window.matchMedia('(pointer: coarse)').matches;
  if (h <= 520 && w > h) return 'mobile-landscape';
  if (w < 720 && h >= w) return 'mobile-portrait';
  if (w < 1024 || (coarse && w < 1180)) return 'tablet';
  return 'desktop';
}

export function isTouchLayout(vp: ViewportKind): boolean {
  return vp === 'mobile-portrait' || vp === 'mobile-landscape';
}
