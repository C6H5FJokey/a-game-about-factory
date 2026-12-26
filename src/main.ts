import { content, MaterialRecord, TransportPreviewRecord as PreviewRecord } from './generated-content';
import {
  CityField, Field, H, HEADER, HZ, Kind, Meta, Op, SPEED_MODULE, STRIDE, Terrain, W,
  at, bridgeheadRole, cell, cityValue, held, isMiner, isPowerNode, isTransport, mw, plainBelt, progression, regionUnlocked, wirePortsOf, wireSpanOf, xy,
  type Command, type PreviewCell, type Tool,
} from './model';
import { SnapshotLayout, attachView, viewHasTile } from './world-view';
import {
  cargoAt, constructionAvailable, design, deviceAt, faultTiles, layoutRevision,
  readBlueprints, readDirectory, wireDegree, type Blueprint, type Material,
} from './sim-data';
import { ConstructionSupply } from './construction-supply';
import { evaluateWire, footprint, machineAnchor, occupiedKind, rotatePart } from './machine-layout';
import { beltTerminal, dragTiles, findBeltPath, projectBeltPath } from './belt-route';
import { bindActionHold } from './action-hold';
import { bindGroundMarkers, groundPiles, type GroundPile } from './ground-items';
import { ERRORS, ITEM, MACHINE, itemDescription } from './catalog-text';
import { actionIcon, itemIcon } from './icons';
import { language, languages, onLanguageChange, setLanguage, t, textHtml } from './i18n';
import { downloadSave, persistSave, resumeSave } from './storage';
import { checkRows } from './wire-read';
import { Renderer } from './render/renderer';
import { bindMapGestures } from './input/map-gestures';
import { createStore, detectViewport, isTouchLayout, type BuildCategory, type SheetMode } from './app/store';
import { renderDraftBar, renderMobileNav, renderObjective, renderTelemetry, renderUtilityBar } from './ui/hud';
import { machinesInCategory, renderDesktopBuildDock, renderMobileBuildSheet } from './ui/build-dock';
import { renderInspector } from './ui/inspector';
import { renderHandcraftSheet, renderHandcraftStockChips, renderInventorySheet } from './ui/inventory';
import { renderOrbitSheet } from './ui/orbit-panel';
import { renderGuideSheet } from './ui/guide';
import { inspectOnboarding } from './ui/onboarding';

function byId<T extends HTMLElement = HTMLElement>(id: string) {
  return document.getElementById(id) as T;
}

const app = byId('app');
const canvas = byId<HTMLCanvasElement>('world');
const loading = byId('loading');
const objectiveHost = byId('objective-host');
const telemetryBar = byId('telemetry-bar');
const utilityBar = byId('utility-bar');
const sideSheet = byId('side-sheet');
const sheetSurface = byId('sheet-surface');
const sheetTag = byId('sheet-tag');
const sheetTitle = byId('sheet-title');
const sheetTools = byId('sheet-tools');
const sheetTabs = byId('sheet-tabs');
const sheetBody = byId('sheet-body');
const buildDock = byId('build-dock');
const mobileNav = byId('mobile-nav');
const draftBar = byId('draft-bar');
const notice = byId('notice');
const quickInfo = byId('quick-info');
const mapHarvest = byId('map-harvest');
const oreGain = byId('ore-gain');

const archiveDialog = byId<HTMLDialogElement>('archive-dialog');
const blueprintDialog = byId<HTMLDialogElement>('blueprint-dialog');
const dropDialog = byId<HTMLDialogElement>('drop-dialog');
const saveFile = byId<HTMLInputElement>('save-file');

// Inject static icon buttons
document.querySelector('[data-action="close-sheet"]')!.innerHTML = actionIcon('close');
document.querySelector('[data-action="home"]')!.innerHTML = actionIcon('home');

const state = createStore();
const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
const constructionSupply = new ConstructionSupply(msg => worker.postMessage(msg));

let renderer: Renderer | undefined;
let snapshotLayout: SnapshotLayout | undefined;
let data = new Int32Array(HEADER + W * H * STRIDE);
let limits = progression(data);
let lastView: number[] = [];
let lastSnapshot = 0;
let lastUiRender = 0;
let pausedPhase = 0;
let recenter = true;
let gainUntil = 0;
let gainTile = -1;
let panelPointer = false;
let noticeTimer = 0;
let saveTimer = 0;
let exportPending = false;
let manualSave = false;
let pending: ((status: number) => void) | undefined;
let pendingFail: ((status: number) => void) | undefined;
let previewSeq = 0;
let transportPreview: { key: string; request: number; cargoKey: string; result?: Int32Array } | undefined;
let confirmTransport = 0;
let dragOrigin: { anchors: number[]; started: boolean; facing: boolean; direction: number } | undefined;
let handToken = 0;
let handStarted = 0;
let handCraftedKey = -1;
let handCraftedCount = 0;
let handProgress = 0;
let infoKey = '';
const keysDown = new Set<string>();

// ─── Translations & Language Picker ───
const langSelect = byId<HTMLSelectElement>('language-select');
langSelect.replaceChildren(...languages.map(loc => {
  const names = new Intl.DisplayNames([loc], { type: 'language' });
  return new Option(names.of(loc) ?? loc, loc);
}));
langSelect.addEventListener('change', () => { void setLanguage(langSelect.value); });

function applyTranslations() {
  document.documentElement.lang = language();
  langSelect.value = language();
  for (const el of document.querySelectorAll<HTMLElement>('[data-i18n]')) {
    el.textContent = t(el.dataset.i18n!);
  }
  refresh(true);
}
onLanguageChange(applyTranslations);

// ─── Viewport Detection ───
function syncViewport() {
  const next = detectViewport();
  if (next !== state.viewport || app.dataset.viewport !== next) {
    state.viewport = next;
    app.dataset.viewport = next;
    refresh(true);
  }
}
window.addEventListener('resize', syncViewport);

// ─── Toast Feedback ───
function say(message: string, variant: 'info' | 'error' | 'celebrate' = 'info') {
  window.clearTimeout(noticeTimer);
  notice.textContent = message;
  notice.classList.toggle('error', variant === 'error');
  notice.classList.toggle('celebrate', variant === 'celebrate');
  notice.hidden = false;
  noticeTimer = window.setTimeout(() => { notice.hidden = true; }, variant === 'celebrate' ? 5200 : 3200);
}

function fail(message: string) {
  loading.hidden = false;
  byId('loading-text').textContent = message;
  app.setAttribute('aria-busy', 'false');
}

// ─── Worker Command Submission ───
function submit(cmd: Command, done?: (status: number) => void, failed?: (status: number) => void): boolean {
  if (!state.ready || pending) return false;
  pending = done ?? (() => {});
  pendingFail = failed;
  worker.postMessage({ type: 'command', data: cmd });
  return true;
}

// ─── Action Holds (Mining & Handcraft) ───
const holdAvailable = () => state.ready && state.speed > 0 && !archiveDialog.open && !blueprintDialog.open && !dropDialog.open && !state.dropDraft;

const harvest = bindActionHold(app, {
  attribute: 'data-gather',
  duration: content.world.handMineMs,
  available: tile => holdAvailable() && state.tool === undefined && tile >= 0 && cell(data, tile, Field.Ore) > 0 && regionUnlocked(data, tile),
  complete: tile => {
    const ore = cell(data, tile, Field.Ore);
    return submit({ op: Op.Gather, a: tile }, () => {
      oreGain.textContent = `${ITEM[ore]} +1`;
      gainTile = tile;
      gainUntil = performance.now() + 720;
    });
  },
  mapMeter: mapHarvest.querySelector<HTMLElement>('.harvest-fill')!,
});

function syncHandcraftLive() {
  if (state.sheet !== 'handcraft') return;
  const activeKey = handcraft.active();
  const lim = progression(data);
  sheetTag.textContent = `应急手工 · 背包 ${lim.used}/${lim.slots}`;

  const slotsEl = sheetBody.querySelector<HTMLElement>('[data-hc-bag-slots]');
  if (slotsEl) slotsEl.textContent = `${lim.used}/${lim.slots} 格`;

  const stripEl = sheetBody.querySelector<HTMLElement>('[data-hc-stock-strip]');
  if (stripEl) {
    const chipsHtml = renderHandcraftStockChips(data);
    if (stripEl.dataset.prevHtml !== chipsHtml) {
      stripEl.dataset.prevHtml = chipsHtml;
      stripEl.innerHTML = chipsHtml;
    }
  }

  for (const r of content.recipes) {
    if (!r.handcraft) continue;
    const card = sheetBody.querySelector<HTMLElement>(`[data-hc-card="${r.key}"]`);
    if (!card) continue;
    const missing = r.handcraft.inputs.some(inp => held(data, inp.item) < inp.amount);
    const isCrafting = activeKey === r.key;
    card.dataset.missing = String(missing);
    card.dataset.crafting = String(isCrafting);

    for (const inp of r.handcraft.inputs) {
      const ingEl = card.querySelector<HTMLElement>(`[data-hc-ing="${r.key}-${inp.item}"]`);
      if (ingEl) {
        const cur = held(data, inp.item);
        ingEl.style.color = cur >= inp.amount ? 'var(--ink)' : 'var(--coral)';
        const valEl = ingEl.querySelector<HTMLElement>('.hc-ing-val');
        if (valEl) valEl.textContent = `${cur}/${inp.amount}`;
      }
    }

    const heldEl = card.querySelector<HTMLElement>(`[data-hc-held="${r.output.item}"]`);
    if (heldEl) heldEl.textContent = `持有 ${held(data, r.output.item)}`;

    if (!isCrafting) {
      const btn = card.querySelector<HTMLButtonElement>(`button[data-handcraft="${r.key}"]`);
      if (btn) {
        btn.disabled = missing;
        btn.classList.toggle('btn--primary', !missing);
      }
    }

    const fillEl = card.querySelector<HTMLElement>(`[data-hc-fill="${r.key}"]`);
    const statusEl = card.querySelector<HTMLElement>(`[data-hc-status="${r.key}"]`);
    const pct = isCrafting ? Math.round(handProgress * 100) : 0;
    if (fillEl) fillEl.style.width = `${pct}%`;
    if (statusEl) {
      const doneBadge = handCraftedKey === r.key && handCraftedCount > 0 ? ` · 本次 +${handCraftedCount}` : '';
      if (isCrafting) {
        statusEl.textContent = `制作中 ${pct}%${doneBadge}`;
      } else if (missing) {
        statusEl.textContent = doneBadge ? `原料已用完${doneBadge}` : '原料不足';
      } else {
        statusEl.textContent = doneBadge ? `按住继续制作${doneBadge}` : '按住持续制作';
      }
    }
  }
}

