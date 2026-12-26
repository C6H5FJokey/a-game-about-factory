import { Field, Kind, Meta, W, H, cell, isMiner, isPowerNode, isTransport, selectedRecipe } from '../model';
import { snapshotLayout, type SnapshotLayout } from '../world-view';
import { textHtml } from '../i18n';

export type OnboardingAction =
  | { kind: 'action'; id: string; label: string; primary?: boolean }
  | { kind: 'tool'; tool: number; label: string; primary?: boolean };

export type OnboardingStep = {
  id: string;
  title: string;
  detail: string;
  done: boolean;
  actions: OnboardingAction[];
};

export type OnboardingState = {
  steps: OnboardingStep[];
  activeIndex: number;
  doneCount: number;
  coreDone: boolean;
};

type LayoutScan = {
  hasMiner: boolean;
  hasGenerator: boolean;
  generatorTile: number;
  hasPole: boolean;
  hasSmelter: boolean;
  smelterTile: number;
  smelterTiles: number[];
  hasBelt: boolean;
  hasFabricator: boolean;
};

const scanCache = new WeakMap<SnapshotLayout, LayoutScan>();

function scanWorldLayout(data: Int32Array): LayoutScan {
  const layout = snapshotLayout(data);
  if (layout) {
    const cached = scanCache.get(layout);
    if (cached) return cached;
  }
  let hasMiner = false;
  let hasGenerator = false;
  let generatorTile = -1;
  let hasPole = false;
  let hasSmelter = false;
  let smelterTile = -1;
  let hasBelt = false;
  let hasFabricator = false;
  const smelterTiles: number[] = [];

  for (let tile = 0; tile < W * H; tile++) {
    const k = cell(data, tile, Field.Kind);
    if (!k) continue;
    if (isMiner(k)) {
      hasMiner = true;
    } else if (k === Kind.Generator) {
      hasGenerator = true;
      if (generatorTile < 0) generatorTile = tile;
    } else if (isPowerNode(k)) {
      hasPole = true;
    } else if (k === Kind.Smelter) {
      hasSmelter = true;
      if (smelterTile < 0) smelterTile = tile;
      smelterTiles.push(tile);
    } else if (isTransport(k)) {
      hasBelt = true;
    } else if (k === Kind.Fabricator) {
      hasFabricator = true;
    }
  }

  const result: LayoutScan = {
    hasMiner,
    hasGenerator,
    generatorTile,
    hasPole,
    hasSmelter,
    smelterTile,
    smelterTiles,
    hasBelt,
    hasFabricator,
  };
  if (layout) scanCache.set(layout, result);
  return result;
}

