import { content } from '../generated-content';
import { Kind, Meta, unlocked } from '../model';
import { constructionAvailable, design } from '../sim-data';
import { MACHINE } from '../catalog-text';
import { actionIcon, itemIcon, machineIcon } from '../icons';
import { t, textHtml } from '../i18n';
import type { AppState, BuildCategory } from '../app/store';

const CATEGORIES: BuildCategory[] = ['extraction', 'processing', 'logistics', 'power', 'orbital', 'blueprints'];

export function machinesInCategory(data: Int32Array, cat: BuildCategory): number[] {
  if (cat === 'blueprints') return [];
  const list: number[] = [];
  for (let kind = 1; kind < content.machines.length; kind++) {
    const spec = content.machines[kind];
    if (spec.category === cat && unlocked(data, kind)) {
      list.push(kind);
    }
  }
  return list;
}

export function canAffordMachine(data: Int32Array, kind: number): boolean {
  const d = design(kind);
  if (!d) return false;
  return d.materials.every(m => constructionAvailable(data, m.item) >= m.count);
}

export function renderDesktopBuildDock(data: Int32Array, state: AppState): string {
  const bpOpen = data[Meta.Phase] >= 2;
  const catButtons = CATEGORIES.map(cat => {
    const locked = cat === 'blueprints' && !bpOpen;
    const count = cat === 'blueprints' ? state.blueprints.length : machinesInCategory(data, cat).length;
    if (count === 0 && cat !== 'blueprints') return '';
    return `<button type="button" class="dock-cat" data-build-cat="${cat}" aria-pressed="${state.buildCategory === cat}" ${locked ? 'disabled' : ''}>${textHtml(t(`category.${cat}`))}</button>`;
  }).join('');

  let trayHtml = '';
  if (state.buildCategory === 'blueprints') {
    trayHtml = `
      <button type="button" class="dock-item" data-action="tool-capture" aria-pressed="${state.tool === 'capture'}">
        ${actionIcon('blueprint')}<span>框选保存</span>
      </button>
      ${state.blueprints.map((bp, i) => `
        <button type="button" class="dock-item" data-action="preview-blueprint-${bp.id}" aria-pressed="${state.tool === 'stamp' && state.stamping?.id === bp.id}">
          <span class="dock-key">${i + 1}</span>
          ${actionIcon('blueprint')}
          <span>${textHtml(bp.name)}</span>
        </button>
      `).join('')}
    `;
  } else {
    const kinds = machinesInCategory(data, state.buildCategory);
    trayHtml = kinds.map((kind, i) => {
      const ok = canAffordMachine(data, kind);
      return `<button type="button" class="dock-item" data-tool="${kind}" data-quick="tool-${kind}" data-unavailable="${!ok}" aria-pressed="${state.tool === kind}">
        ${i < 9 ? `<span class="dock-key">${i + 1}</span>` : ''}
        ${machineIcon(kind)}
        <span>${textHtml(MACHINE[kind].name)}</span>
      </button>`;
    }).join('');
  }

  return `
    <div class="dock-cats">${catButtons}</div>
    <div class="dock-tray">
      ${trayHtml}
      <span class="dock-divider"></span>
      <button type="button" class="dock-item" data-action="tool-wire" aria-pressed="${state.tool === 'wire'}" title="手动拉线直连 / 断开电线 (F)">
        <span class="dock-key">F</span>
        ${actionIcon('wire')}
        <span>${textHtml(t('ui.wire'))}</span>
      </button>
      <button type="button" class="dock-item" data-action="tool-pipette" aria-pressed="${state.tool === 'pipette'}" title="吸管复制 (Q)">
        <span class="dock-key">Q</span>
        ${actionIcon('pipette')}
        <span>${textHtml(t('ui.pipette'))}</span>
      </button>
      <button type="button" class="dock-item" data-action="tool-remove" aria-pressed="${state.tool === 'remove'}" title="拆除建筑 (X)">
        <span class="dock-key">X</span>
        ${actionIcon('hammer')}
        <span>${textHtml(t('ui.dismantle'))}</span>
      </button>
    </div>
  `;
}

export function renderMobileBuildSheet(data: Int32Array, state: AppState): string {
  const bpOpen = data[Meta.Phase] >= 2;
  const catStrip = `<div class="mobile-cat-strip">${CATEGORIES.map(cat => {
    const locked = cat === 'blueprints' && !bpOpen;
    if (cat !== 'blueprints' && !machinesInCategory(data, cat).length) return '';
    return `<button type="button" class="dock-cat" data-build-cat="${cat}" aria-pressed="${state.buildCategory === cat}" ${locked ? 'disabled' : ''}>${textHtml(t(`category.${cat}`))}</button>`;
  }).join('')}</div>`;

  if (state.buildCategory === 'blueprints') {
    if (!bpOpen) {
      return `${catStrip}<p class="objective-desc">完成 Phase 2（曙港首照）后解锁蓝图库。</p>`;
    }
    return `${catStrip}
      <button type="button" class="btn btn--primary btn--full" data-action="tool-capture">${actionIcon('blueprint')} 框选地图保存新蓝图</button>
      ${state.blueprints.map(bp => `
        <div class="bp-card">
          <strong>${textHtml(bp.name)}</strong>
          <span class="bp-meta">${bp.width}×${bp.height} 格 · ${bp.devices} 设备 · 需 ${bp.material.count} 扩建套件</span>
          <div class="action-row">
            <button type="button" class="btn btn--cyan btn--sm" data-action="preview-blueprint-${bp.id}">部署</button>
            ${bp.id > 0 ? `<button type="button" class="btn btn--sm" data-action="rename-blueprint-${bp.id}">重命名</button><button type="button" class="btn btn--danger btn--sm" data-action="delete-blueprint-${bp.id}">删除</button>` : ''}
          </div>
        </div>
      `).join('')}
    `;
  }

  const kinds = machinesInCategory(data, state.buildCategory);
  const wireBanner = state.buildCategory === 'power'
    ? `<button type="button" class="btn btn--cyan btn--full" data-action="tool-wire" aria-pressed="${state.tool === 'wire'}">${actionIcon('wire')} 手动连线 / 断开电线（免费 · 曼哈顿距离）</button>`
    : '';
  const grid = `<div class="mobile-build-grid">${kinds.map(kind => {
    const d = design(kind);
    const ok = canAffordMachine(data, kind);
    const costs = (d?.materials ?? []).slice(0, 2).map(m => {
      const avail = constructionAvailable(data, m.item);
      return `<span class="${avail < m.count ? 'missing' : ''}">${itemIcon(m.item)}${m.count}</span>`;
    }).join('');
    return `<button type="button" class="mobile-build-card" data-tool="${kind}" data-unavailable="${!ok}" aria-pressed="${state.tool === kind}">
      ${machineIcon(kind)}
      <strong>${textHtml(MACHINE[kind].name)}</strong>
      <div class="mobile-build-cost">${costs}</div>
    </button>`;
  }).join('')}</div>`;

  return catStrip + wireBanner + grid;
}