const handcraft = bindActionHold(app, {
  attribute: 'data-handcraft',
  duration: key => {
    const r = content.recipes.find(row => row.key === key);
    return ((r?.handcraft?.ticks ?? 15) * 1000) / (HZ * Math.max(1, state.speed));
  },
  available: key => {
    const r = content.recipes.find(row => row.key === key);
    return Boolean(holdAvailable() && state.sheet === 'handcraft' && r?.handcraft && r.handcraft.inputs.every(i => held(data, i.item) >= i.amount));
  },
  begin: key => submit({ op: Op.StartHandcraft, a: key, b: ++handToken }, () => {
    handStarted = data[Meta.Tick];
    if (handCraftedKey !== key) {
      handCraftedKey = key;
      handCraftedCount = 0;
    }
    syncHandcraftLive();
  }, () => { handcraft.stop(); }),
  cancel: () => {
    worker.postMessage({ type: 'cancel-handcraft', token: handToken });
    handProgress = 0;
    syncHandcraftLive();
  },
  onProgress: (target, fraction) => {
    handProgress = target !== undefined ? fraction : 0;
    syncHandcraftLive();
  },
  complete: key => {
    const r = content.recipes.find(row => row.key === key);
    if (!r?.handcraft || data[Meta.Tick] - handStarted < r.handcraft.ticks) return false;
    return submit({ op: Op.FinishHandcraft, a: handToken }, count => {
      handStarted = data[Meta.Tick];
      handCraftedKey = key;
      handCraftedCount += count;
      say(`${ITEM[r.output.item]} +${count}（本次共 +${handCraftedCount}，现有 ${held(data, r.output.item)}）`);
      syncHandcraftLive();
    }, () => { handcraft.stop(); });
  },
});

// ─── Ground Items ───
function pickGround(pile: GroundPile) {
  if (state.tool !== undefined || state.dropDraft) return;
  submit({ op: Op.PickGround, a: pile.tile, b: pile.item, c: pile.id }, count => {
    const remaining = groundPiles(data).get(pile.tile)?.find(row => row.id === pile.id)?.count ?? 0;
    say(t(remaining ? 'ui.groundPickedPartial' : 'ui.received', { item: ITEM[pile.item], count, remaining }));
  });
}

const groundMarkers = bindGroundMarkers(byId('ground-markers'), tiles => {
  if (!state.ready || pending || state.tool !== undefined || state.dropDraft) return;
  const tile = tiles[0];
  const piles = groundPiles(data).get(tile) ?? [];
  if (piles.length === 1) { pickGround(piles[0]); return; }
  if (piles.length > 1) {
    state.groundTile = tile;
    openSheet('ground');
  }
});

// ─── Sheet Management (Strictly Mutually Exclusive!) ───
function openSheet(mode: SheetMode, snap: 'half' | 'full' = 'half') {
  if (state.sheet === 'handcraft' && mode !== 'handcraft') {
    handCraftedKey = -1;
    handCraftedCount = 0;
  }
  state.sheet = mode;
  if (mode !== 'inspector') state.pickingRecipe = false;
  state.sheetSnap = snap;
  syncSheetDom();
  refresh(true);
}

function closeSheet() {
  if (state.sheet === 'handcraft') {
    handCraftedKey = -1;
    handCraftedCount = 0;
  }
  state.sheet = 'none';
  state.pickingRecipe = false;
  syncSheetDom();
  refresh(true);
}

function syncSheetDom() {
  const open = state.sheet !== 'none';
  sideSheet.dataset.open = String(open);
  sideSheet.dataset.snap = state.sheetSnap;
  sheetSurface.inert = !open;
}

// ─── Tool & Construction Draft Engine ───
function clearTool() {
  constructionSupply.clear();
  state.tool = undefined;
  state.anchors = [];
  state.pathStarted = false;
  state.beltFacing = false;
  state.pathMessage = '';
  dragOrigin = undefined;
  transportPreview = undefined;
  confirmTransport = 0;
  state.draft = { cells: [], materials: [], label: '', conflict: false };
  canvas.removeAttribute('data-tool');
  draftBar.hidden = true;
}

function selectTool(next: Tool, dir = state.direction) {
  if (pending) return;
  state.dropDraft = undefined;
  clearTool();
  state.tool = next;
  state.direction = dir;
  canvas.dataset.tool = 'active';
  if (isTouchLayout(state.viewport) && state.sheet === 'build') {
    closeSheet();
  }
  updateDraft();
  refresh(true);
}

function badPlacement(tile: number, kind: number, dir: number): boolean {
  if (tile < 0 || !regionUnlocked(data, tile)) return true;
  if (kind === Kind.Station) {
    const isPad = content.world.cities.some((_, c) => cityValue(data, c, CityField.Site) === tile);
    if (!isPad) return true;
    for (const t of footprint(tile, kind, dir)) {
      if (t < 0 || occupiedKind(data, t)) return true;
    }
    return false;
  }
  if (kind === Kind.FreightYard) {
    const role = bridgeheadRole(tile);
    if (!role) return true;
    const [city, isSender] = role;
    const existing = cityValue(data, city, isSender ? CityField.Sender : CityField.Receiver);
    if (existing >= 0) return true;
    for (const t of footprint(tile, kind, dir)) {
      const r = bridgeheadRole(t);
      if (t < 0 || !r || r[0] !== city || r[1] !== isSender || occupiedKind(data, t)) return true;
    }
    return false;
  }
  let foundOre = false;
  for (const t of footprint(tile, kind, dir)) {
    if (t < 0 || !regionUnlocked(data, t)) return true;
    const terr = cell(data, t, Field.Terrain);
    if (terr !== Terrain.Flat && terr !== Terrain.Bridgehead) return true;
    if (occupiedKind(data, t)) return true;
    if (cell(data, t, Field.Ore) > 0) foundOre = true;
  }
  if (isMiner(kind) && !foundOre) return true;
  return false;
}

function activeBlueprint(): Blueprint | undefined {
  const s = state.stamping;
  return s ? state.blueprints.find(b => b.id === s.id && b.version === s.version) : undefined;
}

function estimateTransportMaterials(cells: PreviewCell[]): Material[] {
  const counts = new Map<number, number>();
  for (const part of cells) {
    if (part.tile < 0 || cell(data, part.tile, Field.Kind) === part.kind) continue;
    for (const m of design(part.kind)?.materials ?? []) {
      counts.set(m.item, (counts.get(m.item) ?? 0) + m.count);
    }
  }
  return [...counts.entries()].sort((a, b) => a[0] - b[0]).map(([item, count]) => ({ item, count }));
}

function buildTransportCommand(cells: PreviewCell[]): { cmd?: Command; materials: Material[]; conflict: boolean; pending?: boolean; label?: string } {
  const words = cells.flatMap(c => [c.tile, c.kind, c.dir]);
  if (!words.length) return { materials: [], conflict: false };
  const rev = layoutRevision(data);
  const key = `${rev}:${data[Meta.Phase]}:${words.join(',')}`;
  const changed = transportPreview?.key !== key;
  const offscreen = cells.some(c => !viewHasTile(data, c.tile));
  const cargoKey = cells.map(c => Number(!!cargoAt(data, c.tile, 0)) + 2 * Number(!!cargoAt(data, c.tile, 1))).join('')
    + (offscreen ? '/' + Math.floor(data[Meta.Tick] / 7) : '');
  if (changed || cargoKey !== transportPreview?.cargoKey) {
    const queued = !changed && confirmTransport === transportPreview?.request;
    transportPreview = { key, request: ++previewSeq, cargoKey };
    confirmTransport = queued ? previewSeq : 0;
    worker.postMessage({ type: 'transport-preview', request: previewSeq, words });
  }
  const check = transportPreview?.result;
  if (!check || check[PreviewRecord.revision] !== rev) {
    // Keep optimistic local materials & steady label during the ~1ms worker round-trip so draftBar never flickers!
    return { materials: estimateTransportMaterials(cells), conflict: false, pending: true };
  }
  const status = check[PreviewRecord.status];
  const badTile = check[PreviewRecord.tile];
  if (status < 0 && status !== -4) {
    for (const part of cells) part.conflict = badTile < 0 || badTile === part.tile;
    return { materials: [], conflict: true, label: ERRORS[status] ?? '路线冲突' };
  }
  const materials: Material[] = [];
  for (let i = PreviewRecord.words; i < check.length; i += MaterialRecord.words) {
    materials.push({ item: check[i + MaterialRecord.item], count: check[i + MaterialRecord.count] });
  }
  return { cmd: { op: Op.BuildTransport, a: rev, words }, materials, conflict: false };
}