export function inspectOnboarding(data: Int32Array): OnboardingState {
  const scan = scanWorldLayout(data);
  const hasPower = data[Meta.TotalGeneration] > 0;
  const genWired = scan.generatorTile >= 0 && cell(data, scan.generatorTile, Field.Grid) > 0;
  const hasIronDelivered = (data[Meta.PhaseDelivered + 0] ?? 0) > 0;
  const smelterHasRecipe =
    scan.smelterTiles.some(tile => Boolean(selectedRecipe(data, tile))) ||
    (scan.hasSmelter && (data[Meta.TotalDemand] > 0 || hasIronDelivered));
  const smelterWired = scan.smelterTiles.some(tile => cell(data, tile, Field.Grid) > 0);

  const powerDetail = !scan.hasGenerator
    ? '加工机器需要接电！先建一座「火电机组」（12 MW），再放一根 4 口「配电杆」或直接拉线到机器。'
    : !genWired
      ? '已放好火电机组！按 F（或点底栏「连线」）在曼哈顿距离内把火电机组手动直连到「配电杆」或「冶炼炉」（拉线免费）。'
      : '已连入电网！点一下火电机组并点击「一键填入煤燃料」即可点火发电 12 MW。';

  const powerActions: OnboardingAction[] = !scan.hasGenerator
    ? [
        { kind: 'tool', tool: Kind.Generator, label: '选用火电机组', primary: true },
        { kind: 'tool', tool: Kind.Pole, label: '选用配电杆 (4口)' },
      ]
    : !genWired
      ? [
          { kind: 'action', id: 'tool-wire', label: '开始拉线 (F)', primary: true },
          { kind: 'tool', tool: Kind.Pole, label: '选用配电杆 (4口)' },
        ]
      : [
          { kind: 'action', id: `focus-tile-${scan.generatorTile}`, label: '点开火电机组填煤', primary: true },
        ];

  const smelterDetail = !scan.hasSmelter
    ? '在铁矿机右侧放下「冶炼炉」，并用「连线 (F)」将其直连到配电杆或火电机组（手搓仅作应急）。'
    : !smelterWired
      ? '冶炼炉尚未接电！按 F 点选配电杆/火电机组再点冶炼炉，在曼哈顿菱形范围内直接连线通电。'
      : '点一下冶炼炉，在右侧面板选择「冶炼铁板」配方即可开始自动加工。';

  const smelterActions: OnboardingAction[] = !scan.hasSmelter
    ? [{ kind: 'tool', tool: Kind.Smelter, label: '选用冶炼炉', primary: true }]
    : !smelterWired
      ? [{ kind: 'action', id: `wire-from-${scan.smelterTile}`, label: '给冶炼炉拉线', primary: true }]
      : [{ kind: 'action', id: `focus-tile-${scan.smelterTile}`, label: '点开冶炼炉选配方', primary: true }];

  const steps: OnboardingStep[] = [
    {
      id: 'miner',
      title: '放初号采矿机（0 MW 免电）',
      detail: '无需手搓开局！背包自带铁矿，直接把「初号采矿机」盖在左侧赤铁矿脉上即可 0 MW 自动采矿出料。',
      done: scan.hasMiner,
      actions: [
        { kind: 'tool', tool: Kind.BasicMiner, label: '选用初号采矿机', primary: true },
        { kind: 'action', id: 'focus-ore-1', label: '定位铁矿' },
      ],
    },
    {
      id: 'power',
      title: '建火电并手动连线通电',
      detail: powerDetail,
      done: hasPower,
      actions: powerActions,
    },
    {
      id: 'smelter',
      title: '建冶炼炉、连线并选配方',
      detail: smelterDetail,
      done: scan.hasSmelter && smelterWired && smelterHasRecipe,
      actions: smelterActions,
    },
    {
      id: 'belt',
      title: '铺输送带直连枢纽自动交付',
      detail: '用「一级输送带」按住左键拖拽连通 矿机 → 冶炼炉 → 中央枢纽任意一面入口（拖弯自动转弯），入枢纽即自动计入目标！',
      done: hasIronDelivered,
      actions: [
        { kind: 'tool', tool: Kind.Belt, label: '选用一级输送带', primary: true },
        { kind: 'action', id: 'focus-hub', label: '定位枢纽' },
      ],
    },
    {
      id: 'expand',
      title: '拓展铜线、框架与煤矿产线',
      detail: '在下方铜矿架 矿机 → 冶炼炉(铜锭) → 加工台(铜线)，用配电杆(4口)分线供电；右下煤矿也可放 0 MW 矿机供火电。',
      done: data[Meta.Phase] > 0,
      actions: [
        { kind: 'action', id: 'focus-ore-2', label: '定位铜矿' },
        { kind: 'action', id: 'focus-ore-4', label: '定位煤矿' },
        { kind: 'tool', tool: Kind.Fabricator, label: '选用加工台', primary: true },
      ],
    },
  ];

  const activeIndex = steps.findIndex(s => !s.done);
  const doneCount = steps.filter(s => s.done).length;
  const coreDone = steps[0].done && steps[1].done && steps[2].done && steps[3].done;
  return { steps, activeIndex, doneCount, coreDone };
}

function renderActionButton(act: OnboardingAction): string {
  const cls = act.primary ? 'btn btn--cyan btn--sm' : 'btn btn--sm';
  if (act.kind === 'tool') {
    return `<button type="button" class="${cls}" data-tool="${act.tool}">${textHtml(act.label)}</button>`;
  }
  return `<button type="button" class="${cls}" data-action="${act.id}">${textHtml(act.label)}</button>`;
}

export function renderOnboardingBlock(data: Int32Array): string {
  if (data[Meta.Phase] !== 0) return '';
  const state = inspectOnboarding(data);
  const rows = state.steps.map((step, idx) => {
    const active = idx === state.activeIndex;
    return `<div class="onboard-step" data-done="${step.done}" data-active="${active}">
      <div class="onboard-step-head">
        <span class="onboard-num">${step.done ? '✓' : idx + 1}</span>
        <span class="onboard-step-title">${textHtml(step.title)}</span>
      </div>
      ${active ? `<p class="onboard-step-detail">${textHtml(step.detail)}</p>
        <div class="onboard-actions">${step.actions.map(renderActionButton).join('')}</div>` : ''}
    </div>`;
  }).join('');

  return `<div class="onboard-box">
    <div class="onboard-head">
      <span>开局引导 · 自动化优先（手搓仅应急）</span>
      <span class="mono">${state.doneCount}/${state.steps.length}</span>
    </div>
    <div class="onboard-list">${rows}</div>
  </div>`;
}

export function renderOnboardingWhisper(data: Int32Array): string {
  if (data[Meta.Phase] !== 0) return '';
  const state = inspectOnboarding(data);
  if (state.coreDone || state.activeIndex < 0) return '';
  const step = state.steps[state.activeIndex];
  return `<button type="button" class="onboard-whisper" data-action="toggle-objective">
    <span class="onboard-whisper-tag">引导 ${state.activeIndex + 1}/5</span>
    <span class="onboard-whisper-text">${textHtml(step.title)}</span>
  </button>`;
}