function computeDraft(): { cmd?: Command; canConfirm: boolean } {
  const tool = state.tool;
  const d = { cells: [] as PreviewCell[], materials: [] as Material[], label: '', conflict: false, capture: false };
  state.draft = d;
  if (tool === undefined) return { canConfirm: false };

  const isDesktop = state.viewport === 'desktop' || state.viewport === 'tablet';
  const anchor = state.anchors.length ? state.anchors[state.anchors.length - 1] : (isDesktop ? state.hovered : -1);

  if (tool === 'pipette') {
    d.label = '点按地图任意建筑快速吸取同型工具';
    return { canConfirm: false };
  }

  if (tool === 'wire') {
    const origin = state.anchors[0] ?? -1;
    if (origin < 0) {
      const ha = state.hovered >= 0 ? machineAnchor(data, state.hovered) : -1;
      const hk = ha >= 0 ? cell(data, ha, Field.Kind) : 0;
      const hp = wirePortsOf(hk);
      if (ha >= 0 && hp > 0) {
        d.label = `点选起点：${MACHINE[hk].name}（${wireDegree(data, ha)}/${hp} 口 · 曼哈顿 ${wireSpanOf(hk)} 格）`;
      } else {
        d.label = '免费直连 · 点选任意发电/用电设备或配电杆作为起点（曼哈顿距离）';
      }
      return { canConfirm: false };
    }
    const ok = cell(data, origin, Field.Kind);
    const op = wirePortsOf(ok);
    const ha = state.hovered >= 0 ? machineAnchor(data, state.hovered) : -1;
    if (ha >= 0 && ha !== origin && wirePortsOf(cell(data, ha, Field.Kind)) > 0) {
      const check = evaluateWire(data, origin, ha);
      const hk = cell(data, ha, Field.Kind);
      if (check.status === 'connect') {
        d.label = `${MACHINE[ok].name} → ${MACHINE[hk].name} · 点击直连（曼哈顿 ${check.dist}/${check.maxSpan} 格）`;
      } else if (check.status === 'disconnect') {
        d.label = `${MACHINE[ok].name} ✕ ${MACHINE[hk].name} · 点击断开此电线`;
      } else {
        d.conflict = true;
        d.label = `${MACHINE[hk].name}：${check.reason ?? '无法连线'}`;
      }
    } else {
      d.label = `起点：${MACHINE[ok].name} (${wireDegree(data, origin)}/${op} 口 · 曼哈顿 ${wireSpanOf(ok)} 格) · 点绿框建筑连线，点橙框断开`;
    }
    return { canConfirm: false };
  }

  if (tool === 'remove') {
    d.label = anchor < 0 ? '点按建筑拆除' : '';
    if (anchor >= 0) {
      const owner = machineAnchor(data, anchor);
      const kind = owner >= 0 ? cell(data, owner, Field.Kind) : 0;
      d.conflict = !kind || kind === Kind.Hub;
      if (owner >= 0 && kind > 0) {
        d.cells = [...footprint(owner, kind, cell(data, owner, Field.Direction))].map(tile => ({ tile, kind: 0, dir: 0, conflict: true }));
        d.label = kind === Kind.Hub ? '中央枢纽不可拆除' : `拆除 ${MACHINE[kind].name}`;
        if (!d.conflict) return { cmd: { op: Op.Remove, a: owner }, canConfirm: true };
      }
    }
    return { canConfirm: false };
  }

  if (tool === 'capture') {
    d.label = state.anchors.length === 1 ? '点按对角另一端完成框选' : '点选两个对角格保存蓝图';
    if (state.anchors.length === 2) {
      const [ax, ay] = xy(state.anchors[0]), [bx, by] = xy(state.anchors[1]);
      const area = (Math.abs(ax - bx) + 1) * (Math.abs(ay - by) + 1);
      d.cells = [state.anchors[0], state.anchors[1], at(ax, by), at(bx, ay)].map(tile => ({ tile, kind: 0, dir: 0 }));
      d.capture = area <= 400;
      d.conflict = !d.capture;
      d.label = d.capture ? `已框选 ${area} 格` : '蓝图范围上限 400 格';
      return { canConfirm: d.capture };
    }
    if (anchor >= 0) d.cells = [{ tile: anchor, kind: 0, dir: 0 }];
    return { canConfirm: false };
  }

  if (tool === 'stamp') {
    const bp = activeBlueprint();
    if (!bp) { d.conflict = true; d.label = '蓝图不可用'; return { canConfirm: false }; }
    d.materials = [bp.material];
    d.label = anchor < 0 ? '选择蓝图落点' : '确认部署厂段';
    if (anchor >= 0) {
      const [x, y] = xy(anchor);
      const occ = new Set<number>();
      for (const [dx, dy, kind, facing] of bp.parts) {
        const [rx, ry, dir] = rotatePart(dx, dy, kind, facing, state.direction);
        const tile = at(x + rx, y + ry);
        let conf = badPlacement(tile, kind, dir);
        if (tile >= 0) {
          for (const t of footprint(tile, kind, dir)) {
            if (occ.has(t)) conf = true;
            occ.add(t);
          }
        }
        d.cells.push({ tile, kind, dir, conflict: conf });
        if (conf) d.conflict = true;
      }
      if (d.conflict) d.label = '部分区域地形或建筑冲突';
      const afford = d.materials.every(m => constructionAvailable(data, m.item) >= m.count);
      return {
        cmd: { op: Op.DeployBlueprint, a: anchor, b: bp.id, c: bp.version, words: [state.direction] },
        canConfirm: !d.conflict && afford,
      };
    }
    return { canConfirm: false };
  }

  if (plainBelt(tool)) {
    let pathAnchors = state.anchors.length ? state.anchors : (anchor >= 0 ? [anchor] : []);
    if (isDesktop && !dragOrigin && state.anchors.length === 1 && state.hovered >= 0 && state.hovered !== state.anchors[0]) {
      const hoverSuffix = findBeltPath(data, state.anchors, state.hovered, state.beltFacing ? state.direction : undefined);
      if (hoverSuffix && hoverSuffix.length) {
        pathAnchors = [...state.anchors, ...hoverSuffix];
      }
    }
    const proj = projectBeltPath(data, pathAnchors, tool, state.direction, state.beltFacing);
    d.cells = proj.cells;
    d.conflict = proj.conflict;
    d.label = state.pathMessage || (
      proj.conflict
        ? '路线受阻或地形不符'
        : !state.anchors.length
          ? '按住拖动铺设（自动转弯），或点选起终点'
          : state.anchors.length === 1 && pathAnchors.length > 1
            ? `预览 ${d.cells.length} 格（自动转弯）· 点终点确认路段`
            : `共 ${d.cells.length} 格 · 再点终点 / Enter 放置`
    );
    if (!proj.conflict && d.cells.length) {
      const res = buildTransportCommand(d.cells);
      d.materials = res.materials;
      if (res.label) d.label = res.label;
      if (res.conflict) d.conflict = true;
      const afford = d.materials.every(m => constructionAvailable(data, m.item) >= m.count);
      return { cmd: res.cmd, canConfirm: (Boolean(res.cmd) || Boolean(res.pending)) && !d.conflict && afford };
    }
    return { canConfirm: false };
  }

  if (typeof tool === 'number' && isTransport(tool)) {
    if (anchor >= 0) {
      d.cells = [{ tile: anchor, kind: tool, dir: state.direction }];
      const res = buildTransportCommand(d.cells);
      d.materials = res.materials;
      d.conflict = res.conflict;
      d.label = res.label || '点按放置 · R 旋转';
      const afford = d.materials.every(m => constructionAvailable(data, m.item) >= m.count);
      return { cmd: res.cmd, canConfirm: (Boolean(res.cmd) || Boolean(res.pending)) && !d.conflict && afford };
    }
    d.label = '点按地图放置';
    return { canConfirm: false };
  }

  // Regular machine / power pole / substation / depot / freight yard / station
  if (typeof tool === 'number') {
    d.materials = design(tool)?.materials ?? [];
    if (anchor >= 0) {
      d.conflict = badPlacement(anchor, tool, state.direction);
      d.cells = [{ tile: anchor, kind: tool, dir: state.direction, conflict: d.conflict }];
      if (d.conflict) {
        d.label = isMiner(tool) ? '请将矿机覆盖在矿脉上' : tool === Kind.FreightYard ? '请放在裂谷两岸桥头区（每岸1座）' : tool === Kind.Station ? '请放在城市地面站基座上' : '地形不符或位置已占用';
      } else {
        d.label = isTouchLayout(state.viewport) ? '点「放置」或再点虚影建造' : '左键放置 · R 旋转 · 右键取消';
      }
      const afford = d.materials.every(m => constructionAvailable(data, m.item) >= m.count);
      return { cmd: { op: Op.Place, a: anchor, b: tool, c: state.direction }, canConfirm: !d.conflict && afford };
    }
    d.label = '点按地图选址';
  }
  return { canConfirm: false };
}

function updateDraft() {
  if (state.tool === undefined) {
    draftBar.hidden = true;
    return;
  }
  const { canConfirm } = computeDraft();
  const srcTile = state.draft.cells[0]?.tile;
  const sources = constructionSupply.preview(data, srcTile, state.draft.materials);
  const supplyText = sources.map(({ tile, used }) => t('ui.constructionWarehouse', {
    site: xy(tile).join(','),
    materials: used.map(m => `${ITEM[m.item]}×${m.count}`).join(' '),
  })).join(' / ');
  draftBar.hidden = false;
  fill(draftBar, renderDraftBar(data, state, canConfirm, supplyText));
}

function confirmDraft(keepTool = true) {
  if (state.tool === undefined || pending) return;
  const { cmd, canConfirm } = computeDraft();
  if (state.tool === 'capture' && state.draft.capture) {
    openBlueprintDialog('capture');
    return;
  }
  if (!canConfirm) return;
  if (!cmd) {
    if (transportPreview && !transportPreview.result && typeof state.tool === 'number' && isTransport(state.tool)) {
      confirmTransport = transportPreview.request;
    }
    return;
  }
  confirmTransport = 0;
  submit(cmd, () => {
    if (keepTool && typeof state.tool === 'number' && !plainBelt(state.tool)) {
      state.anchors = [];
      updateDraft();
    } else if (plainBelt(state.tool)) {
      state.anchors = [];
      state.pathStarted = false;
      state.beltFacing = false;
      transportPreview = undefined;
      updateDraft();
    } else if (state.tool === 'remove') {
      state.anchors = [];
      updateDraft();
    } else {
      clearTool();
    }
    refresh(true);
  });
}

// ─── Map Interaction Handlers ───
function handleMapTap(tile: number, pointerType: string) {
  if (!state.ready) return;
  const isMouse = pointerType === 'mouse';

  // Drop item mode
  if (state.dropDraft) {
    const req = state.dropDraft;
    submit({ op: Op.DropHeld, a: tile, b: req.item, c: req.count }, count => {
      state.dropDraft = undefined;
      say(t('ui.dropped', { item: ITEM[req.item], count }));
      refresh(true);
    });
    return;
  }

  // Pipette tool
  if (state.tool === 'pipette') {
    const anchor = machineAnchor(data, tile);
    const k = anchor >= 0 ? cell(data, anchor, Field.Kind) : 0;
    if (k > 0 && k !== Kind.Hub) {
      selectTool(k, cell(data, anchor, Field.Direction));
      say(`已吸取：${MACHINE[k].name}`);
    } else {
      clearTool();
    }
    return;
  }

  // Wire tool: manual direct connection / disconnection within Manhattan range
  if (state.tool === 'wire') {
    if (pending) return;
    const target = machineAnchor(data, tile);
    const kind = target >= 0 ? cell(data, target, Field.Kind) : 0;
    if (target < 0 || wirePortsOf(kind) === 0) {
      if (state.anchors.length) {
        state.anchors = [];
        updateDraft();
      } else {
        say('请点选需要接电的机器、发电机或配电杆', 'error');
      }
      return;
    }
    if (!state.anchors.length) {
      state.anchors = [target];
      updateDraft();
      return;
    }
    const origin = state.anchors[0];
    if (origin === target) {
      state.anchors = [];
      updateDraft();
      return;
    }
    const originPorts = wirePortsOf(cell(data, origin, Field.Kind));
    const targetPorts = wirePortsOf(kind);
    const originDegBefore = wireDegree(data, origin);
    const targetDegBefore = wireDegree(data, target);
    submit({ op: Op.ToggleWire, a: origin, b: target }, status => {
      if (status === 2) {
        state.anchors = [];
        say('已断开电线');
      } else {
        say('已连接电线');
        // Smooth chaining & fanning: advance to multi-port target, or keep multi-port origin if it still has free ports!
        if (targetPorts > targetDegBefore + 1) {
          state.anchors = [target];
        } else if (originPorts > originDegBefore + 1) {
          state.anchors = [origin];
        } else {
          state.anchors = [];
        }
      }
      updateDraft();
    });
    return;
  }

  // Active construction/dismantle tool
  if (state.tool !== undefined) {
    if (pending) return;

    if (state.tool === 'capture') {
      if (state.anchors.length >= 2) state.anchors = [];
      state.anchors.push(tile);
      updateDraft();
      return;
    }

    if (plainBelt(state.tool)) {
      state.pathMessage = '';
      const last = state.anchors[state.anchors.length - 1];
      if (!state.anchors.length) {
        state.anchors = [tile];
        state.pathStarted = true;
      } else if (tile === last) {
        confirmDraft(true);
        return;
      } else {
        const idx = state.anchors.lastIndexOf(tile);
        if (idx >= 0) {
          state.anchors = state.anchors.slice(0, idx + 1);
        } else {
          const prefix = beltTerminal(data, state.anchors) >= 0 ? state.anchors.slice(0, -1) : state.anchors;
          const suffix = findBeltPath(data, prefix, tile, state.beltFacing ? state.direction : undefined);
          if (suffix) {
            state.anchors = [...prefix, ...suffix];
            state.beltFacing = false;
          } else {
            state.pathMessage = '无可达路线';
            say('到该格没有可铺设的传送带路线', 'error');
          }
        }
      }
      updateDraft();
      return;
    }

    if (isMouse) {
      // Desktop: Instant single-click place or dismantle!
      state.anchors = [tile];
      confirmDraft(true);
      return;
    }

    // Touch: First tap positions ghost, tapping ghost again confirms!
    const overlaps = state.draft.cells.some(part => {
      if (part.tile < 0) return false;
      return part.kind > 0 ? [...footprint(part.tile, part.kind, part.dir)].includes(tile) : part.tile === tile;
    });
    if (state.anchors.length && overlaps) {
      confirmDraft(true);
    } else {
      state.anchors = [tile];
      updateDraft();
    }
    return;
  }

  // Inspect map entity / ore
  const anchor = machineAnchor(data, tile);
  const target = anchor >= 0 ? anchor : tile;
  const kind = cell(data, target, Field.Kind);
  const ore = cell(data, target, Field.Ore);
  if (kind > 0 || ore > 0) {
    state.selected = target;
    state.pickingRecipe = false;
    openSheet('inspector', 'half');
  } else {
    state.selected = -1;
    if (state.sheet === 'inspector') closeSheet();
  }
}

function handleHover(tile: number) {
  if (tile === state.hovered) return;
  state.hovered = tile;
  if (state.tool === undefined || state.tool === 'capture') return;
  if (state.tool === 'wire' || !state.anchors.length || (plainBelt(state.tool) && state.anchors.length === 1 && !dragOrigin)) {
    updateDraft();
  }
}

// ─── Blueprint & Drop Dialogs ───
function openBlueprintDialog(action: 'capture' | 'rename' | 'delete', id?: number) {
  const bp = id !== undefined ? state.blueprints.find(b => b.id === id) : undefined;
  state.blueprintEdit = { action, id };
  byId('blueprint-error').hidden = true;
  const input = byId<HTMLInputElement>('blueprint-name');
  const del = action === 'delete';
  byId('blueprint-label').hidden = del;
  input.disabled = del;
  input.required = !del;
  input.value = bp?.name ?? `厂段 ${state.blueprints.length}`;
  byId('blueprint-dialog-title').textContent = { capture: '保存蓝图', rename: '重命名蓝图', delete: '删除蓝图' }[action];
  byId('blueprint-submit').textContent = del ? '确认删除' : '保存';
  const delText = byId('blueprint-delete-text');
  delText.hidden = !del;
  delText.textContent = del ? `确认删除蓝图「${bp?.name}」？` : '';
  blueprintDialog.showModal();
  if (!del) input.select();
}

byId<HTMLFormElement>('blueprint-form').addEventListener('submit', e => {
  e.preventDefault();
  if (!state.blueprintEdit) return;
  const { action, id } = state.blueprintEdit;
  const name = byId<HTMLInputElement>('blueprint-name').value.trim();
  const words = Array.from(new TextEncoder().encode(name));
  if (action !== 'delete' && (!name || words.length > 192)) {
    const err = byId('blueprint-error');
    err.textContent = '请输入有效名称';
    err.hidden = false;
    return;
  }
  const cmd: Command = action === 'capture'
    ? { op: Op.CaptureBlueprint, a: state.anchors[0], b: state.anchors[1], words }
    : action === 'rename'
      ? { op: Op.RenameBlueprint, a: id, words }
      : { op: Op.DeleteBlueprint, a: id };
  submit(cmd, () => {
    blueprintDialog.close();
    clearTool();
    say({ capture: '蓝图已保存', rename: '已重命名蓝图', delete: '已删除蓝图' }[action]);
    refresh(true);
  });
});

byId<HTMLFormElement>('drop-form').addEventListener('submit', e => {
  e.preventDefault();
  const count = byId<HTMLInputElement>('drop-quantity').valueAsNumber;
  const item = state.dropSourceItem;
  if (!item || !Number.isInteger(count) || count < 1 || count > held(data, item)) return;
  clearTool();
  state.dropDraft = { item, count };
  dropDialog.close();
  closeSheet();
  refresh(true);
});

// ─── Speed & Camera ───
function setSpeed(val: number) {
  const next = Math.min(val, limits.speed || 2);
  if (!next && state.speed) pausedPhase = animationPhase(performance.now());
  if (next && !state.speed) lastSnapshot = performance.now() - (pausedPhase * 1000) / (next * HZ);
  state.speed = next;
  worker.postMessage({ type: 'speed', speed: next });
  refresh(true);
}

function animationPhase(now: number) {
  return state.speed ? Math.min(state.speed, Math.max(0, (now - lastSnapshot) * state.speed * HZ / 1000)) : pausedPhase;
}

function focusHub() {
  const hubTile = data[Meta.HubTile] || at(content.world.hub[0], content.world.hub[1]);
  const [hx, hy] = xy(hubTile);
  renderer?.camera.easeTo(hx + 1.5, hy + 1.5, isTouchLayout(state.viewport) ? 24 : 30);
}

// ─── Global Click & Action Dispatcher ───
function handleAction(action: string) {
  const cam = renderer?.camera;

  // Dynamic parameterized actions
  if (action.startsWith('choose-recipe-')) {
    const key = Number(action.slice('choose-recipe-'.length));
    const dev = deviceAt(data, state.selected);
    if (!dev) return;
    submit({ op: Op.SelectRecipe, a: state.selected, b: dev.identity, c: key }, () => {
      state.pickingRecipe = false;
      refresh(true);
    });
    return;
  }
  const qf = /^quick-fill-(\d+)-(\d+)$/.exec(action);
  if (qf) {
    submit({ op: Op.QuickFill, a: Number(qf[1]), b: Number(qf[2]) }, n => say(`已填入 ${n} 件原料`));
    return;
  }
  const qt = /^quick-take-(\d+)-(\d+)$/.exec(action);
  if (qt) {
    submit({ op: Op.QuickTake, a: Number(qt[1]), b: Number(qt[2]) }, n => say(`已收取 ${n} 件物资`));
    return;
  }
  const takeSlot = /^take-slot-(\d+)-(\d+)-(\d+)-(\d+)$/.exec(action);
  if (takeSlot) {
    const [, tile, id, item, role] = takeSlot.map(Number);
    submit({ op: Op.Transfer, a: tile, b: -1, c: item, words: [1000, id, 0, role] }, n => say(t('ui.received', { item: ITEM[item], count: n })));
    return;
  }
  const putSlot = /^put-slot-(\d+)-(\d+)-(\d+)-(\d+)$/.exec(action);
  if (putSlot) {
    const [, tile, id, item, role] = putSlot.map(Number);
    submit({ op: Op.Transfer, a: -1, b: tile, c: item, words: [1000, 0, id, role] }, n => say(t('ui.inserted', { item: ITEM[item], count: n })));
    return;
  }
  const dep = /^deposit-item-(\d+)-(\d+)-(\d+)-(\d+)$/.exec(action);
  if (dep) {
    const [, tile, id, item, amt] = dep.map(Number);
    submit({ op: Op.Transfer, a: -1, b: tile, c: item, words: [amt, 0, id, 1] }, n => say(t('ui.inserted', { item: ITEM[item], count: n })));
    return;
  }
  const insMod = /^install-module-(\d+)-(\d+)$/.exec(action);
  if (insMod) {
    submit({ op: Op.Transfer, a: -1, b: Number(insMod[1]), c: SPEED_MODULE, words: [1, 0, Number(insMod[2]), 3] }, () => say(t('ui.installed', { item: ITEM[SPEED_MODULE], count: 1 })));
    return;
  }
  const remMod = /^remove-module-(\d+)-(\d+)$/.exec(action);
  if (remMod) {
    submit({ op: Op.Transfer, a: Number(remMod[1]), b: -1, c: SPEED_MODULE, words: [1, Number(remMod[2]), 0, 3] }, () => say(t('ui.received', { item: ITEM[SPEED_MODULE], count: 1 })));
    return;
  }
  const takeCargo = /^take-cargo-(\d+)-(\d+)-(\d+)-(\d+)-(\d+)$/.exec(action);
  if (takeCargo) {
    const [, tile, lane, item, cid, id] = takeCargo.map(Number);
    submit({ op: Op.TakeCargo, a: tile, b: lane, c: item, words: [cid, id] }, () => say(t('ui.received', { item: ITEM[item], count: 1 })));
    return;
  }
  const trial = /^trial-(\d+)-(\d+)$/.exec(action);
  if (trial) {
    submit({ op: Op.Trial, a: Number(trial[1]), b: Number(trial[2]) }, () => say('照明窗口已排定！'));
    return;
  }
  const focusCity = /^focus-city-(\d+)$/.exec(action);
  if (focusCity) {
    const site = cityValue(data, Number(focusCity[1]), CityField.Site);
    cam?.focus(site, 24);
    if (cell(data, site, Field.Kind) === Kind.Station) {
      state.selected = site;
      openSheet('inspector');
    }
    return;
  }
  const focusTile = /^focus-tile-(\d+)$/.exec(action);
  if (focusTile) {
    const tId = Number(focusTile[1]);
    cam?.focus(tId, 28);
    state.selected = tId;
    openSheet('inspector');
    return;
  }
  const focusOre = /^focus-ore-(\d+)$/.exec(action);
  if (focusOre) {
    const oreCode = Number(focusOre[1]);
    const hubTile = data[Meta.HubTile] || at(content.world.hub[0], content.world.hub[1]);
    const [hx, hy] = xy(hubTile);
    const best = content.world.orePatches
      .filter(p => p.ore === oreCode && regionUnlocked(data, at(p.x, p.y)))
      .sort((a, b) => Math.hypot(a.x - hx, a.y - hy) - Math.hypot(b.x - hx, b.y - hy))[0];
    if (best) {
      cam?.easeTo(best.x + best.w / 2, best.y + best.h / 2, isTouchLayout(state.viewport) ? 24 : 30);
    }
    return;
  }
  const openDrop = /^open-drop-(\d+)$/.exec(action);
  if (openDrop) {
    const item = Number(openDrop[1]);
    const avail = held(data, item);
    if (avail <= 0) return;
    state.dropSourceItem = item;
    byId('drop-material').textContent = `${ITEM[item]}（背包持有 ${avail}）`;
    const inp = byId<HTMLInputElement>('drop-quantity');
    inp.max = String(avail);
    inp.value = String(Math.min(avail, 10));
    dropDialog.showModal();
    inp.select();
    return;
  }
  const pickGr = /^pick-ground-(\d+)-(\d+)-(\d+)$/.exec(action);
  if (pickGr) {
    const [, tile, item, id] = pickGr.map(Number);
    const pile = groundPiles(data).get(tile)?.find(p => p.item === item && p.id === id);
    if (pile) pickGround(pile);
    return;
  }
  const wireFrom = /^wire-from-(\d+)$/.exec(action);
  if (wireFrom) {
    const origin = Number(wireFrom[1]);
    selectTool('wire');
    state.anchors = [origin];
    if (isTouchLayout(state.viewport)) closeSheet();
    updateDraft();
    refresh(true);
    return;
  }
  const toggleWire = /^toggle-wire-(\d+)-(\d+)$/.exec(action);
  if (toggleWire) {
    submit({ op: Op.ToggleWire, a: Number(toggleWire[1]), b: Number(toggleWire[2]) }, status => {
      say(status === 2 ? '已断开电线' : '已连接电线');
    });
    return;
  }
  const bpAct = /^(preview|rename|delete)-blueprint-(\d+)$/.exec(action);
  if (bpAct) {
    const [, verb, rawId] = bpAct;
    const id = Number(rawId);
    if (verb === 'preview') {
      const bp = state.blueprints.find(b => b.id === id);
      if (bp) { state.stamping = { id: bp.id, version: bp.version }; selectTool('stamp', 0); }
    } else {
      openBlueprintDialog(verb as 'rename' | 'delete', id);
    }
    return;
  }

  switch (action) {
    case 'toggle-objective': state.objectiveExpanded = !state.objectiveExpanded; refresh(true); return;
    case 'toggle-sheet-snap': state.sheetSnap = state.sheetSnap === 'half' ? 'full' : 'half'; syncSheetDom(); return;
    case 'close-sheet': closeSheet(); return;
    case 'toggle-inventory': state.sheet === 'inventory' ? closeSheet() : openSheet('inventory', 'full'); return;
    case 'toggle-handcraft': state.sheet === 'handcraft' ? closeSheet() : openSheet('handcraft', 'full'); return;
    case 'open-orbit': state.sheet === 'orbit' ? closeSheet() : openSheet('orbit', 'full'); return;
    case 'toggle-guide': state.sheet === 'guide' ? closeSheet() : openSheet('guide', 'full'); return;
    case 'toggle-mobile-build': state.sheet === 'build' ? closeSheet() : openSheet('build', 'half'); return;
    case 'toggle-power-overlay': state.powerOverlay = !state.powerOverlay; refresh(true); return;
    case 'open-recipe-picker': state.pickingRecipe = true; refresh(true); return;
    case 'close-recipe-picker': state.pickingRecipe = false; refresh(true); return;
    case 'submit-hub': submit({ op: Op.SubmitHub, a: 0, b: 0 }, n => say(t('ui.hubDelivered', { count: n }))); return;
    case 'focus-hub': case 'home': focusHub(); return;
    case 'focus-fault': {
      const faults = faultTiles(data);
      if (faults.length) {
        state.selected = faults[0];
        cam?.focus(faults[0], 28);
        openSheet('inspector');
      } else {
        state.powerOverlay = !state.powerOverlay;
        refresh(true);
      }
      return;
    }
    case 'zoom-in': cam?.scale(cam.width / 2, cam.height / 2, 1.28); return;
    case 'zoom-out': cam?.scale(cam.width / 2, cam.height / 2, 0.78); return;
    case 'speed': {
      const order = [1, 2, 3, 4].filter(v => v <= (limits.speed || 2));
      const idx = order.indexOf(state.speed);
      setSpeed(state.speed === 0 ? 1 : idx === order.length - 1 ? 0 : order[idx + 1]);
      return;
    }
    case 'launch': submit({ op: Op.Launch }, () => say('轨道镜阵发射启动！', 'celebrate')); return;
    case 'tool-wire': state.tool === 'wire' ? clearTool() : selectTool('wire'); refresh(true); return;
    case 'wire-reset': state.anchors = []; updateDraft(); return;
    case 'tool-remove': state.tool === 'remove' ? clearTool() : selectTool('remove'); refresh(true); return;
    case 'tool-pipette': state.tool === 'pipette' ? clearTool() : selectTool('pipette'); refresh(true); return;
    case 'tool-capture': state.tool === 'capture' ? clearTool() : selectTool('capture'); refresh(true); return;
    case 'rotate-draft': state.direction = (state.direction + 1) & 3; state.beltFacing = true; updateDraft(); return;
    case 'back-path': state.anchors.pop(); state.beltFacing = false; updateDraft(); return;
    case 'confirm-draft': confirmDraft(true); return;
    case 'cancel-draft': clearTool(); refresh(true); return;
    case 'rotate-device': if (state.selected >= 0) submit({ op: Op.Rotate, a: state.selected }); return;
    case 'remove-selected':
      if (state.selected >= 0) submit({ op: Op.Remove, a: state.selected }, () => { state.selected = -1; closeSheet(); });
      return;
    case 'pipette-selected': {
      const k = state.selected >= 0 ? cell(data, state.selected, Field.Kind) : 0;
      if (k > 0 && k !== Kind.Hub) selectTool(k, cell(data, state.selected, Field.Direction));
      return;
    }
    case 'configure-device': {
      if (state.selected < 0) return;
      const k = cell(data, state.selected, Field.Kind);
      const cfg = cell(data, state.selected, Field.Config);
      const mod = k === Kind.Depot ? content.items.length : k === Kind.Splitter ? 2 : 3;
      submit({ op: Op.Configure, a: state.selected, b: (cfg + 1) % mod });
      return;
    }
    case 'cancel-drop': state.dropDraft = undefined; refresh(true); return;
    case 'close-drop-dialog': dropDialog.close(); return;
    case 'dismiss-blueprint': blueprintDialog.close(); return;
    case 'archive': byId('reset-warning').hidden = true; archiveDialog.showModal(); return;
    case 'close-dialog': archiveDialog.close(); return;
    case 'save': manualSave = true; worker.postMessage({ type: 'save' }); return;
    case 'export': exportPending = true; worker.postMessage({ type: 'save' }); return;
    case 'import': saveFile.click(); return;
    case 'reset-confirm': byId('reset-warning').hidden = false; return;
    case 'reset':
      clearTool();
      state.selected = -1;
      state.dropDraft = undefined;
      closeSheet();
      recenter = true;
      renderer?.invalidateTerrain();
      worker.postMessage({ type: 'reset' });
      worker.postMessage({ type: 'save' });
      archiveDialog.close();
      return;
  }
}

document.addEventListener('click', e => {
  const el = (e.target as Element).closest<HTMLButtonElement>('button');
  if (!el || el.disabled || !state.ready) return;
  if (el.dataset.buildCat) {
    state.buildCategory = el.dataset.buildCat as BuildCategory;
    refresh(true);
    return;
  }
  if (el.dataset.tool) {
    const kind = Number(el.dataset.tool);
    syncTooltip(undefined);
    if (state.tool === kind) clearTool();
    else selectTool(kind);
    refresh(true);
    return;
  }
  if (el.dataset.action) {
    handleAction(el.dataset.action);
  }
});

// Hover Quick Tooltip for Build Dock & Inventory
function syncTooltip(anchor?: HTMLButtonElement) {
  if (!anchor?.dataset.quick) {
    infoKey = '';
    quickInfo.hidden = true;
    return;
  }
  infoKey = anchor.dataset.quick;
  let html = '';
  if (infoKey.startsWith('tool-')) {
    const kind = Number(infoKey.slice(5));
    const d = design(kind);
    const spec = content.machines[kind];
    const costs = (d?.materials ?? []).map(m => {
      const avail = constructionAvailable(data, m.item);
      return `<span class="draft-cost${avail < m.count ? ' missing' : ''}">${itemIcon(m.item)}${avail}/${m.count}</span>`;
    }).join('');
    let powerTag = '';
    if (kind === Kind.BasicMiner) {
      powerTag = '<span class="power-chip power-chip--free">⚡ 独立动力 0 MW · 免电自动采矿</span>';
    } else if (spec.generation > 0) {
      powerTag = `<span class="power-chip power-chip--gen">⚡ ${kind === Kind.Generator ? '烧煤基荷' : '日照峰值'} +${mw(spec.generation)} · ${spec.wirePorts}口 / 曼哈顿 ${spec.wireSpan} 格</span>`;
    } else if (isPowerNode(kind)) {
      powerTag = `<span class="power-chip power-chip--grid">⚡ 分线 ${spec.wirePorts} 口 · 曼哈顿直连 ${spec.wireSpan} 格</span>`;
    } else if (spec.batteryPower > 0) {
      powerTag = `<span class="power-chip power-chip--grid">⚡ 储能 240 MJ · ${spec.wirePorts}口 / 曼哈顿 ${spec.wireSpan} 格</span>`;
    } else if (spec.power > 0) {
      powerTag = `<span class="power-chip power-chip--need">⚡ 需拉线通电 ${mw(spec.power)}（${spec.wirePorts}口 · 曼哈顿 ${spec.wireSpan} 格）</span>`;
    }
    html = `<strong>${textHtml(MACHINE[kind].name)} <span class="mono" style="color:var(--cyan);font-size:11px">${spec.width}×${spec.height}</span></strong>
      ${powerTag}
      <p>${textHtml(MACHINE[kind].detail)}</p>
      <div class="quick-costs">${costs}</div>`;
  } else if (infoKey.startsWith('item-')) {
    const item = Number(infoKey.slice(5));
    html = `<strong>${textHtml(ITEM[item])}</strong><p>${textHtml(itemDescription(item))}</p>`;
  }
  if (!html) { quickInfo.hidden = true; return; }
  quickInfo.innerHTML = html;
  quickInfo.hidden = false;
  const r = anchor.getBoundingClientRect();
  const w = quickInfo.offsetWidth, h = quickInfo.offsetHeight;
  const left = Math.max(8, Math.min(r.left + r.width / 2 - w / 2, window.innerWidth - w - 8));
  const top = r.top > h + 16 ? r.top - h - 10 : r.bottom + 10;
  quickInfo.style.left = `${left}px`;
  quickInfo.style.top = `${top}px`;
}

document.addEventListener('pointerover', e => {
  if (e.pointerType !== 'mouse') return;
  const btn = (e.target as Element).closest<HTMLButtonElement>('[data-quick]');
  if (btn) syncTooltip(btn);
});
document.addEventListener('pointerout', e => {
  const btn = (e.target as Element).closest<HTMLButtonElement>('[data-quick]');
  if (btn && !btn.contains(e.relatedTarget as Node | null)) syncTooltip(undefined);
});

// ─── Keyboard Shortcuts (Desktop Power-User Ergonomics!) ───
window.addEventListener('keydown', e => {
  if (archiveDialog.open || blueprintDialog.open || dropDialog.open) return;
  if ((e.target as Element).matches('input,select,textarea')) return;
  const k = e.key.toLowerCase();

  if (e.key === 'Escape') {
    if (state.dropDraft) { state.dropDraft = undefined; refresh(true); return; }
    if (state.tool !== undefined) { clearTool(); refresh(true); return; }
    if (state.sheet !== 'none') { closeSheet(); return; }
  }
  if (!state.ready || e.ctrlKey || e.metaKey) return;

  if (['w', 'a', 's', 'd', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright'].includes(k)) {
    keysDown.add(k);
    return;
  }
  if (k === 'r') {
    if (state.tool !== undefined) handleAction('rotate-draft');
    else if (state.selected >= 0) handleAction('rotate-device');
    return;
  }
  if (k === 'q') {
    if (state.hovered >= 0) {
      const anchor = machineAnchor(data, state.hovered);
      const mk = anchor >= 0 ? cell(data, anchor, Field.Kind) : 0;
      if (mk > 0 && mk !== Kind.Hub) { selectTool(mk, cell(data, anchor, Field.Direction)); return; }
    }
    handleAction('tool-pipette');
    return;
  }
  if (k === 'f') { handleAction('tool-wire'); return; }
  if (k === 'x') { handleAction('tool-remove'); return; }
  if (k === 'e') { handleAction('toggle-inventory'); return; }
  if (k === 'c') { handleAction('toggle-handcraft'); return; }
  if (k === 'o') { handleAction('open-orbit'); return; }
  if (k === 'g') { handleAction('toggle-power-overlay'); return; }
  if (k === 'h') { focusHub(); return; }
  if (e.key === ' ') { e.preventDefault(); setSpeed(state.speed ? 0 : 1); return; }
  if (e.key === 'Enter' && state.tool !== undefined) { e.preventDefault(); confirmDraft(true); return; }
  if (k >= '1' && k <= '9') {
    const idx = Number(k) - 1;
    const kinds = machinesInCategory(data, state.buildCategory);
    if (kinds[idx] !== undefined) {
      if (state.tool === kinds[idx]) clearTool();
      else selectTool(kinds[idx]);
      refresh(true);
    }
  }
});
window.addEventListener('keyup', e => { keysDown.delete(e.key.toLowerCase()); });
window.addEventListener('blur', () => { keysDown.clear(); panelPointer = false; });

sheetBody.addEventListener('pointerdown', () => { panelPointer = true; });
window.addEventListener('pointerup', () => { panelPointer = false; });

// ─── Save File Import ───
saveFile.addEventListener('change', async () => {
  const file = saveFile.files?.[0];
  saveFile.value = '';
  if (!file) return;
  try {
    const buf = await file.arrayBuffer();
    worker.postMessage({ type: 'restore', buffer: buf }, [buf]);
  } catch {
    say('读取存档文件失败', 'error');
  }
});

// ─── Efficient DOM Diff Helper ───
const renderedCache = new WeakMap<HTMLElement, string>();
function fill(el: HTMLElement, html: string) {
  if (renderedCache.get(el) === html || harvest.protects(el, html) || handcraft.protects(el, html)) return;
  renderedCache.set(el, html);
  el.innerHTML = html;
}

function renderGroundSheet(tile: number) {
  const piles = groundPiles(data).get(tile) ?? [];
  return {
    tag: xy(tile).join(', '),
    title: t('ui.groundItems'),
    html: piles.length ? piles.map(p => `<div class="recipe-chip">
      <div class="recipe-chip-info">${itemIcon(p.item)}<strong>${textHtml(ITEM[p.item])} ×${p.count}</strong></div>
      <button type="button" class="btn btn--primary btn--sm" data-action="pick-ground-${p.tile}-${p.item}-${p.id}">${textHtml(t('ui.pickGround'))}</button>
    </div>`).join('') : '<p class="objective-desc">物品已全部拾取。</p>',
  };
}

function refresh(force = false) {
  if (!state.ready) return;
  byId('ground-drop-hint').hidden = !state.dropDraft;
  if (state.dropDraft) {
    byId('ground-drop-context').textContent = t('ui.dropHint', { item: ITEM[state.dropDraft.item], count: state.dropDraft.count });
  }
  if (!force && (panelPointer || performance.now() - lastUiRender < 180)) return;
  lastUiRender = performance.now();

  fill(objectiveHost, renderObjective(data, state));
  fill(telemetryBar, renderTelemetry(data, state));
  fill(utilityBar, renderUtilityBar(data, state));
  fill(buildDock, renderDesktopBuildDock(data, state));
  fill(mobileNav, renderMobileNav(state));

  if (state.sheet !== 'none') {
    let tag = '', title = '', tools = '', html = '';
    if (state.sheet === 'inspector') {
      ({ tag, title, tools, html } = renderInspector(data, state));
    } else if (state.sheet === 'inventory') {
      ({ tag, title, html } = renderInventorySheet(data, state));
    } else if (state.sheet === 'handcraft') {
      ({ tag, title, html } = renderHandcraftSheet(data, state));
    } else if (state.sheet === 'orbit') {
      ({ tag, title, html } = renderOrbitSheet(data));
    } else if (state.sheet === 'build') {
      tag = '工厂建造';
      title = t('ui.build');
      html = renderMobileBuildSheet(data, state);
    } else if (state.sheet === 'guide') {
      ({ tag, title, html } = renderGuideSheet());
    } else if (state.sheet === 'ground') {
      ({ tag, title, html } = renderGroundSheet(state.groundTile));
    }
    sheetTag.textContent = tag;
    sheetTitle.textContent = title;
    fill(sheetTools, tools);
    sheetTabs.hidden = true;
    fill(sheetBody, html);
    if (state.sheet === 'handcraft') syncHandcraftLive();
  }
  updateDraft();
}

// ─── Worker Message Handler ───
worker.onmessage = event => {
  const msg = event.data;
  if (msg.type === 'error') { fail(msg.key ? t(msg.key) : msg.message); return; }
  if (msg.type === 'snapshot-layout') {
    snapshotLayout = new SnapshotLayout(new Int32Array(msg.buffer), W, H);
    renderer?.invalidateTerrain();
    return;
  }
  if (msg.type === 'directory') { readDirectory(msg.buffer); return; }
  if (msg.type === 'blueprints') { state.blueprints = readBlueprints(msg.buffer); refresh(true); return; }
  if (msg.type === 'construction-payment') {
    if (constructionSupply.receive(msg.request, msg.result)) updateDraft();
    return;
  }
  if (msg.type === 'transport-preview') {
    if (transportPreview && transportPreview.request === msg.request) {
      const res = new Int32Array(msg.result);
      checkRows('TransportPreview', PreviewRecord.words, res.length, MaterialRecord.words);
      transportPreview.result = res;
      const shouldConfirm = confirmTransport === msg.request;
      if (shouldConfirm) confirmTransport = 0;
      updateDraft();
      if (shouldConfirm && transportPreview.request === msg.request) confirmDraft(true);
    }
    return;
  }
  if (msg.type === 'command-result') {
    const done = pending; pending = undefined;
    const failed = pendingFail; pendingFail = undefined;
    if (msg.status < 0) {
      failed?.(msg.status);
      if ([-20, -21, -23].includes(msg.status)) transportPreview = undefined;
      say(ERRORS[msg.status] ?? '操作失败', 'error');
      refresh(true);
    } else {
      done?.(msg.status);
      refresh(true);
      window.clearTimeout(saveTimer);
      saveTimer = window.setTimeout(() => worker.postMessage({ type: 'save' }), 500);
    }
    return;
  }
  if (msg.type === 'snapshot') {
    const prevPhase = data[Meta.Phase];
    const prevVictory = data[Meta.VictoryTicks];
    const prevBuf = data.buffer;
    const next = new Int32Array(msg.buffer);
    if (!snapshotLayout) return;
    attachView(next, snapshotLayout);
    if (state.speed || next[Meta.Tick] !== data[Meta.Tick]) {
      lastSnapshot = performance.now();
      if (!state.speed) pausedPhase = 0;
    }
    data = next;
    limits = progression(data);
    if (renderer) {
      renderer.camera.bounds = { left: 0, top: 0, right: W, bottom: H, minZoom: limits.minZoom, maxZoom: limits.maxZoom };
    }
    if (state.speed > limits.speed) setSpeed(limits.speed);
    if (state.ready && prevBuf instanceof ArrayBuffer) {
      worker.postMessage({ type: 'recycle', buffer: prevBuf }, [prevBuf]);
    }
    if (!state.ready) {
      state.ready = true;
      loading.hidden = true;
      app.setAttribute('aria-busy', 'false');
      syncViewport();
      if (data[Meta.Phase] === 0 && !isTouchLayout(state.viewport) && !inspectOnboarding(data).coreDone) {
        state.objectiveExpanded = true;
      }
      if (recenter) {
        const hubTile = data[Meta.HubTile] || at(content.world.hub[0], content.world.hub[1]);
        const [hx, hy] = xy(hubTile);
        renderer?.camera.aim(hx - 1.5, hy + 1.5, isTouchLayout(state.viewport) ? 22 : 28);
        recenter = false;
      }
      refresh(true);
    } else {
      if (data[Meta.Phase] > prevPhase) {
        const completed = content.progression.phases[prevPhase];
        say(t('ui.phaseComplete', { name: completed ? t(completed.nameKey) : `Phase ${data[Meta.Phase]}` }), 'celebrate');
      }
      if (prevVictory < 0 && data[Meta.VictoryTicks] >= 0) {
        say(t('ui.victoryBanner'), 'celebrate');
        openSheet('orbit', 'full');
      }
      if (state.sheet === 'handcraft') syncHandcraftLive();
      refresh(msg.immediate || data[Meta.Phase] !== prevPhase);
    }
    return;
  }
  if (msg.type === 'save') {
    if (exportPending) { exportPending = false; downloadSave(msg.buffer); }
    const requested = manualSave; manualSave = false;
    void persistSave(msg.buffer).then(() => {
      if (requested) say('进度已保存到本地');
    }).catch(() => {
      if (requested) say('本地保存失败，请导出存档', 'error');
    });
    return;
  }
  if (msg.type === 'restored') {
    clearTool();
    state.selected = -1;
    closeSheet();
    recenter = true;
    renderer?.invalidateTerrain();
    worker.postMessage({ type: 'save' });
    archiveDialog.close();
    say('存档已恢复');
    return;
  }
  if (msg.type === 'invalid-save') {
    say(t(msg.startup ? 'ui.invalidAutoSave' : 'ui.invalidSave'), 'error');
  }
};
worker.onerror = () => fail('模拟线程初始化失败，请刷新重试。');

// ─── World Landmarks (Cities & Hub) ───
const mapLabelsHost = byId('map-labels');
function makeLabel(text: string, kind = 'city') {
  const span = document.createElement('span');
  span.className = 'map-label';
  span.dataset.kind = kind;
  span.textContent = text;
  span.hidden = true;
  mapLabelsHost.append(span);
  return span;
}

const landmarkLabels = [
  ...content.world.cities.map((c, idx) => ({
    x: c.skyline.x + c.skyline.w / 2,
    y: c.skyline.y - 0.5,
    cityIdx: idx,
    el: makeLabel(t(c.nameKey), 'city'),
  })),
  {
    x: content.world.hub[0] + 1.5,
    y: content.world.hub[1] - 0.4,
    cityIdx: -1,
    el: makeLabel('轨道枢纽', 'hub'),
  },
];

const oreLabels = content.world.orePatches.map(patch => {
  const span = makeLabel(ITEM[patch.ore], 'ore');
  span.dataset.ore = String(patch.ore);
  return {
    patch,
    x: patch.x + patch.w / 2,
    y: patch.y - 0.15,
    sampleTile: at(patch.x + Math.floor(patch.w / 2), patch.y + Math.floor(patch.h / 2)),
    el: span,
  };
});

// ─── Viewport Subscription & Animation Loop ───
const viewPad = 6;
function requestView() {
  if (!renderer) return;
  const cam = renderer.camera;
  const [l, tp] = cam.toWorld(0, 0), [r, b] = cam.toWorld(cam.width, cam.height);
  const lo = (v: number) => Math.max(0, Math.floor((v - viewPad) / 8) * 8);
  const hi = (v: number, lim: number) => Math.min(lim, Math.ceil((v + viewPad) / 8) * 8);
  const scope = [lo(l), lo(tp), hi(r, W), hi(b, H), state.selected, state.hovered, state.groundTile, -1];
  if (scope.some((w, i) => w !== lastView[i])) {
    lastView = scope;
    worker.postMessage({ type: 'view', scope });
  }
}

function frame(now: number) {
  harvest.tick(now);
  handcraft.tick(now);

  // Smooth WASD / Arrow panning
  if (renderer && keysDown.size) {
    const step = 11;
    let dx = 0, dy = 0;
    if (keysDown.has('a') || keysDown.has('arrowleft')) dx += step;
    if (keysDown.has('d') || keysDown.has('arrowright')) dx -= step;
    if (keysDown.has('w') || keysDown.has('arrowup')) dy += step;
    if (keysDown.has('s') || keysDown.has('arrowdown')) dy -= step;
    if (dx || dy) renderer.camera.pan(dx, dy);
  }

  if (renderer && state.ready) {
    const cam = renderer.camera;
    requestView();

    const hTile = harvest.mapTile();
    mapHarvest.hidden = hTile === undefined;
    if (hTile !== undefined) {
      const [x, y] = xy(hTile), [sx, sy] = cam.toScreen(x + 0.5, y + 0.5);
      mapHarvest.style.transform = `translate(${sx}px,${sy + cam.zoom * 0.65}px) translateX(-50%)`;
    }
    oreGain.hidden = now >= gainUntil;
    if (!oreGain.hidden) {
      const [gx, gy] = xy(gainTile), [px, py] = cam.toScreen(gx + 0.5, gy);
      oreGain.style.transform = `translate(${px}px,${py - 20 + (gainUntil - now) / 65}px) translateX(-50%)`;
    }

    const areaBox: [number, number] | null = state.tool === 'capture' && state.anchors.length === 2
      ? [state.anchors[0], state.anchors[1]] : null;

    renderer.render({
      data,
      preview: state.draft.cells,
      selected: state.selected,
      hovered: state.hovered,
      wireMode: state.tool === 'wire',
      wireOrigin: state.tool === 'wire' && state.anchors.length ? state.anchors[0] : -1,
      powerOverlay: state.powerOverlay,
      orbitMode: state.sheet === 'orbit',
      areaBox,
      now,
      tick: data[Meta.Tick] + animationPhase(now),
      chipTile: gainTile,
      chip: oreGain.hidden ? 0 : (gainUntil - now) / 720,
    });

    groundMarkers.render(data, cam, state.tool === undefined && !state.dropDraft);

    for (const lm of landmarkLabels) {
      const [sx, sy] = cam.toScreen(lm.x, lm.y);
      const visible = sx > 36 && sy > 58 && sx < cam.width - 36 && sy < cam.height - 64;
      lm.el.hidden = !visible;
      if (visible) {
        lm.el.style.transform = `translate(${Math.round(sx)}px,${Math.round(sy)}px) translate(-50%,-100%)`;
        if (lm.cityIdx >= 0) {
          lm.el.textContent = t(content.world.cities[lm.cityIdx].nameKey);
          lm.el.dataset.bright = (data[Meta.OrbitLitMask] & (1 << lm.cityIdx)) || data[Meta.VictoryTicks] >= 0 ? 'yes' : 'no';
        }
      }
    }

    for (const ol of oreLabels) {
      const unlockedHere = regionUnlocked(data, ol.sampleTile);
      const hasBuilding = occupiedKind(data, ol.sampleTile) > 0;
      const [sx, sy] = cam.toScreen(ol.x, ol.y);
      const visible = unlockedHere && !hasBuilding && cam.zoom >= 13 && sx > 20 && sy > 64 && sx < cam.width - 20 && sy < cam.height - 96;
      ol.el.hidden = !visible;
      if (visible) {
        ol.el.textContent = ITEM[ol.patch.ore];
        ol.el.style.transform = `translate(${Math.round(sx)}px,${Math.round(sy)}px) translate(-50%,-100%)`;
      }
    }
  }
  requestAnimationFrame(frame);
}

// ─── Boot ───
applyTranslations();
syncViewport();

try {
  renderer = new Renderer(canvas);
  bindMapGestures(canvas, renderer.camera, {
    tap: handleMapTap,
    hover: handleHover,
    canDragRoute: () => !pending && plainBelt(state.tool),
    startRoute: tile => {
      if (pending || !plainBelt(state.tool)) return false;
      confirmTransport = 0;
      dragOrigin = { anchors: [...state.anchors], started: state.pathStarted, facing: state.beltFacing, direction: state.direction };
      state.anchors = [tile];
      state.pathStarted = true;
      state.beltFacing = false;
      updateDraft();
      return true;
    },
    route: (from, to) => {
      if (!dragOrigin || pending) return;
      for (const tile of dragTiles(from, to)) {
        if (state.anchors[state.anchors.length - 2] === tile) state.anchors.pop();
        else state.anchors.push(tile);
      }
      updateDraft();
    },
    finishRoute: (keep, pointerType) => {
      const prior = dragOrigin;
      dragOrigin = undefined;
      if (!prior) return;
      if (!keep) {
        state.anchors = prior.anchors;
        state.pathStarted = prior.started;
        state.beltFacing = prior.facing;
        state.direction = prior.direction;
        updateDraft();
        return;
      }
      updateDraft();
      // On desktop mouse drag-paint, immediately commit the belt path on release!
      if (pointerType === 'mouse' && state.anchors.length > 1) {
        confirmDraft(true);
      }
    },
    startHarvest: (tile, pointer) => harvest.start(tile, undefined, pointer),
    stopHarvest: harvest.stop,
    cancelTool: () => { if (state.tool !== undefined) { clearTool(); refresh(true); } },
  });

  const wasmUrl = new URL(`${import.meta.env.BASE_URL}sim.wasm`, document.baseURI).href;
  void resumeSave().then(
    save => worker.postMessage({ type: 'init', url: wasmUrl, signature: content.signature, save }),
    () => worker.postMessage({ type: 'init', url: wasmUrl, signature: content.signature }),
  );

  window.setInterval(() => { if (state.ready && !document.hidden) worker.postMessage({ type: 'save' }); }, 10_000);
  document.addEventListener('visibilitychange', () => {
    if (!state.ready) return;
    if (document.hidden) worker.postMessage({ type: 'save' });
    worker.postMessage({ type: 'speed', speed: document.hidden ? 0 : state.speed });
  });

  requestAnimationFrame(frame);
} catch (error) {
  fail(error instanceof Error ? error.message : '无法初始化 WebGL 2 渲染器');
}
